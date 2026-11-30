import test from 'node:test';
import assert from 'node:assert/strict';
import { runtimeEnvironment } from '../src/lib/environment.js';
import { config } from '../src/config.js';
import { WalmartClient } from '../src/services/walmart/client.js';
import { sendWecom } from '../src/services/wecom-after-sales.js';
import { seventeenTrackRequest } from '../src/services/seventeen-track.js';

test('测试模式拒绝正式库和通用账号，并隔离登录 Cookie', () => {
  const env = {
    APP_ENV: 'staging',
    DB_NAME: 'my_order_staging',
    DB_USER: 'my_order_staging',
    DB_PASSWORD: 'test',
  };
  assert.equal(runtimeEnvironment(env).cookieName, 'order.staging.sid');
  assert.throws(() => runtimeEnvironment({ ...env, DB_NAME: 'my_order' }), /DB_NAME/);
  assert.throws(() => runtimeEnvironment({ ...env, DB_USER: 'root' }), /DB_USER/);
  assert.throws(() => runtimeEnvironment({ ...env, DB_PASSWORD: '' }), /密码/);
  assert.throws(() => runtimeEnvironment({ APP_ENV: 'stagng' }), /APP_ENV/);
  assert.equal(runtimeEnvironment({}).cookieName, 'order.sid');
});

test('测试模式阻止真实 Walmart 请求和通知，允许显式配置的物流接口', async () => {
  const previous = config.environment;
  config.environment = runtimeEnvironment({
    APP_ENV: 'staging',
    DB_NAME: 'my_order_staging',
    DB_USER: 'my_order_staging',
    DB_PASSWORD: 'test',
  });
  const forbidden = () => assert.fail('不得调用外部接口');
  try {
    const client = new WalmartClient(
      { clientId: 'copied-id', clientSecret: 'copied-secret' },
      { fetchImpl: forbidden },
    );
    await assert.rejects(client.transport('/v3/orders/test/acknowledge', { method: 'POST' }), {
      status: 403,
    });
    assert.deepEqual(await sendWecom('test', 'https://example.com', forbidden), {
      ok: false,
      error: 'STAGING_DISABLED',
    });
    await assert.rejects(
      seventeenTrackRequest('gettrackinfo', {}, { secret: '', transport: forbidden }),
      {
        status: 424,
      },
    );
    let called = false;
    await seventeenTrackRequest('gettrackinfo', [{ number: 'TEST-123' }], {
      secret: 'dedicated-test-key',
      transport: async (url, options) => {
        called = true;
        assert.equal(options.headers['17token'], 'dedicated-test-key');
        return new Response(JSON.stringify({ code: 0, data: { accepted: [], rejected: [] } }));
      },
    });
    assert.equal(called, true);
  } finally {
    config.environment = previous;
  }
});
