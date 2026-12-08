import test from 'node:test';
import assert from 'node:assert/strict';
import {
  customTrackingReview,
  scanEvidence,
  trackingStatus,
  trackingSummary,
} from '../src/lib/custom-tracking.js';
const row = {
  platformOrderStatus: '已确认',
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
test('无内部单号从平台发货前三日零点起标记，补号后解除', () => {
  for (const trackingNumber of [null, '', '  ']) {
    const order = { ...row, trackingNumber };
    const reason = '尚未填写内部物流单号';
    assert.deepEqual(review(null, order, boundary - 1), {
      reasons: [],
      upcoming: { reason, at: boundary },
      pendingRegistration: false,
    });
    assert.deepEqual(review(null, order, boundary).reasons, [reason]);
    assert.deepEqual(review(null, order, boundary + 4 * 86400000).reasons, [reason]);
    assert.equal(review(null, { ...order, platformShipDate: null }), null);
  }
  assert.deepEqual(review(null).reasons, []);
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

test('签收地址仅按双方可比字段判异常，区分常见缩写、旧快照和中转地点', () => {
  const order = {
    ...row,
    city: 'Sherwood',
    state: 'AR',
    address1: '100 E Test Ave',
    postalCode: '72120',
  };
  const status = (location, stage = 'Delivered') =>
    trackingStatus(
      {
        scan: scanEvidence({ track_info: { latest_event: { stage, location } } }),
      },
      boundary,
      order,
    );
  assert.equal(status('100 East Test Avenue, SHERWOOD, Arkansas, 72120-1234'), '已送达');
  assert.equal(status('101 E Test Ave, Sherwood, AR 72120'), '物流异常');
  assert.equal(status('Sherwood, AR'), '已送达');
  assert.equal(status('Little Rock, AR'), '物流异常');
  assert.equal(status('Sherwood, AR, 72001'), '物流异常');
  assert.equal(status('Front door'), '已送达');
  assert.equal(status('Little Rock, AR', 'InTransit'), '待发货');
  assert.equal(
    trackingStatus(
      { delivery: { delivered: true, actualAddress: 'Little Rock, AR, US' } },
      boundary,
      order,
    ),
    '物流异常',
  );
});

test('物流状态以异常、签收优先，其余按轨迹数量和运输状态判断', () => {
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

test('连续 72 小时按最后轨迹的绝对时间判断，新轨迹解除停滞，签收和缺时间单号豁免', () => {
  const first = { time_utc: '2026-11-28 05:00:00', description: 'Accepted' };
  const last = { time_raw: { date: '2026-11-29', time: '23:00:00', timezone: '-05:00' } };
  const at = Date.parse('2026-12-03T04:00:00Z');
  const make = (events, latest_event) =>
    scanEvidence({
      track_info: { latest_event, tracking: { providers: [{ events }] } },
    });
  const old = make([last, first], first);
  assert.equal(trackingStatus({ scan: old }, at - 1), '在途中');
  assert.equal(trackingStatus({ scan: { ...old, checkedAt: at } }, at), '物流异常');
  assert.ok(review(old, row, at).reasons.includes('物流轨迹已连续 72 小时未更新'));
  assert.equal(trackingStatus({ scan: make([last]) }, at), '物流异常');
  const fresh = make([first, last], { time_iso: '2026-12-03T09:30:00+08:00' });
  assert.equal(trackingStatus({ scan: fresh }, at), '在途中');
  assert.deepEqual(review(fresh, row, at).reasons, []);
  for (const record of [
    { scan: { ...old, delivered: true } },
    { scan: old, delivery: { delivered: true } },
  ]) {
    assert.equal(trackingStatus(record, at), '已送达');
    assert.deepEqual(customTrackingReview(row, record, at).reasons, []);
  }
  for (const event of [
    { time_iso: '2026-11-20' },
    { time_iso: '2026-11-20T09:00:00' },
    { time_utc: '2026-02-30T10:00:00Z' },
  ]) {
    assert.equal(make([first], event).lastEventAt, null);
  }
  assert.equal(trackingStatus({ scan: make([]) }, at), '待发货');
});

test('仅平台已确认可触发定制原因及到期提醒，待注册仍独立显示', () => {
  for (const platformOrderStatus of [
    '待确认',
    '已发货',
    '已送达',
    '已取消',
    '已确认 / 已发货',
    null,
    '',
  ]) {
    const order = { ...row, platformOrderStatus, trackingNumber: 'TBA123' };
    assert.deepEqual(review({ state: 'unregistered' }, order), {
      reasons: [],
      upcoming: null,
      pendingRegistration: true,
    });
    for (const now of [boundary - 1, boundary]) {
      const reviewResult = review(null, { ...order, trackingNumber: '' }, now);
      assert.deepEqual(reviewResult.reasons, []);
      assert.equal(reviewResult.upcoming, null);
    }
  }
});

test('WFS 履约跳过直接定制标记和到期提醒，仍提供待注册提示', () => {
  for (const fulfillmentParty of ['WFSFulfilled', ' wfs ']) {
    const order = { ...row, fulfillmentParty, trackingNumber: 'TBA123456' };
    assert.deepEqual(review({ state: 'unregistered' }, order), {
      reasons: [],
      upcoming: null,
      pendingRegistration: true,
    });
    for (const now of [boundary - 1, boundary]) {
      const result = review(null, { ...order, trackingNumber: null }, now);
      assert.deepEqual(result.reasons, []);
      assert.equal(result.upcoming, null);
    }
  }
});

test('物流异常提示列出同时命中的原因，承运商未提供细节时显示通用原因', () => {
  const scan = scanEvidence({
    track_info: { latest_status: { status: 'Exception', sub_status: 'Exception_Returned' } },
  });
  Object.assign(scan, { apiError: true, count: 1, lastEventAt: boundary - 72 * 3600000 });
  assert.deepEqual(trackingSummary({ scan }, boundary, row), {
    logisticsStatus: '物流异常',
    logisticsExceptionReasons: [
      '17TRACK 轨迹查询失败',
      '承运商报告包裹退回',
      '物流轨迹已连续 72 小时未更新',
    ],
  });
  assert.deepEqual(trackingSummary({ scan: { exception: true } }).logisticsExceptionReasons, [
    '承运商报告包裹异常',
  ]);
  assert.deepEqual(trackingSummary({ scan: { delivered: true } }).logisticsExceptionReasons, []);
});
