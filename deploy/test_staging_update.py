import importlib.util
from pathlib import Path
import unittest

spec = importlib.util.spec_from_file_location('staging_update', Path(__file__).with_name('staging-update.py'))
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)

class StagingUpdateTest(unittest.TestCase):
    def setUp(self):
        self.env = dict(APP_ENV='staging', DB_NAME='my_order_staging', DB_USER='my_order_staging',
                        DB_HOST='127.0.0.1', PORT='3102', HOST='127.0.0.1', DB_PASSWORD='test',
                        SESSION_SECRET='keep-session', TRACK123_API_SECRET='old', SEVENTEENTRACK_API_KEY='prod')
    def test_reject_other_targets(self):
        for key, value in [('APP_ENV','production'), ('DB_NAME','my_order'), ('DB_USER','root'),
                           ('DB_HOST','other-host'), ('PORT','3100'), ('HOST','0.0.0.0')]:
            with self.subTest(key=key), self.assertRaises(ValueError):
                module.updated_environment(dict(self.env, **{key:value}), 'test-key')
    def test_preserve_database_and_session_remove_old_keys(self):
        result = module.updated_environment(self.env, 'test-key')
        self.assertEqual(result['DB_PASSWORD'], 'test')
        self.assertEqual(result['SESSION_SECRET'], 'keep-session')
        self.assertEqual(result['SEVENTEENTRACK_STAGING_API_KEY'], 'test-key')
        self.assertNotIn('TRACK123_API_SECRET', result)
        self.assertNotIn('SEVENTEENTRACK_API_KEY', result)
        self.assertIn('TRACK123_API_SECRET', self.env)
    def test_reject_env_injection(self):
        for value in ('', 'key\nDB_NAME=my_order', 'key\0', 'key\r'):
            with self.assertRaises(ValueError): module.updated_environment(self.env, value)
