import test from 'node:test';
import assert from 'node:assert/strict';
import {
  publicShipment,
  seventeenTrackRequest,
  trackingError,
} from '../src/services/seventeen-track.js';

const success = { code: 0, data: { accepted: [{ number: 'TEST-123' }], rejected: [] } };
const mock = (value) => async () => new Response(JSON.stringify(value));

test('17TRACK v2.4 使用 17token 和 number 数组，密钥不进入请求体', async () => {
  for (const path of ['register', 'gettrackinfo']) {
    const data = await seventeenTrackRequest(path, [{ number: 'TEST-123' }], {
      secret: 'test-secret',
      transport: async (url, options) => {
        assert.equal(url, `https://api.17track.net/track/v2.4/${path}`);
        assert.equal(options.method, 'POST');
        assert.equal(options.headers['17token'], 'test-secret');
        assert.equal(options.headers['content-type'], 'application/json');
        assert.equal(options.body, '[{"number":"TEST-123"}]');
        assert.ok(options.signal instanceof AbortSignal);
        return new Response(JSON.stringify(success));
      },
    });
    assert.deepEqual(data.accepted, [{ number: 'TEST-123' }]);
  }
});

test('缺密钥或非法接口不发起外部请求', async () => {
  const transport = () => assert.fail('不应请求');
  await assert.rejects(seventeenTrackRequest('register', [], { secret: '', transport }), {
    status: 424,
  });
  await assert.rejects(seventeenTrackRequest('delete', [], { secret: 'test', transport }), {
    status: 400,
  });
});

test('同时处理 HTTP 失败、网络失败、错误业务码及 code=0/data.errors', async () => {
  const transports = [
    async () => {
      throw new Error('private-key');
    },
    async () => new Response('private-key', { status: 429 }),
    async () => new Response('invalid json'),
    mock({ code: -18010002, message: 'private-key' }),
    mock({ code: 0, data: { errors: [{ code: -18019908, message: 'private-key' }] } }),
    mock({ code: 0, data: { accepted: {}, rejected: [] } }),
    mock({ code: 0, data: { accepted: [] } }),
    mock(null),
    mock({ code: '0', data: success.data }),
  ];
  for (const transport of transports) {
    await assert.rejects(
      seventeenTrackRequest('gettrackinfo', [], { secret: 'test', transport }),
      (error) => {
        assert.equal(error.status, 502);
        assert.ok(!error.message.includes('private-key'));
        return true;
      },
    );
  }
});

test('官方 v2.4 多承运商轨迹按时间倒序展示，不转发客户信息', () => {
  const shipment = publicShipment({
    number: 'TEST-123',
    carrier: 100003,
    phone_number: 'private-phone',
    tag: 'private-tag',
    track_info: {
      shipping_info: { recipient_address: { street: 'private-street' } },
      latest_status: { status: 'Delivered', sub_status: 'Delivered_Other' },
      latest_event: { time_iso: '2026-11-30T12:00:00+08:00' },
      tracking: {
        providers: [
          {
            provider: { name: 'First Carrier' },
            events: [
              {
                time_iso: '2026-11-29T10:00:00+08:00',
                description: 'Departed',
                location: 'Shanghai',
                sub_status: 'InTransit_Departure',
                address: { street: 'private-street' },
              },
            ],
          },
          {
            provider: { name: 'Last Carrier' },
            events: [
              {
                time_iso: '2026-11-30T12:00:00+08:00',
                description: 'Delivered',
                description_translation: { description: '已签收' },
                stage: 'Delivered',
                location: 'Destination',
              },
            ],
          },
        ],
      },
    },
  });
  assert.equal(shipment.trackNo, 'TEST-123');
  assert.equal(shipment.transitStatus, 'Delivered');
  assert.equal(shipment.localLogisticsInfo.courierCode, '100003');
  assert.equal(shipment.localLogisticsInfo.courierNameEN, 'First Carrier / Last Carrier');
  assert.deepEqual(
    shipment.localLogisticsInfo.trackingDetails.map((e) => e.eventDetail),
    ['已签收', 'Departed'],
  );
  assert.equal(shipment.localLogisticsInfo.trackingDetails[0].courierName, 'Last Carrier');
  assert.ok(!JSON.stringify(shipment).includes('private-'));
});

test('注册后空数据、原始时间及仅最新事件均可安全展示', () => {
  assert.equal(publicShipment({ number: 'TEST-123', track_info: null }).transitStatus, null);
  const event = { time_raw: { date: '2026-11-30', time: '12:00:00' }, description: 'Received' };
  const shipment = publicShipment({ number: 'TEST-123', track_info: { latest_event: event } });
  assert.equal(shipment.lastTrackingTime, '2026-11-30 12:00:00');
  assert.equal(shipment.localLogisticsInfo.trackingDetails.length, 1);
});

test('轨迹响应限制条数，供应商拒绝原因翻译并保留数字错误码', () => {
  const shipment = publicShipment({
    number: 'TEST-123',
    track_info: {
      tracking: {
        providers: [
          null,
          { events: [null, ...Array.from({ length: 220 }, () => ({ description: 'Event' }))] },
        ],
      },
    },
  });
  assert.equal(shipment.localLogisticsInfo.trackingDetails.length, 200);
  assert.match(trackingError({ code: -18019903 }).message, /承运商编码/);
  assert.match(trackingError({ code: -18019908 }).message, /额度/);
  assert.deepEqual(trackingError({ code: -999, message: 'private-data' }), {
    code: -999,
    message: '17TRACK 请求未成功（-999）',
  });
});
