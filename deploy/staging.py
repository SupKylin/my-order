"""首次建立物流测试环境：仅允许创建新目标，不覆盖已有环境。服务器 Python 3.6+。"""
import argparse
import json
import os
from pathlib import Path
import secrets
import socket
import re
import subprocess
import time
from urllib.request import urlopen

from bundle import unpack, digest
from runtime import build_image, environment, inspect_container, save_environment, save_json, run

PROJECT = Path('/www/wwwroot/my-order-staging')
DATABASE = 'my_order_staging'
ACCOUNT = 'my_order_staging'
CONTAINER = 'my-order-staging'
PORT = 3102
PUBLIC_PORT = 8082
PUBLIC_URL = 'http://47.102.186.54:8082'
NGINX = Path('/www/server/panel/vhost/nginx/my-order-staging.conf')
MYSQL = '/www/server/mysql/bin/mysql'
DUMP = '/www/server/mysql/bin/mysqldump'
DATA_TABLES = ('users', 'stores', 'orders', 'order_items', 'purchases', 'dictionary_options')


def credentials(path, env):
    def quoted(value):
        return '"' + str(value).replace('\\', '\\\\').replace('"', '\\"') + '"'
    text = '[client]\n' + '\n'.join(k + '=' + quoted(v) for k, v in (
        ('host', env['DB_HOST']), ('port', env['DB_PORT']),
        ('user', env['DB_USER']), ('password', env['DB_PASSWORD']),
    )) + '\n'
    path.write_text(text)
    path.chmod(0o600)
    return path


def query(cnf, sql, database=None, allow_failure=False):
    args = [MYSQL, '--defaults-extra-file=' + str(cnf), '--batch', '--skip-column-names']
    if database:
        args.append(database)
    result = subprocess.run(args, input=sql.encode(), stdout=subprocess.PIPE,
                            stderr=subprocess.PIPE, timeout=60)
    if result.returncode:
        if allow_failure:
            return None
        code = re.search(r'ERROR (\d+)', result.stderr.decode(errors='replace'))
        raise RuntimeError('数据库操作失败，错误码 ' + (code.group(1) if code else 'unknown'))
    return result.stdout.decode().strip()


def free_port(port):
    with socket.socket() as sock:
        sock.bind(('0.0.0.0', port))


def preflight():
    if os.geteuid() != 0:
        raise RuntimeError('需要服务器管理员运行')
    for target in (PROJECT, NGINX):
        if target.exists() or target.is_symlink():
            raise RuntimeError('目标已存在，拒绝覆盖：' + str(target))
    names = run(['docker', 'ps', '-a', '--format', '{{.Names}}']).splitlines()
    if CONTAINER in names:
        raise RuntimeError('目标容器已存在，拒绝覆盖')
    free_port(PORT)
    free_port(PUBLIC_PORT)
    source = inspect_container('my-order')
    env = environment(source)
    if env.get('DB_NAME') != 'my_order' or env.get('DB_HOST') != '127.0.0.1' or not source['State']['Running']:
        raise RuntimeError('正式环境与预期来源不一致')
    return source, env


def dump_to(cnf, path, database, extra):
    args = [DUMP, '--defaults-extra-file=' + str(cnf), '--single-transaction', '--quick',
            '--hex-blob', '--no-tablespaces', '--set-gtid-purged=OFF', '--skip-triggers',
            '--skip-add-locks', '--routines=false', '--events=false'] + extra + [database]
    if '--no-create-info' in extra:
        args.extend(DATA_TABLES)
    with path.open('wb') as output, path.with_suffix('.log').open('ab') as error:
        result = subprocess.run(args, stdout=output, stderr=error, timeout=1800)
    if result.returncode or not path.stat().st_size:
        raise RuntimeError('正式库只读快照导出失败')


def import_from(cnf, path):
    # 目标数据库固定；导出不使用 --databases，所以没有 USE 正式库语句。
    with path.open('rb') as source:
        result = subprocess.run([MYSQL, '--defaults-extra-file=' + str(cnf), DATABASE],
                                stdin=source, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=1800)
    if result.returncode:
        raise RuntimeError('测试库导入失败，测试应用未启动')


def main(args):
    os.umask(0o077)
    source, production = preflight()
    # 工作目录只有代码和配置，没有网站静态托管入口。
    PROJECT.mkdir(mode=0o700)
    work = PROJECT / 'setup'
    work.mkdir(mode=0o700)
    root_cnf = source_cnf = test_cnf = None
    state = {'status': 'preparing', 'database': DATABASE, 'container': CONTAINER,
             'source_image': source['Config']['Image'], 'public_url': PUBLIC_URL,
             'data_tables': DATA_TABLES, 'started_at': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())}
    try:
        # 新版宝塔加密配置字段，使用面板自身读取接口，凭据仅在子进程管道中传递。
        panel_script = (
            "import sys;sys.path.insert(0,'class');import public;"
            "sys.stdout.write(public.M('config').where('id=?',(1,)).getField('mysql_root'))"
        )
        panel = subprocess.run(['/www/server/panel/pyenv/bin/python3', '-c', panel_script],
                               cwd='/www/server/panel', stdout=subprocess.PIPE,
                               stderr=subprocess.PIPE, timeout=30)
        if panel.returncode or not panel.stdout:
            raise RuntimeError('无法通过宝塔读取数据库管理员配置')
        root_password = panel.stdout.decode()
        root_cnf = credentials(work / 'root.cnf', dict(production, DB_USER='root', DB_PASSWORD=root_password))
        exists = query(root_cnf, "SELECT SCHEMA_NAME FROM information_schema.SCHEMATA WHERE SCHEMA_NAME='my_order_staging'")
        users = query(root_cnf, "SELECT User FROM mysql.user WHERE User='my_order_staging'")
        if exists or users:
            raise RuntimeError('测试库或数据库账号已存在，拒绝覆盖')
        non_innodb = query(root_cnf, "SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA='my_order' AND ENGINE <> 'InnoDB'")
        if non_innodb:
            raise RuntimeError('来源存在非 InnoDB 表，需另定一致性备份方式')
        manifest = unpack(args.archive, args.sha256, work / 'bundle')
        state['release'] = manifest['id']
        image = build_image(work, work / 'bundle', manifest, source)
        state['image'] = image
        print('独立镜像构建完成', flush=True)

        source_cnf = credentials(work / 'source.cnf', production)
        dump_to(source_cnf, work / 'schema.sql', 'my_order', ['--no-data'])
        dump_to(source_cnf, work / 'orders.sql', 'my_order', ['--no-create-info'])
        state['snapshot_sha256'] = digest(work / 'orders.sql')
        state['snapshot_at'] = time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())
        # 专用账号只授权精确测试库；下划线需要转义，避免数据库授权通配匹配。
        password = secrets.token_hex(32)
        # MySQL 5.7 无 partial_revokes；SHOW 在旧版本返回空结果而不是报错。
        partial_revokes = query(root_cnf, "SHOW GLOBAL VARIABLES LIKE 'partial_revokes'")
        literal_grants = bool(partial_revokes and partial_revokes.split()[-1].upper() in ('ON', '1'))
        grant_database = 'my_order_staging' if literal_grants else 'my\\_order\\_staging'
        query(root_cnf, "CREATE DATABASE `my_order_staging` CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;"
              "CREATE USER 'my_order_staging'@'127.0.0.1' IDENTIFIED BY '" + password + "';"
              "CREATE USER 'my_order_staging'@'localhost' IDENTIFIED BY '" + password + "';"
              "GRANT ALL PRIVILEGES ON `" + grant_database + "`.* TO 'my_order_staging'@'127.0.0.1';"
              "GRANT ALL PRIVILEGES ON `" + grant_database + "`.* TO 'my_order_staging'@'localhost';")
        env = {'NODE_ENV': 'production', 'APP_ENV': 'staging', 'HOST': '127.0.0.1', 'PORT': str(PORT),
               'DB_HOST': '127.0.0.1', 'DB_PORT': production.get('DB_PORT', '3306'),
               'DB_NAME': DATABASE, 'DB_USER': ACCOUNT, 'DB_PASSWORD': password,
               'SESSION_SECRET': secrets.token_hex(32), 'APP_ORIGIN': PUBLIC_URL,
               'PUBLIC_BASE_URL': PUBLIC_URL, 'TRUST_PROXY': 'true', 'COOKIE_SECURE': 'false',
               'SEVENTEENTRACK_API_KEY': '', 'SEVENTEENTRACK_STAGING_API_KEY': '',
               'WECOM_AFTER_SALES_WEBHOOK': '', 'WECOM_CHANNEL_CHANGE_WEBHOOK': '',
               'WECOM_AFTER_SALES_APP_URL': ''}
        test_cnf = credentials(work / 'target.cnf', env)
        if query(test_cnf, 'SELECT id FROM my_order.orders LIMIT 1', allow_failure=True) is not None:
            raise RuntimeError('测试账号可访问正式库，停止部署')
        import_from(test_cnf, work / 'schema.sql')
        import_from(test_cnf, work / 'orders.sql')
        # 所有语句使用只有测试库权限的连接，仅保留物流相关订单及关联记录。
        query(test_cnf, "DELETE FROM purchases WHERE trackingNumber IS NULL OR TRIM(trackingNumber)='';"
              "DELETE i FROM order_items i LEFT JOIN purchases p ON p.itemId=i.id WHERE p.id IS NULL;"
              "DELETE o FROM orders o LEFT JOIN order_items i ON i.orderId=o.id WHERE i.id IS NULL;"
              "UPDATE stores SET clientId=NULL, clientSecret=NULL;", DATABASE)
        state['counts'] = {table: int(query(test_cnf, 'SELECT COUNT(*) FROM `' + table + '`', DATABASE))
                           for table in DATA_TABLES}
        empty_tables = ('sessions', 'after_sale_notifications', 'walmart_sync_states', 'audit_logs',
                        'purchase_after_sales', 'purchase_after_sale_records', 'uploads')
        for table in empty_tables:
            if query(test_cnf, 'SELECT COUNT(*) FROM `' + table + '`', DATABASE) != '0':
                raise RuntimeError('测试库隔离检查失败：' + table)
        env_file = save_environment(PROJECT, env)
        storage = PROJECT / 'backend/storage'
        storage.mkdir(parents=True)
        run(['docker', 'run', '--rm', '--network', 'host', '--env-file', str(env_file),
             image, 'node', 'backend/scripts/migrate-db.js'], work / 'migration.log')
        # 真实测试库写入+回滚，且测试用户不能跨库读取。
        verify = r'''
const mysql = require('mysql2/promise');
(async()=>{
 const c=await mysql.createConnection({host:process.env.DB_HOST,port:process.env.DB_PORT,user:process.env.DB_USER,password:process.env.DB_PASSWORD,database:process.env.DB_NAME});
 const [rows]=await c.query('SELECT id, trackingNumber FROM purchases LIMIT 1');
 if(rows.length){await c.beginTransaction();await c.query('UPDATE purchases SET trackingNumber=? WHERE id=?',['STAGING-ISOLATION-CHECK',rows[0].id]);const [changed]=await c.query('SELECT trackingNumber FROM purchases WHERE id=?',[rows[0].id]);if(changed[0].trackingNumber!=='STAGING-ISOLATION-CHECK')throw Error('write check failed');await c.rollback();}
 try{await c.query('SELECT id FROM my_order.orders LIMIT 1');throw Error('production accessible');}catch(e){if(!['ER_TABLEACCESS_DENIED_ERROR','ER_DBACCESS_DENIED_ERROR'].includes(e.code))throw e;}
 await c.end();console.log('Test database write/rollback and production access denial verified');
})().catch(()=>{console.error('Isolation verification failed');process.exit(1)});
'''
        run(['docker', 'run', '--rm', '--network', 'host', '--env-file', str(env_file),
             image, 'node', '-e', verify], work / 'isolation.log')
        state['isolation_verified'] = True
        run(['docker', 'run', '-d', '--name', CONTAINER, '--restart', 'unless-stopped',
             '--network', 'host', '--memory', '1g', '--cpus', '1', '--pids-limit', '256',
             '--env-file', str(env_file), '--mount', 'type=bind,src=' + str(storage) + ',dst=/app/backend/storage', image])
        for _ in range(30):
            try:
                if json.loads(urlopen('http://127.0.0.1:3102/api/health', timeout=2).read()).get('ok'):
                    break
            except Exception:
                time.sleep(1)
        else:
            raise RuntimeError('测试容器健康检查失败')
        nginx = '''server {
    listen 8082;
    server_name 47.102.186.54;
    client_max_body_size 100m;
    access_log /www/wwwlogs/my-order-staging.log;
    error_log /www/wwwlogs/my-order-staging.error.log;
    location / {
        proxy_pass http://127.0.0.1:3102;
        proxy_set_header Host $http_host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_read_timeout 120s;
    }
}
'''
        with NGINX.open('x') as output:
            output.write(nginx)
        try:
            run(['/www/server/nginx/sbin/nginx', '-t'])
        except Exception:
            NGINX.unlink()  # 只移除本次创建且校验失败的新站点配置。
            raise
        run(['/www/server/nginx/sbin/nginx', '-s', 'reload'])
        # 正式容器必须与只读预检时相同，旧测试容器始终保留。
        current = inspect_container('my-order')
        if current['Id'] != source['Id'] or not current['State']['Running']:
            raise RuntimeError('正式容器在部署期间发生变化，请核查')
        if not json.loads(urlopen('http://127.0.0.1:3100/api/health', timeout=5).read()).get('ok'):
            raise RuntimeError('正式环境健康检查未通过')
        state['status'] = 'running-local'
        print(json.dumps(state, ensure_ascii=False, indent=2), flush=True)
    except Exception:
        state['status'] = 'failed'
        raise
    finally:
        save_json(work / 'state.json', state)
        for path in (root_cnf, source_cnf, test_cnf):
            if path and path.exists():
                path.unlink()


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('archive')
    parser.add_argument('--sha256', required=True)
    try:
        main(parser.parse_args())
    except Exception as error:
        # SQL、凭据和第三方错误不写入终端。
        print('测试环境部署未完成：' + str(error), flush=True)
        raise SystemExit(1)
