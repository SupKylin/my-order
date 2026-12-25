"""仅临时目录与模拟Docker，绝不删除真实发布资料。"""
from datetime import datetime, timedelta, timezone
import gzip
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import retention
from bundle import digest


class RetentionTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name).resolve()
        self.releases = self.root / 'releases'
        self.backups = self.root / 'databases'
        self.project = self.root / 'project'
        for directory in (self.releases, self.backups, self.project):
            directory.mkdir()
        self.containers = []

    def tearDown(self):
        self.temp.cleanup()

    def release(self, index, status='success'):
        name = '202611{:02d}010000000-abcdef'.format(index)
        directory = self.releases / name
        directory.mkdir()
        state = {'release': name, 'project': str(self.project), 'container': 'my-order',
                 'database': 'my_order', 'status': status, 'previous': 'my-order-before-' + name,
                 'previousImage': 'sha256:old' + str(index), 'image': 'my-order:release-' + name}
        (directory / 'state.json').write_text(json.dumps(state))
        source = directory / 'database-before.sql'
        source.write_bytes(b'CREATE TABLE example(id int);\n')
        (directory / 'backup.json').write_text(json.dumps({'database': 'my_order', 'sha256': digest(source)}))
        self.containers.append({'Name': '/' + state['previous'], 'Image': state['previousImage'],
                                'State': {'Running': False}, 'Config': {'Env': ['DB_NAME=my_order']},
                                'Mounts': [{'Source': str(self.project / 'backend/storage')}]})
        return state, directory

    def plan(self, current):
        return retention.release_plan(self.releases, self.project, 'my-order', 'my_order',
                                      {'Config': {'Image': current}}, self.containers)

    def test_keep_current_latest_three_failed_and_running(self):
        rows = [self.release(index) for index in range(1, 7)]
        self.release(7, status='failed')
        # 运行版本回退到了最旧版本，仍不可删除。
        plan = self.plan(rows[0][0]['image'])
        self.assertEqual([row['release'] for row in plan['candidates']], [rows[1][0]['release'], rows[2][0]['release']])
        self.containers[1]['State']['Running'] = True
        self.assertEqual(len(self.plan(rows[0][0]['image'])['candidates']), 1)

    def test_foreign_database_or_mount_protected(self):
        rows = [self.release(index) for index in range(1, 5)]
        self.containers[0]['Config']['Env'] = ['DB_NAME=other_service']
        self.assertEqual(len(self.plan(rows[-1][0]['image'])['candidates']), 0)

    def test_outside_paths_and_symlinks_rejected(self):
        with self.assertRaises(ValueError):
            retention.checked_child(self.releases, self.root / 'outside')
        try:
            (self.releases / 'link').symlink_to(self.backups, target_is_directory=True)
        except OSError:
            return  # Windows未授予软链接权限，越界检查仍已执行。
        with self.assertRaises(ValueError):
            retention.checked_child(self.releases, self.releases / 'link')

    def test_database_archive_verified_before_release_removal(self):
        rows = [self.release(index) for index in range(1, 5)]
        plan = self.plan(rows[-1][0]['image'])
        report = {'releases': []}
        with patch.object(retention, 'inspect_container', return_value=self.containers[0]), patch.object(retention, 'run') as command:
            retention.prune_releases(plan, self.releases, self.backups, 'my_order', report)
            command.assert_called_once_with(['docker', 'rm', rows[0][0]['previous']])
        self.assertFalse(rows[0][1].exists())
        archived = self.backups / ('release-' + rows[0][0]['release'])
        with gzip.open(str(archived / 'database.sql.gz'), 'rb') as file:
            self.assertEqual(file.read(), b'CREATE TABLE example(id int);\n')
        self.assertIsNotNone(retention.rotation_plan(self.backups, 'my_order')['blocked'])
        self.assertEqual(retention.rotation_plan(self.backups, 'my_order')['candidates'], [])

    def test_corrupt_backup_blocks_cleanup(self):
        rows = [self.release(index) for index in range(1, 5)]
        plan = self.plan(rows[-1][0]['image'])
        (rows[0][1] / 'database-before.sql').write_bytes(b'corrupt')
        with patch.object(retention, 'run') as command:
            with self.assertRaisesRegex(ValueError, '校验失败'):
                retention.prune_releases(plan, self.releases, self.backups, 'my_order', {'releases': []})
            command.assert_not_called()
        self.assertTrue(rows[0][1].exists())

    def test_backup_rotation_unique_periods_and_recovery_baseline(self):
        now = datetime(2026, 12, 11, tzinfo=timezone.utc)
        records = [{'name': str(index), 'createdAt': (now - timedelta(days=index)).isoformat()}
                   for index in range(100)]
        records[-1]['restoreVerified'] = True
        keep = retention.backup_period_keep(records)
        self.assertTrue({str(index) for index in range(7)} <= keep)
        self.assertIn('99', keep)
        self.assertNotIn('8', keep)
        self.assertLess(len(keep), 16)

    def test_image_tags_used_by_other_services_never_removed(self):
        plan = {'candidates': [{'image': 'my-order:release-20261101010000000-abcdef', 'previousImage': 'sha256:old'}]}
        calls = []
        def command(args):
            calls.append(args)
            if args == ['docker', 'ps', '-aq']:
                return 'other-service'
            if args[:2] == ['docker', 'inspect']:
                return json.dumps([{'Image': 'sha256:old'}])
            if args[:3] == ['docker', 'image', 'inspect']:
                return json.dumps([{'Id': 'sha256:old', 'RepoTags': ['my-order-runtime:abc']}])
            raise AssertionError('不应删除被其他服务引用的镜像')
        with patch.object(retention, 'run', command):
            retention.prune_images(plan, self.releases, {'imageTags': [], 'warnings': []})
        self.assertFalse(any(args[:3] == ['docker', 'image', 'rm'] for args in calls))


if __name__ == '__main__':
    unittest.main()
