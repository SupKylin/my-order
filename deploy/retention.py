#!/usr/bin/env python3
"""订单系统保留策略。默认预览；--apply 才执行。与发布共用锁，不进行全局 Docker prune。"""

import argparse
from datetime import datetime, timedelta, timezone
import gzip
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import sys
import tempfile

from runtime import backup_database, environment, inspect_container, run, save_json, validate_runtime
from bundle import digest

BEIJING = timezone(timedelta(hours=8))
RELEASE = re.compile(r"^[0-9]{17}-[a-f0-9]{6}$")
BACKUP = re.compile(r"^(?:daily-[0-9]{8}-[0-9]{6}|release-[0-9]{17}-[a-f0-9]{6})$")


def read_json(target):
    return json.loads(target.read_text(encoding='utf-8'))


def iso_date(value):
    # 宝塔主机仍使用 Python 3.6，不能依赖 datetime.fromisoformat。
    value = re.sub(r'([+-]\d\d):(\d\d)$', r'\1\2', value.replace('Z', '+0000'))
    for pattern in ('%Y-%m-%dT%H:%M:%S.%f%z', '%Y-%m-%dT%H:%M:%S%z'):
        try:
            return datetime.strptime(value, pattern)
        except ValueError:
            pass
    raise ValueError('备份时间格式无效')


def checked_child(root, target):
    root, target = Path(root), Path(target)
    if root.is_symlink() or root.resolve() != root.absolute():
        raise ValueError('保留目录不能是软链接')
    if target.parent != root or target.is_symlink() or target.resolve().parent != root.resolve():
        raise ValueError('路径越界或为软链接，拒绝清理')
    return target


def tree_size(target):
    if target.is_symlink():
        raise ValueError('目录包含软链接，保留并等待检查')
    if target.is_dir() and os.path.ismount(str(target)):
        raise ValueError('目录包含挂载点，保留并等待检查')
    if target.is_file():
        return target.stat().st_size
    return sum(tree_size(child) for child in target.iterdir())


def backup_period_keep(records):
    """最近7个有备份的日期、4周、3月各保留一份，取并集；另保留最新恢复验证基线。"""
    ordered = sorted(records, key=lambda row: row['createdAt'], reverse=True)
    latest_verified = next((row['name'] for row in ordered if row.get('restoreVerified')), None)
    keep = {latest_verified} if latest_verified else set()
    for count, key in [
        (7, lambda date: date.date().isoformat()),
        (4, lambda date: date.isocalendar()[:2]),
        (3, lambda date: (date.year, date.month)),
    ]:
        seen = set()
        for row in ordered:
            bucket = key(iso_date(row['createdAt']).astimezone(BEIJING))
            if bucket not in seen and len(seen) < count:
                seen.add(bucket)
                keep.add(row['name'])
    return keep


def backup_inventory(root, database):
    rows = []
    if not root.exists():
        return rows
    for directory in sorted(root.iterdir()):
        if not BACKUP.fullmatch(directory.name):
            continue
        checked_child(root, directory)
        meta = read_json(directory / 'backup.json')
        if meta.get('database') != database:
            raise ValueError('备份库名不匹配')
        archive = directory / 'database.sql.gz'
        size = tree_size(directory)
        verified = False
        receipt = directory / 'restore-verified.json'
        if receipt.exists():
            proof = read_json(receipt)
            verified = (proof.get('sha256') == meta.get('archiveSha256') and
                        proof.get('database') == database and proof.get('result') == 'passed')
        rows.append({'name': directory.name, 'createdAt': meta['createdAt'], 'bytes': size,
                     'restoreVerified': verified, 'archiveSha256': meta['archiveSha256'],
                     'exists': archive.is_file()})
    return rows


def release_plan(root, project, container, database, current, containers):
    records, protected = [], []
    for directory in sorted(root.iterdir()):
        if not directory.is_dir() or not RELEASE.fullmatch(directory.name):
            continue
        try:
            checked_child(root, directory)
            state = read_json(directory / 'state.json')
            if (state.get('project') != str(project) or state.get('container') != container or
                    state.get('database') != database or state.get('release') != directory.name):
                raise ValueError('非本项目发布记录')
            if state.get('status') != 'success':
                raise ValueError('失败、回退或未完成发布需要保留')
            if state.get('previous') != container + '-before-' + directory.name:
                raise ValueError('旧容器名与发布编号不符')
            records.append((directory, state))
        except (ValueError, OSError, KeyError) as error:
            protected.append({'release': directory.name, 'reason': str(error)})
    # 每个发布目录含发布前的旧容器，保留最新三目录可回退三个版本。
    keep = {directory.name for directory, _ in sorted(records, key=lambda pair: pair[0].name, reverse=True)[:3]}
    for directory, state in records:
        if (current['Config']['Image'] == state['image'] or
                (current['Config'].get('Labels') or {}).get('com.my-order.release') == directory.name or
                current.get('Image') == state['previousImage']):
            keep.add(directory.name)
    candidates = []
    for directory, state in records:
        if directory.name in keep:
            protected.append({'release': directory.name, 'reason': '当前版本或最近三个成功发布'})
            continue
        try:
            size = tree_size(directory)
            old = next((info for info in containers if info.get('Name', '').lstrip('/') == state['previous']), None)
            if old and (old['State']['Running'] or old['Image'] != state['previousImage']):
                raise ValueError('旧容器仍在运行或镜像已变化')
            if old:
                # 防止误删名称相似的其他项目容器。
                if environment(old).get('DB_NAME') != database:
                    raise ValueError('旧容器不属于目标数据库')
                mounts = old.get('Mounts', [])
                if not any(mount.get('Source') == str(project / 'backend/storage') for mount in mounts):
                    raise ValueError('旧容器的存储目录不符')
            backup = read_json(directory / 'backup.json')
            if backup.get('database') != database or not (directory / 'database-before.sql').is_file():
                raise ValueError('原发布数据库备份不完整，保留待检查')
            candidates.append({'release': directory.name, 'bytes': size,
                               'previous': state['previous'], 'previousImage': state['previousImage'],
                               'image': state['image'], 'hasContainer': bool(old)})
        except (ValueError, OSError, KeyError) as error:
            protected.append({'release': directory.name, 'reason': str(error)})
    return {'candidates': candidates, 'protected': protected,
            'candidateBytes': sum(row['bytes'] for row in candidates)}


def compressed_backup(source, destination, meta):
    """先完整复制并解压校验原始SHA256，原备份才能随旧发布目录删除。"""
    checked_child(destination.parent, destination)
    if digest(source) != meta['sha256']:
        raise ValueError('原数据库备份校验失败，拒绝清理发布目录')
    if destination.exists():
        tree_size(destination)
        existing = read_json(destination / 'backup.json')
        if existing['sha256'] != meta['sha256'] or digest(destination / 'database.sql.gz') != existing['archiveSha256']:
            raise ValueError('归档备份校验不一致')
        return
    temporary = Path(tempfile.mkdtemp(prefix='.pending-', dir=str(destination.parent)))
    try:
        archive = temporary / 'database.sql.gz'
        with source.open('rb') as incoming, gzip.open(str(archive), 'wb', compresslevel=6) as outgoing:
            shutil.copyfileobj(incoming, outgoing, 1024 * 1024)
        actual = hashlib.sha256()
        with gzip.open(str(archive), 'rb') as incoming:
            for block in iter(lambda: incoming.read(1024 * 1024), b''):
                actual.update(block)
        if actual.hexdigest() != meta['sha256']:
            raise ValueError('数据库压缩归档复核失败')
        save_json(temporary / 'backup.json', dict(meta, archiveSha256=digest(archive)))
        temporary.rename(destination)
    finally:
        if temporary.exists():
            shutil.rmtree(str(temporary))


def create_daily_backup(root, env, mysqldump, now):
    name = 'daily-' + now.astimezone(BEIJING).strftime('%Y%m%d-%H%M%S')
    temporary = Path(tempfile.mkdtemp(prefix='.dump-', dir=str(root)))
    try:
        backup_database(temporary, env, mysqldump)
        meta = read_json(temporary / 'backup.json')
        meta['createdAt'] = now.isoformat()
        compressed_backup(temporary / 'database-before.sql', root / name, meta)
    finally:
        shutil.rmtree(str(temporary))


def rotation_plan(root, database):
    records = backup_inventory(root, database)
    keep = backup_period_keep(records)
    # 恢复验证凭据必须由实际的隔离恢复演练产生；完整性哈希不能冒充可恢复验证。
    has_restore = any(row['restoreVerified'] and row['exists'] for row in records)
    candidates = [row for row in records if row['name'] not in keep] if has_restore else []
    return {'candidates': candidates, 'count': len(records), 'protected': len(records) - len(candidates),
            'blocked': None if has_restore else '尚无实际恢复演练凭据，暂不删除任何数据库备份'}


def prune_releases(plan, root, backups, database, report):
    removed_containers = set()
    for row in plan['candidates']:
        directory = checked_child(root, root / row['release'])
        tree_size(directory)  # 再次拒绝软链接。
        meta = read_json(directory / 'backup.json')
        if meta.get('database') != database:
            raise ValueError('备份库名不匹配')
        meta['createdAt'] = datetime.strptime(row['release'][:14], '%Y%m%d%H%M%S').replace(tzinfo=timezone.utc).isoformat()
        compressed_backup(directory / 'database-before.sql', backups / ('release-' + row['release']), meta)
        if row['hasContainer']:
            old = inspect_container(row['previous'])
            if old['State']['Running'] or old['Image'] != row['previousImage']:
                raise ValueError('旧容器状态变化，停止清理')
            run(['docker', 'rm', row['previous']])  # 不使用 force，不删除卷。
            removed_containers.add(row['previous'])
        # 先清目录，仍保留的状态文件引用的镜像永不自动删除。
        shutil.rmtree(str(directory))
        report['releases'].append(row['release'])
    return removed_containers


def prune_images(plan, root, report):
    # 仅处理本次已清理发布中的镜像标签；没有记录的历史镜像留待单独核对。
    names = run(['docker', 'ps', '-aq']).splitlines()
    infos = json.loads(run(['docker', 'inspect'] + names)) if names else []
    protected_ids = {info['Image'] for info in infos}
    protected_tags = set()
    for directory in root.iterdir():
        if not RELEASE.fullmatch(directory.name) or not (directory / 'state.json').exists():
            continue
        state = read_json(directory / 'state.json')
        protected_ids.add(state.get('previousImage'))
        protected_tags.add(state.get('image'))
    for ref in {value for row in plan['candidates'] for value in (row['image'], row['previousImage'])}:
        try:
            info = json.loads(run(['docker', 'image', 'inspect', ref]))[0]
            if info['Id'] in protected_ids:
                continue
            for tag in info.get('RepoTags') or []:
                if tag in protected_tags or not re.fullmatch(r'(my-order:release-[0-9]{17}-[a-f0-9]{6}|my-order-runtime:[a-f0-9]+)', tag):
                    continue
                run(['docker', 'image', 'rm', tag])
                report['imageTags'].append(tag)
        except RuntimeError:
            report['warnings'].append('镜像仍被引用或已不存在，跳过：' + ref)


def prune_backups(plan, root, database, report):
    # 清理前验证至少一份真实恢复过的基线仍存在且哈希一致。
    records = backup_inventory(root, database)
    if not any(row['restoreVerified'] and row['exists'] and
               digest(root / row['name'] / 'database.sql.gz') == row['archiveSha256'] for row in records):
        return
    allowed = {row['name'] for row in rotation_plan(root, database)['candidates']}
    for row in plan['candidates']:
        if row['name'] not in allowed:
            continue
        directory = checked_child(root, root / row['name'])
        tree_size(directory)
        shutil.rmtree(str(directory))
        report['databaseBackups'].append(row['name'])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--project', default='/www/wwwroot/my-order')
    parser.add_argument('--container', default='my-order')
    parser.add_argument('--database', default='my_order')
    parser.add_argument('--releases', default='/www/backup/my-order/releases')
    parser.add_argument('--backups', default='/www/backup/my-order/retained-databases')
    parser.add_argument('--mysqldump', default='/www/server/mysql/bin/mysqldump')
    parser.add_argument('--apply', action='store_true')
    parser.add_argument('--application', action='store_true', help='调用容器内 Excel/操作日志保留工具')
    args = parser.parse_args()
    if sys.platform != 'linux':
        raise ValueError('服务器维护工具只在 Linux 运行；测试使用临时目录')
    os.umask(0o077)
    project, root, backups = [Path(value).absolute() for value in (args.project, args.releases, args.backups)]
    for target in (project, root, backups):
        if target.is_symlink() or target.resolve() != target:
            raise ValueError('禁止使用软链接目录')
    if (not root.is_dir() or backups == root or root in backups.parents or backups in root.parents
            or project in backups.parents or project in root.parents):
        raise ValueError('发布备份和独立备份必须在项目外，且相互独立')
    import fcntl
    with (root / '.release.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        info = inspect_container(args.container)
        env = validate_runtime(info, project, args.database)
        now = datetime.now(timezone.utc)
        if args.apply:
            backups.mkdir(mode=0o700, parents=True, exist_ok=True)
            # 任何删除前先制作一份新的可校验数据库备份。
            create_daily_backup(backups, env, args.mysqldump, now)
        names = run(['docker', 'ps', '-aq']).splitlines()
        containers = json.loads(run(['docker', 'inspect'] + names)) if names else []
        releases = release_plan(root, project, args.container, args.database, info, containers)
        rotation = rotation_plan(backups, args.database)
        report = {'generatedAt': now.isoformat(), 'mode': 'apply' if args.apply else 'preview',
                  'releasePlan': releases, 'databaseBackupPlan': rotation,
                  'migrationArchives': '独立迁移归档暂不自动删除；稳定14天后另行核对重复文件及完整恢复副本',
                  'releases': [], 'imageTags': [], 'databaseBackups': [], 'warnings': []}
        if args.apply:
            # 明细先落盘，进程中断仍可追踪本次候选，不记录环境变量或密码。
            reports = backups / 'reports'
            reports.mkdir(exist_ok=True)
            journal = reports / (now.strftime('%Y%m%d-%H%M%S') + '.json')
            save_json(journal, report)
            try:
                if args.application:
                    report['application'] = json.loads(run(['docker', 'exec', args.container, 'node',
                        'backend/scripts/retention.js', '--apply']))
                prune_releases(releases, root, backups, args.database, report)
                prune_images(releases, root, report)
                prune_backups(rotation, backups, args.database, report)
            finally:
                save_json(journal, report)
        elif args.application:
            report['application'] = json.loads(run(['docker', 'exec', args.container, 'node',
                'backend/scripts/retention.js', '--preview']))
        print(json.dumps(report, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        print('保留策略任务失败：' + str(error), file=sys.stderr)
        sys.exit(1)
