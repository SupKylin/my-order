"""只更新既有物流测试站；不创建数据库，不复制或更新正式库。Python 3.6+。"""
import json
import os
from pathlib import Path
import sys
from urllib.request import Request, urlopen

import release
from runtime import inspect_container, save_environment, save_json

PROJECT = Path('/www/wwwroot/my-order-staging')
BACKUPS = Path('/www/backup/my-order-staging/releases')
CONTAINER = 'my-order-staging'
DATABASE = 'my_order_staging'


def ensure_staging(env):
    expected = {'APP_ENV': 'staging', 'DB_NAME': DATABASE, 'DB_USER': DATABASE,
                'DB_HOST': '127.0.0.1', 'PORT': '3102', 'HOST': '127.0.0.1'}
    if any(env.get(k) != v for k, v in expected.items()):
        raise ValueError('测试站配置不符合预期，停止更新')


def updated_environment(env, key):
    ensure_staging(env)
    if not key or any(c in key for c in '\r\n\0'):
        raise ValueError('密钥文件无效')
    new = dict(env)
    for name in ('TRACK123_API_SECRET', 'TRACK123_STAGING_API_SECRET', 'SEVENTEENTRACK_API_KEY'):
        new.pop(name, None)
    new['SEVENTEENTRACK_STAGING_API_KEY'] = key
    return new


def main():
    if sys.platform != 'linux' or os.geteuid() != 0:
        raise ValueError('请在服务器宝塔终端以管理员运行')
    os.umask(0o077)
    folder = Path(__file__).resolve().parent
    manifest = json.loads((folder / 'update.json').read_text())
    archive = folder / manifest['archive']
    if archive.parent != folder or not archive.is_file():
        raise ValueError('更新包路径无效')
    key_file = folder / '17track.key'
    replacement_key = None
    if key_file.is_file():
        key_file.chmod(0o600)
        replacement_key = key_file.read_text().strip()
    protected = {name: inspect_container(name)['Id'] for name in ('my-order', 'my-order-test')}
    captured = {}
    original_validate = release.validate_runtime

    def validate(info, project, database):
        if project != PROJECT or database != DATABASE or info.get('Name') != '/' + CONTAINER:
            raise ValueError('仅允许更新指定测试容器')
        current = original_validate(info, project, database)
        key = current.get('SEVENTEENTRACK_STAGING_API_KEY') if replacement_key is None else replacement_key
        env = updated_environment(current, key)
        # 在停止测试站之前验证服务器出口 IP 和密钥权限，不注册运单、不消耗额度。
        request = Request('https://api.17track.net/track/v2.4/getquota', data=b'[]',
                          headers={'17token': key, 'Content-Type': 'application/json'}, method='POST')
        with urlopen(request, timeout=20) as response:
            quota = json.loads(response.read())
        if quota.get('code') != 0 or not isinstance(quota.get('data', {}).get('quota_remain'), (int, float)):
            raise ValueError('17TRACK认证未通过，请检查密钥和IP白名单')
        print('17TRACK认证通过，剩余额度：' + str(quota['data']['quota_remain']), flush=True)
        captured['env'] = env
        return env

    def start(name, image, env_file, storage, restart):
        if name != CONTAINER or storage != PROJECT / 'backend/storage':
            raise ValueError('禁止操作其他容器或存储目录')
        # 保留首次安装时的资源限制，避免更新后失去限制。
        release.run(['docker', 'run', '-d', '--name', name, '--restart', restart,
                     '--network', 'host', '--memory', '1g', '--cpus', '1', '--pids-limit', '256',
                     '--env-file', str(env_file), '--mount',
                     'type=bind,src=' + str(storage) + ',dst=/app/backend/storage', image])

    release.validate_runtime = validate
    release.start_container = start
    sys.argv = [str(folder / 'release.py'), '--project', str(PROJECT), '--container', CONTAINER,
                '--database', DATABASE, '--backups', str(BACKUPS), 'publish', str(archive),
                '--sha256', manifest['sha256']]
    release.main()
    save_environment(PROJECT, captured['env'])
    for name, identity in protected.items():
        current = inspect_container(name)
        if current['Id'] != identity or not current['State']['Running']:
            raise ValueError('其他环境运行状态有变化，请核查')
    for port in (3100, 3101, 3102):
        with urlopen('http://127.0.0.1:' + str(port) + '/api/health', timeout=10) as response:
            if not json.loads(response.read()).get('ok'):
                raise ValueError('健康检查未通过')
    save_json(PROJECT / 'setup/17track-update.json', {'status': 'success', 'release': manifest['release'],
              'provider': '17TRACK', 'key_configured': True, 'other_containers_unchanged': True})
    print('更新完成：打开 http://47.102.186.54:8082/tracking 并刷新页面。', flush=True)


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        # 不输出第三方响应或任何可能包含密钥的异常文本。
        print('更新未完成（' + type(error).__name__ + '）。请保留日志并联系协助，勿重复执行。', flush=True)
        raise SystemExit(1)
