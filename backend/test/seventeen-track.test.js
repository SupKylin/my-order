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
  assert.match(trackingError({ code: -18019903 }).message, /选择物流公司/);
  assert.match(trackingError({ code: -18019908 }).message, /额度/);
  assert.deepEqual(trackingError({ code: -999, message: 'private-data' }), {
    code: -999,
    message: '17TRACK 请求未成功（-999）',
  });
});

test('签收时间取明确签收节点并保留时区，发货起点优先使用揽收日期', async () => {
  const { deliverySnapshot, deliveryDisplay } = await import('../src/lib/tracking-delivery.js');
  const info = {
    latest_status: { status: 'Delivered' },
    latest_event: { time_iso: '2026-12-27T14:00:00Z' },
    tracking: {
      providers: [
        {
          events: [
            {
              sub_status: 'Delivered_Other',
              time_raw: { date: '2026-12-15', time: '18:04:05', timezone: '-05:00' },
            },
          ],
        },
      ],
    },
    milestone: [{ key_stage: 'PickedUp', time_iso: '2026-12-02T02:00:00+08:00' }],
  };
  const snap = deliverySnapshot(info, null);
  assert.equal(snap.delivery.actual, '2026-12-15T18:04:05-05:00');
  assert.equal(snap.transitDays, 13);
  delete info.tracking;
  assert.equal(deliverySnapshot(info, null).delivery.actual, null);
  assert.equal(deliverySnapshot(info, null, snap).delivery.actual, snap.delivery.actual);
  assert.equal(deliveryDisplay(deliverySnapshot(info, null), null).estimatedDelivery, null);
  info.latest_status.status = 'InTransit';
  assert.equal(
    deliveryDisplay(deliverySnapshot(info, null), '2026-11-30').estimatedDelivery.from,
    '2026-12-12',
  );
  assert.equal(deliveryDisplay(null, null).estimatedDelivery, null);
});

test('实际送达地址只取签收节点，可保留部分地区及同次签收缓存', async () => {
  const { deliveryDisplay, deliverySnapshot } = await import('../src/lib/tracking-delivery.js');
  const iso = '2026-12-01T11:00:00-05:00';
  const event = {
    stage: 'Delivered',
    time_iso: iso,
    address: {
      street: '10 Test Way',
      city: 'Sample City',
      state: 'NJ',
      postal_code: '00123',
      country: 'US',
      name: 'private',
      coordinates: { latitude: 42 },
    },
  };
  const info = {
    latest_status: { status: 'Delivered' },
    latest_event: { stage: 'Delivered', time_iso: iso, location: 'NJ' },
    tracking: { providers: [{ events: [event] }] },
  };
  const snap = deliverySnapshot(info, null);
  assert.equal(
    deliveryDisplay(snap, null).actualDeliveryAddress,
    '10 Test Way, Sample City, NJ, 00123, US',
  );
  const partial = {
    latest_status: { status: 'Delivered' },
    latest_event: {
      sub_status: 'Delivered_Other',
      location: 'Sample City, NJ',
      address: { state: 'NJ', country: 'US' },
    },
  };
  assert.equal(deliverySnapshot(partial, null).delivery.actualAddress, 'Sample City, NJ, US');
  const missing = {
    milestone: [{ key_stage: 'Delivered', time_iso: iso }],
    latest_event: { stage: 'OutForDelivery', location: 'depot' },
    shipping_info: { recipient_address: { street: 'planned' } },
  };
  assert.equal(deliverySnapshot(missing, null).delivery.actualAddress, null);
  assert.equal(
    deliverySnapshot(missing, null, snap).delivery.actualAddress,
    snap.delivery.actualAddress,
  );
  missing.milestone[0].time_iso = '2026-12-02T11:00:00-05:00';
  assert.equal(deliverySnapshot(missing, null, snap).delivery.actualAddress, null);
  assert.equal(
    deliveryDisplay({ delivery: { actual: iso, delivered: true } }, null).actualDeliveryAddress,
    null,
  );
});
