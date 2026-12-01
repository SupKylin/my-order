import test from 'node:test';
import assert from 'node:assert/strict';
import { customTrackingReview, scanEvidence } from '../src/lib/custom-tracking.js';
const row = {
  trackingNumber: 'T12345',
  platformShipDate: '2027-01-02',
  city: 'Chino',
  state: 'California',
  address1: '10 W Test Road',
  postalCode: '09170-2123',
};
const boundary = Date.parse('2026-12-30T00:00:00-08:00');
const review = (scan, order = row, now = boundary) => customTrackingReview(order, { scan }, now);
test('零条或一条在平台发货日前三天零点生效，跨年、无日期、未注册和查询失败', () => {
  for (const count of [0, 1]) {
    const scan = { state: 'checked', count };
    assert.equal(review(scan, row, boundary - 1).reasons.length, 0);
    assert.equal(review(scan, row, boundary).reasons.length, 1);
    assert.equal(review(scan, { ...row, platformShipDate: null }).reasons.length, 0);
  }
  assert.equal(review({ state: 'unregistered' }).pendingRegistration, true);
  assert.deepEqual(review({ state: 'unregistered' }).reasons, []);
  assert.deepEqual(review(null).reasons, []);
  assert.deepEqual(review({ state: 'checked', count: 2 }).reasons, []);
});
test('TBA、USPS 合作伙伴、配送异常、发货仓和名单外物流命中可并列', () => {
  const entry = {
    carrier: 3011,
    final_carrier: 21051,
    track_info: {
      latest_event: {
        description: 'Origin Scan',
        address: { city: ' chino ', state: 'California' },
      },
      latest_status: { sub_status: 'Exception_Returned' },
    },
  };
  const reasons = review(
    scanEvidence(entry),
    { ...row, trackingNumber: 'tba123456' },
    boundary - 1,
  ).reasons;
  assert.equal(reasons.length, 5);
  for (const fragment of ['TBA', 'USPS', '异常', '仓库', '承运商'])
    assert.ok(reasons.some((r) => r.includes(fragment)));
  for (const code of [21051, 100003, 100002, 100001, 100052, 100049, 190008])
    assert.equal(scanEvidence({ carrier: code }).unsupported, false);
  assert.ok(
    scanEvidence({
      carrier: 21051,
      track_info: {
        latest_event: { description: 'Arrived Shipping Partner Facility, USPS Awaiting Item' },
      },
    }).partner,
  );
  assert.equal(
    scanEvidence({
      carrier: 21051,
      track_info: { latest_event: { description: 'USPS in possession of item' } },
    }).partner,
    false,
  );
});
test('签收才比较共有地址字段，州简称、街道和邮编归一化，轨迹摘要去重', () => {
  const e = {
    stage: 'Delivered',
    time_iso: '2026-12-30T14:32:00Z',
    location: 'Chino, CA',
    description: 'Delivered',
    address: { city: 'CHINO', state: 'CA', street: '10 West Test Rd.', postal_code: '09170' },
  };
  const info = { latest_event: e, tracking: { providers: [{ events: [e, e] }] } };
  const scan = () => scanEvidence({ carrier: 100003, track_info: info });
  assert.equal(scan().count, 1);
  assert.deepEqual(review(scan(), row, boundary - 1).reasons, [
    '最早两条物流轨迹中有城市及州匹配 WFS/FBA 仓库',
  ]);
  e.address.street = '11 West Test Rd';
  assert.ok(review(scan()).reasons.includes('实际送达地址与订单地址不一致'));
  e.stage = 'OutForDelivery';
  assert.equal(scan().destination, null);
  e.stage = 'PickedUp';
  assert.ok(scan().firstTwoWarehouseMatch);
  e.address.state = 'NY';
  assert.equal(scan().firstTwoWarehouseMatch, false);
  delete e.address;
  e.stage = 'Delivered';
  e.location = 'Tracy, CA 95304';
  assert.ok(review(scan()).reasons.includes('实际送达地址与订单地址不一致'));
});

test('物流状态以异常、签收优先，其余按轨迹数量和运输状态判断', async () => {
  const { trackingStatus } = await import('../src/lib/custom-tracking.js');
  for (const [scan, expected] of [
    [{ state: 'checked', count: 0 }, '待发货'],
    [{ state: 'checked', count: 1, providerStatus: 'InTransit' }, '待发货'],
    [{ state: 'checked', count: 2, providerStatus: 'OutForDelivery' }, '在途中'],
    [{ state: 'checked', count: 1, delivered: true }, '已送达'],
    [{ state: 'checked', count: 0, exception: true }, '物流异常'],
    [{ apiError: true, count: 0 }, '物流异常'],
    [{ state: 'unregistered' }, '待注册'],
  ])
    assert.equal(trackingStatus({ scan }), expected);
});
test('按物流实际交运的当地日期比对出单日，同日、倒序命中，缺资料时不触发', () => {
  const check = (track_info, date, rest = {}) =>
    review(scanEvidence({ track_info, ...rest }), { ...row, orderDate: date }, boundary - 1)
      .reasons;
  const pickup = { milestone: [{ key_stage: 'PickedUp', time_iso: '2026-12-01T23:59:00-05:00' }] };
  for (const date of ['2026-12-01', '2026-12-02'])
    assert.deepEqual(check(pickup, date), ['出单日期未早于物流发货日期']);
  assert.deepEqual(check(pickup, '2026-11-30'), []);
  assert.deepEqual(check(pickup, null), []);
  assert.deepEqual(
    check({ latest_event: { stage: 'InfoReceived', time_iso: '2026-11-30' } }, '2026-12-01', {
      ship_date: '2026/11/30',
    }),
    [],
  );
  assert.deepEqual(
    check({ latest_event: { description: 'Origin Scan', time_iso: '2026-11-30' } }, '2026-12-01'),
    ['出单日期未早于物流发货日期'],
  );
});

test('仓库匹配仅取去重后的最早两条，预报占位，寄件地址与后续节点均不补位', () => {
  const first = { time_iso: '2026-11-24T12:54:00-08:00', description: 'On its way to OnTrac' };
  const second = {
    time_iso: '2026-11-25T18:26:00-08:00',
    description: 'Origin Scan',
    location: 'LOS ANGELES, CA, US',
  };
  const third = {
    time_iso: '2026-11-28T15:45:00-05:00',
    description: 'Arrived at Facility',
    address: { city: 'Redlands', state: 'CA' },
  };
  const info = {
    shipping_info: { shipper_address: third.address },
    latest_event: third,
    tracking: { providers: [{ events: [third, first] }, { events: [second, first] }] },
  };
  const evaluate = () => scanEvidence({ track_info: info }).firstTwoWarehouseMatch;
  assert.equal(evaluate(), false);
  second.location = 'Redlands, California';
  assert.equal(evaluate(), true);
  second.location = 'Redlands, NY';
  assert.equal(evaluate(), false);
  first.address = third.address;
  assert.equal(evaluate(), true);
  assert.deepEqual(review({ warehouse: true }, row, boundary - 1).reasons, []);
  assert.deepEqual(
    review({ warehouse: true }, { ...row, trackingNumber: 'TBA12345' }, boundary - 1).reasons,
    ['TBA 单号'],
  );
});
