import { test as baseTest, before, after } from 'node:test';
import assert from 'node:assert/strict';
import mysql from 'mysql2/promise';
import { once } from 'node:events';
import { config } from '../src/config.js';
import { db, Order, OrderItem, Purchase, Store, TrackingCarrier, User } from '../src/models.js';
import { hashPassword } from '../src/auth.js';
import { createApp } from '../src/app.js';

const isolated = /^my_order_17track_test_\d+$/.test(config.db.database);
const test = (name, run) => baseTest(name, { skip: !isolated }, run);
let connection;
let created = false;
let server;
let base;
let item;
let originalFetch;

async function request(path, method = 'GET', body, session = {}) {
  const response = await originalFetch(base + path, {
    method,
    headers: {
      Origin: 'http://localhost:5173',
      'X-Requested-With': 'XMLHttpRequest',
      ...(session.cookie ? { Cookie: session.cookie } : {}),
      ...(session.csrf ? { 'X-CSRF-Token': session.csrf } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { status: response.status, data: await response.json(), headers: response.headers };
}

async function login(username) {
  const response = await request('/api/auth/login', 'POST', {
    username,
    password: 'test-password',
  });
  assert.equal(response.status, 200);
  return {
    cookie: response.headers.get('set-cookie').split(';')[0],
    csrf: response.data.csrfToken,
  };
}

before(async () => {
  if (!isolated) return;
  connection = await mysql.createConnection({
    host: config.db.host,
    port: config.db.port,
    user: config.db.username,
    password: config.db.password,
  });
  await connection.query(
    `CREATE DATABASE ${mysql.escapeId(config.db.database)} CHARACTER SET utf8mb4 COLLATE utf8mb4_bin`,
  );
  created = true;
  await db.sync();
  const passwordHash = await hashPassword('test-password');
  await User.bulkCreate([
    { username: 'admin', displayName: 'Admin', passwordHash, role: 'admin' },
    { username: 'operations', displayName: 'Operations', passwordHash, role: 'operations' },
  ]);
  const order = await Order.create({ orderNumber: 'TRACK-ORDER' });
  item = await OrderItem.create({
    orderId: order.id,
    shopName: 'Unassigned Store',
    platformOrderStatus: '已确认',
    purchaseChannelKey: '',
  });
  await Purchase.create({ itemId: item.id, trackingNumber: 'INTERNAL-123' });
  config.seventeenTrack.apiKey = 'test-api-secret';
  originalFetch = globalThis.fetch;
  server = createApp().listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  if (originalFetch) globalThis.fetch = originalFetch;
  await db.close();
  if (created) await connection.query(`DROP DATABASE ${mysql.escapeId(config.db.database)}`);
  await connection?.end();
});

test('现有会话和店铺权限保护注册及查询，单号由服务器读取', async () => {
  const calls = [];
  globalThis.fetch = async (url, options) => {
    if (!String(url).startsWith('https://api.17track.net/')) return originalFetch(url, options);
    calls.push({
      url,
      body: JSON.parse(options.body),
      secret: options.headers['17token'],
    });
    const data = String(url).endsWith('/gettrackinfo')
      ? {
          accepted: [
            {
              number: 'INTERNAL-123',
              carrier: 100003,
              phone_number: 'private-phone',
              track_info: {
                latest_status: { status: 'InTransit' },
                tracking: {
                  providers: [
                    { provider: { name: 'Carrier' }, events: [{ description: 'Departed' }] },
                  ],
                },
              },
            },
            { number: 'OTHER-123', track_info: {} },
          ],
          rejected: [],
        }
      : { accepted: [{ number: 'INTERNAL-123' }], rejected: [] };
    return new Response(JSON.stringify({ code: 0, data }));
  };
  const path = `/api/orders/${item.id}/tracking`;
  assert.equal((await request(path)).status, 401);
  const operations = await login('operations');
  assert.equal((await request(path, 'GET', null, operations)).status, 403);
  assert.equal((await request(path + '/register', 'POST', {}, operations)).status, 403);
  const admin = await login('admin');
  assert.equal(
    (await request(path + '/register', 'POST', {}, { cookie: admin.cookie })).status,
    403,
  );
  const registration = await request(path + '/register', 'POST', { trackNo: 'FORGED' }, admin);
  assert.equal(registration.status, 200);
  assert.equal(registration.data.accepted, true);
  const tracking = await request(path, 'GET', null, admin);
  assert.equal(tracking.status, 200);
  assert.equal(tracking.data.shipments[0].transitStatus, 'InTransit');
  assert.equal(tracking.data.shipments.length, 1);
  assert.equal(JSON.stringify(tracking.data).includes('private-phone'), false);
  assert.deepEqual(
    calls.map((call) => call.body),
    [[{ number: 'INTERNAL-123' }], [{ number: 'INTERNAL-123' }]],
  );
  assert.ok(calls.every((call) => call.secret === 'test-api-secret'));
});

test('物流追踪列表只返回有权访问且填了内部单号的明细', async () => {
  const operationsUser = await User.findOne({ where: { username: 'operations' } });
  await Store.create({
    walmartStoreName: 'Accessible Store',
    systemStoreName: 'Accessible Store',
    ownerId: operationsUser.id,
  });
  const order = await Order.create({ orderNumber: 'VISIBLE-ORDER' });
  const visible = await OrderItem.create({
    orderId: order.id,
    shopName: 'Accessible Store',
    purchaseChannelKey: '',
  });
  await Purchase.create({ itemId: visible.id, trackingNumber: 'VISIBLE-TRACK' });
  const blank = await OrderItem.create({
    orderId: order.id,
    shopName: 'Accessible Store',
    purchaseChannelKey: 'other',
  });
  await Purchase.create({ itemId: blank.id, trackingNumber: '   ' });

  assert.equal((await request('/api/orders/tracking-items')).status, 401);
  const operations = await login('operations');
  const scoped = await request('/api/orders/tracking-items', 'GET', null, operations);
  assert.equal(scoped.status, 200);
  assert.deepEqual(
    scoped.data.rows.map((row) => row.trackingNumber),
    ['VISIBLE-TRACK'],
  );
  const admin = await login('admin');
  const all = await request('/api/orders/tracking-items', 'GET', null, admin);
  assert.equal(all.data.total, 2);
  const searched = await request('/api/orders/tracking-items?q=INTERNAL-123', 'GET', null, admin);
  assert.deepEqual(
    searched.data.rows.map((row) => row.trackingNumber),
    ['INTERNAL-123'],
  );
});

test('Track123 文档接口已撤下，拒绝调用旧供应商', async () => {
  globalThis.fetch = (url, options) => {
    assert.ok(!String(url).includes('track123.com'));
    return originalFetch(url, options);
  };
  const admin = await login('admin');
  assert.equal((await request('/api/track123-docs/endpoints', 'GET', null, admin)).status, 404);
});

test('注册可指定承运商，重复注册不报失败，未注册与等待轨迹分开处理', async () => {
  const admin = await login('admin');
  let supplierCalls = 0;
  let response = {
    accepted: [],
    rejected: [{ number: 'INTERNAL-123', error: { code: -18019901 } }],
  };
  globalThis.fetch = async (url, options) => {
    if (!String(url).startsWith('https://api.17track.net/')) return originalFetch(url, options);
    supplierCalls++;
    if (String(url).endsWith('/register'))
      assert.deepEqual(JSON.parse(options.body), [{ number: 'INTERNAL-123', carrier: 100003 }]);
    return new Response(JSON.stringify({ code: 0, data: response }));
  };
  const path = `/api/orders/${item.id}/tracking`;
  const duplicate = await request(
    path + '/register',
    'POST',
    { carrier: 100003, number: 'FORGED' },
    admin,
  );
  assert.equal(duplicate.data.accepted, true);
  assert.equal(duplicate.data.alreadyRegistered, true);
  for (const carrier of [-1, 0, 1.5, '100003', {}, null]) {
    assert.equal((await request(path + '/register', 'POST', { carrier }, admin)).status, 400);
  }
  assert.equal(supplierCalls, 1);
  for (const [code, canRegister] of [
    [-18019902, true],
    [-18019909, false],
    [-18019908, false],
  ]) {
    response = { accepted: [], rejected: [{ number: 'INTERNAL-123', error: { code } }] };
    const result = await request(path, 'GET', null, admin);
    assert.equal(result.status, 200);
    assert.equal(result.data.canRegister, canRegister);
  }
  await Purchase.update({ trackingNumber: 'NEW-TRACK' }, { where: { itemId: item.id } });
  globalThis.fetch = async (url, options) => {
    if (!String(url).startsWith('https://api.17track.net/')) return originalFetch(url, options);
    assert.deepEqual(JSON.parse(options.body), [{ number: 'NEW-TRACK' }]);
    return new Response(
      JSON.stringify({
        code: 0,
        data: { accepted: [{ number: 'NEW-TRACK', track_info: null }], rejected: [] },
      }),
    );
  };
  assert.equal((await request(path, 'GET', null, admin)).data.trackNo, 'NEW-TRACK');
  await Purchase.update({ trackingNumber: 'BAD NUMBER' }, { where: { itemId: item.id } });
  assert.equal((await request(path, 'GET', null, admin)).status, 400);
});

test('承运商随内部单号保存，区分注册推测、多承运商和更换单号', async () => {
  const admin = await login('admin');
  const number = 'CARRIER-TEST';
  await Purchase.update({ trackingNumber: number }, { where: { itemId: item.id } });
  let accepted = { number, carrier: 100003, origin: 3 };
  let count = 0;
  globalThis.fetch = async (url, options) => {
    if (!String(url).startsWith('https://api.17track.net/')) return originalFetch(url, options);
    count++;
    return new Response(JSON.stringify({ code: 0, data: { accepted: [accepted], rejected: [] } }));
  };
  const path = `/api/orders/${item.id}/tracking`;
  const list = (q) => request('/api/orders/tracking-items?q=' + q, 'GET', null, admin);
  assert.equal((await list(number)).data.rows[0].carrierName, null);
  assert.equal(
    (await request(path + '/register', 'POST', {}, admin)).data.carrierName,
    '联邦快递（FedEx）（推测）',
  );
  accepted = { number, carrier: 100003, track_info: null };
  assert.equal(
    (await request(path, 'GET', null, admin)).data.carrierName,
    '联邦快递（FedEx）（推测）',
  );
  accepted.track_info = {
    tracking: {
      providers: [
        { provider: { key: 100002, name: 'UPS' } },
        { provider: { key: 100002, name: 'UPS' } },
        { provider: { key: 99999999, name: 'Test Carrier' } },
      ],
    },
  };
  assert.equal((await request(path, 'GET', null, admin)).data.carrierName, 'UPS / Test Carrier');
  assert.equal((await list(number)).data.rows[0].carrierName, 'UPS / Test Carrier');
  await Purchase.update({ trackingNumber: 'REPLACED-TEST' }, { where: { itemId: item.id } });
  assert.equal((await list('REPLACED-TEST')).data.rows[0].carrierName, null);
  assert.equal(count, 3);
});

test('预计与签收时间贯通详情和列表，历史区间仅使用同一承运商已签收样本', async () => {
  const { migrateTrackingDelivery } = await import('../src/migrations/tracking-delivery.js');
  // 模拟已经部署旧版承运商表的数据库，然后连续两次升级。
  for (const field of ['scan', 'pairedCode', 'delivery', 'deliveryCarrier', 'transitDays']) {
    await db.getQueryInterface().removeColumn('tracking_carriers', field);
  }
  await migrateTrackingDelivery();
  await migrateTrackingDelivery();
  const admin = await login('admin');
  const path = `/api/orders/${item.id}/tracking`;
  const ship = new Date('2026-12-01T04:00:00Z');
  let accepted;
  globalThis.fetch = async (url, options) => {
    if (!String(url).startsWith('https://api.17track.net/')) return originalFetch(url, options);
    return new Response(JSON.stringify({ code: 0, data: { accepted: [accepted], rejected: [] } }));
  };
  for (const [number, carrier, days] of [
    ['TEST-HIST1', 3011, 8],
    ['TEST-HIST2', 3011, 12],
    ['TEST-OTHER', 100003, 40],
  ]) {
    await Purchase.update(
      { trackingNumber: number, purchaseShipDate: ship },
      { where: { itemId: item.id } },
    );
    accepted = {
      number,
      carrier,
      track_info: {
        latest_status: { status: 'Delivered' },
        latest_event: { stage: 'Delivered', location: 'Test City' },
        time_metrics: { days_of_transit_done: days },
        milestone: [{ key_stage: 'Delivered', time_iso: '2026-12-16T13:15:01-05:00' }],
      },
    };
    const result = (await request(path, 'GET', null, admin)).data;
    assert.equal(result.actualDelivery, '2026-12-16T13:15:01-05:00');
    assert.equal(result.actualDeliveryAddress, 'Test City');
    const listed = await request('/api/orders/tracking-items?q=' + number, 'GET', null, admin);
    assert.equal(listed.data.rows[0].actualDeliveryAddress, 'Test City');
    assert.equal(result.estimatedDelivery, null);
  }
  const number = 'TEST-DATES';
  const row = async () =>
    (await request('/api/orders/tracking-items?q=' + number, 'GET', null, admin)).data.rows[0];
  await Purchase.update({ trackingNumber: number }, { where: { itemId: item.id } });
  assert.deepEqual((await row()).estimatedDelivery, {
    source: 'default',
    samples: 0,
    from: '2026-12-11',
    to: '2026-12-16',
  });
  accepted = { number, carrier: 3011, track_info: { latest_status: { status: 'InTransit' } } };
  const estimate = (await request(path, 'GET', null, admin)).data.estimatedDelivery;
  assert.deepEqual(estimate, {
    source: 'history',
    samples: 2,
    from: '2026-12-09',
    to: '2026-12-13',
  });
  assert.deepEqual((await row()).estimatedDelivery, estimate);
  for (const [source, expected] of [
    ['Official', 'carrier'],
    ['17TRACK', '17track'],
  ]) {
    accepted.track_info.time_metrics = {
      estimated_delivery_date: { source, from: null, to: '2026-12-14T15:00:00+02:00' },
    };
    const result = (await request(path, 'GET', null, admin)).data;
    assert.deepEqual(result.estimatedDelivery, {
      from: null,
      to: '2026-12-14T15:00:00+02:00',
      source: expected,
    });
    assert.equal(result.actualDelivery, null);
    assert.deepEqual((await row()).estimatedDelivery, result.estimatedDelivery);
  }
});

test('同一签收单号按每笔订单收件地址判异常，列表、物流详情和筛选一致', async () => {
  const admin = await login('admin');
  const number = 'ADDRESS-SHARED-TEST';
  const orders = [];
  for (const city of ['Sherwood', 'Little Rock']) {
    const header = await Order.create({ orderNumber: 'ADDRESS-' + city });
    const line = await OrderItem.create({
      orderId: header.id,
      purchaseChannelKey: '',
      city,
      state: 'AR',
      platformOrderStatus: '已发货',
    });
    await Purchase.create({ itemId: line.id, trackingNumber: number });
    orders.push(line);
  }
  globalThis.fetch = async (url, options) => {
    if (!String(url).startsWith('https://api.17track.net/')) return originalFetch(url, options);
    return new Response(
      JSON.stringify({
        code: 0,
        data: {
          accepted: [
            {
              number,
              carrier: 100003,
              track_info: {
                latest_status: { status: 'Delivered' },
                latest_event: { stage: 'Delivered', location: 'Sherwood, AR' },
              },
            },
          ],
          rejected: [],
        },
      }),
    );
  };
  for (const line of orders) {
    const expected = line.city === 'Sherwood' ? '已送达' : '物流异常';
    const detail = await request('/api/orders/' + line.id + '/tracking', 'GET', null, admin);
    assert.equal(detail.data.logisticsStatus, expected);
    const reasons = expected === '物流异常' ? ['实际送达地址与订单地址不一致'] : [];
    assert.deepEqual(detail.data.logisticsExceptionReasons, reasons);
    for (const path of ['/api/orders', '/api/orders/tracking-items']) {
      const response = await request(
        path + '?q=' + number + '&logisticsStatus=' + encodeURIComponent(expected),
        'GET',
        null,
        admin,
      );
      assert.equal(response.data.total, 1);
      assert.equal(response.data.rows[0].id, line.id);
      assert.equal(response.data.rows[0].logisticsStatus, expected);
      assert.deepEqual(response.data.rows[0].logisticsExceptionReasons, reasons);
      if (path === '/api/orders')
        assert.deepEqual(response.data.rows[0].customTracking.reasons, []);
    }
  }
});

test('12 位单号保留前导零并默认 FedEx，手动配对后的查询和列表沿用所选承运商', async () => {
  const admin = await login('admin');
  const directory = '/api/orders/tracking-carriers';
  assert.equal((await request(directory)).status, 401);
  const options = (await request(directory, 'GET', null, admin)).data;
  assert.ok(options.length > 3000);
  assert.match(options.find((o) => o.value === 100003).label, /联邦.*FedEx/i);
  const path = `/api/orders/${item.id}/tracking`;
  const calls = [];
  let errorCode = -18019902;
  globalThis.fetch = async (url, options) => {
    if (!String(url).startsWith('https://api.17track.net/')) return originalFetch(url, options);
    const [payload] = JSON.parse(options.body);
    calls.push(payload);
    const data = errorCode
      ? { accepted: [], rejected: [{ number: payload.number, error: { code: errorCode } }] }
      : {
          accepted: [{ ...payload, track_info: { latest_status: { status: 'InTransit' } } }],
          rejected: [],
        };
    return new Response(JSON.stringify({ code: 0, data }));
  };
  const number = '001234567890';
  for (const other of ['00123456789', '0012345678901', 'A01234567890', '0-1234567890']) {
    await Purchase.update({ trackingNumber: other }, { where: { itemId: item.id } });
    const result = (await request(path, 'GET', null, admin)).data;
    assert.equal(result.suggestedCarrier, null);
    assert.deepEqual(calls.at(-1), { number: other });
  }
  await Purchase.update({ trackingNumber: number }, { where: { itemId: item.id } });
  const list = async () =>
    (await request('/api/orders/tracking-items?q=' + number, 'GET', null, admin)).data.rows[0];
  await TrackingCarrier.create({
    trackingNumber: 'FEDEX-HISTORY-FIXTURE',
    deliveryCarrier: 100003,
    transitDays: 8,
  });
  await Purchase.update({ purchaseShipDate: '2026-12-01' }, { where: { itemId: item.id } });
  const initial = await list();
  assert.match(initial.carrierName, /联邦.*默认/);
  assert.equal(initial.estimatedDelivery.source, 'history');
  assert.equal(calls.length, 4);
  assert.equal((await request(path, 'GET', null, admin)).data.suggestedCarrier, 100003);
  assert.deepEqual(calls.at(-1), { number, carrier: 100003 });
  errorCode = -18019903;
  assert.equal((await request(path + '/register', 'POST', {}, admin)).data.needsCarrier, true);
  assert.deepEqual(calls.at(-1), { number, carrier: 100003 });
  const failed = (await request(path, 'GET', null, admin)).data;
  assert.ok(failed.needsCarrier && failed.canRegister);
  errorCode = -18019901;
  const paired = (await request(path + '/register', 'POST', { carrier: 100002 }, admin)).data;
  assert.ok(paired.accepted && paired.alreadyRegistered);
  assert.deepEqual(calls.at(-1), { number, carrier: 100002 });
  errorCode = null;
  assert.equal((await request(path, 'GET', null, admin)).data.carrierName, 'UPS');
  assert.deepEqual(calls.at(-1), { number, carrier: 100002 });
  assert.equal((await list()).carrierName, 'UPS');
});

test('后台扫描只查询，订单列表区分待注册、零轨迹与服务错误，换号后重新判断', async () => {
  const { scanTrackingPage } = await import('../src/services/seventeen-track.js');
  const admin = await login('admin'),
    number = 'SCAN-0123';
  await Purchase.update({ trackingNumber: number }, { where: { itemId: item.id } });
  await item.update({ platformShipDate: '2020-01-01' });
  const read = async () => {
    const r = await request('/api/orders', 'GET', null, admin);
    assert.equal(r.status, 200);
    return r.data.rows.find((row) => row.id === item.id).customTracking;
  };
  let code = -18019902;
  const options = {
    secret: 'test',
    transport: async (url, options) => {
      assert.ok(url.endsWith('/gettrackinfo'));
      const payload = JSON.parse(options.body);
      assert.ok(payload.length <= 40);
      return new Response(
        JSON.stringify({
          code: 0,
          data: {
            accepted: [],
            rejected: payload.map(({ number }) => ({ number, error: { code } })),
          },
        }),
      );
    },
  };
  await scanTrackingPage('', options);
  assert.deepEqual((await read()).reasons, []);
  assert.ok((await read()).pendingRegistration);
  const pendingLists = ['/api/orders', '/api/orders/tracking-items'].map(
    (path) => path + '?q=' + number + '&logisticsStatus=' + encodeURIComponent('待注册'),
  );
  for (const path of pendingLists) {
    const result = await request(path, 'GET', null, admin);
    assert.equal(result.status, 200);
    assert.equal(result.data.total, 1);
    assert.equal(result.data.rows[0].logisticsStatus, '待注册');
  }
  code = -18019909;
  await scanTrackingPage('', options);
  assert.deepEqual((await read()).reasons, ['查不到物流轨迹']);
  for (const path of pendingLists) {
    assert.equal((await request(path, 'GET', null, admin)).data.total, 0);
  }
  code = -18019908;
  await scanTrackingPage('', options);
  assert.deepEqual((await read()).reasons, ['查不到物流轨迹']);
  await Purchase.update({ trackingNumber: 'TBA000123' }, { where: { itemId: item.id } });
  assert.deepEqual((await read()).reasons, ['TBA 单号']);
});

test('需要定制在服务端筛选，列表计数、物流页、日期变更及店铺权限一致', async () => {
  const admin = await login('admin'),
    ops = await login('operations');
  const number = 'FILTER-DATE-123';
  await item.update({ orderDate: '2026-12-01', platformShipDate: null });
  await Purchase.update({ trackingNumber: number }, { where: { itemId: item.id } });
  await TrackingCarrier.create({
    trackingNumber: number,
    scan: { state: 'checked', count: 2, providerStatus: 'InTransit', shipDay: '2026-12-01' },
  });
  for (const path of ['/api/orders', '/api/orders/tracking-items']) {
    const search = async (flag, session = admin) =>
      request(path + '?q=' + number + '&needsCustom=' + flag + '&pageSize=1', 'GET', null, session);
    const yes = await search('true');
    assert.equal(yes.status, 200);
    assert.equal(yes.data.total, 1);
    assert.equal(yes.data.rows[0].logisticsStatus, '在途中');
    assert.equal((await search('false')).data.total, 0);
    assert.equal((await search('true', ops)).data.total, 0);
    assert.equal((await search('invalid')).status, 400);
    const byStatus = (status, extra = '', session = admin) =>
      request(
        path + '?q=' + number + '&pageSize=1&logisticsStatus=' + encodeURIComponent(status) + extra,
        'GET',
        null,
        session,
      );
    assert.equal((await byStatus('在途中')).data.total, 1);
    assert.equal((await byStatus('已送达')).data.total, 0);
    assert.equal((await byStatus('待发货')).data.total, 0);
    assert.equal((await byStatus('在途中', '&needsCustom=false')).data.total, 0);
    assert.equal((await byStatus('在途中', '', ops)).data.total, 0);
    assert.equal((await byStatus('invalid')).status, 400);
    const record = await TrackingCarrier.findOne({ where: { trackingNumber: number } });
    const prior = record.scan;
    await record.update({ scan: { ...prior, lastEventAt: Date.now() - 72 * 3600000 } });
    const stalled = await byStatus('物流异常', '&needsCustom=true');
    assert.equal(stalled.data.total, 1);
    assert.equal(stalled.data.rows[0].logisticsStatus, '物流异常');
    assert.equal((await byStatus('在途中')).data.total, 0);
    await record.update({ scan: prior });
  }
  await item.update({ orderDate: '2026-11-30' });
  assert.equal(
    (await request('/api/orders?q=' + number + '&needsCustom=false', 'GET', null, admin)).data
      .total,
    1,
  );
});

test('订单列表和定制筛选均保留整页无内部单号的到期订单', async () => {
  const admin = await login('admin');
  await item.update({ platformShipDate: '2020-12-03' });
  const [purchase] = await Purchase.findAll({ where: { itemId: item.id } });
  await purchase.update({ trackingNumber: null });
  const url = '/api/orders?q=TRACK-ORDER';
  for (const flag of ['', '&needsCustom=true']) {
    const result = await request(url + flag, 'GET', null, admin);
    assert.equal(result.status, 200);
    assert.equal(result.data.total, 1);
    assert.equal(result.data.rows[0].logisticsStatus, null);
    assert.deepEqual(result.data.rows[0].customTracking.reasons, ['尚未填写内部物流单号']);
  }
  assert.equal((await request(url + '&needsCustom=false', 'GET', null, admin)).data.total, 0);
  await purchase.update({ trackingNumber: 'FILLED-001' });
  assert.equal((await request(url + '&needsCustom=true', 'GET', null, admin)).data.total, 0);
});

test('WFS 异常单在订单、物流和导出的需要定制筛选中均被排除', async () => {
  const { exportOrders } = await import('../src/services/order-export.js');
  const admin = await login('admin');
  const number = 'TBA543210';
  await Purchase.update({ trackingNumber: number }, { where: { itemId: item.id } });
  await TrackingCarrier.create({
    trackingNumber: number,
    scan: { state: 'checked', exception: true },
  });
  const previous = item.fulfillmentParty;
  await item.update({ fulfillmentParty: 'WFSFulfilled' });
  try {
    for (const path of ['/api/orders', '/api/orders/tracking-items']) {
      const url = path + '?q=' + number + '&needsCustom=';
      const included = await request(url + 'false', 'GET', null, admin);
      assert.equal(included.data.total, 1);
      assert.equal(included.data.rows[0].logisticsStatus, '物流异常');
      if (path === '/api/orders')
        assert.deepEqual(included.data.rows[0].customTracking.reasons, []);
      assert.equal((await request(url + 'true', 'GET', null, admin)).data.total, 0);
    }
    for (const purchaseTemplate of [false, true]) {
      await assert.rejects(
        exportOrders({ filters: { q: number, needsCustom: true } }, {}, purchaseTemplate),
        /没有可导出的订单/,
      );
    }
  } finally {
    await item.update({ fulfillmentParty: previous ?? null });
  }
});

test('平台订单从已确认变为已发货后，列表、物流和导出同步移除定制标记', async () => {
  const { exportOrders } = await import('../src/services/order-export.js');
  const admin = await login('admin');
  const number = 'TBA5550001';
  await Purchase.update({ trackingNumber: number }, { where: { itemId: item.id } });
  const previous = item.platformOrderStatus;
  try {
    for (const platformOrderStatus of ['待确认', '已确认', '已发货']) {
      await item.update({ platformOrderStatus });
      const marked = platformOrderStatus === '已确认';
      for (const path of ['/api/orders', '/api/orders/tracking-items']) {
        const url = path + '?q=' + number + '&needsCustom=';
        const matching = await request(url + marked, 'GET', null, admin);
        assert.equal(matching.data.total, 1);
        if (path === '/api/orders') {
          assert.deepEqual(
            matching.data.rows[0].customTracking.reasons,
            marked ? ['TBA 单号'] : [],
          );
        }
        assert.equal((await request(url + !marked, 'GET', null, admin)).data.total, 0);
      }
    }
    for (const template of [false, true]) {
      await assert.rejects(
        exportOrders({ filters: { q: number, needsCustom: true } }, {}, template),
        /没有可导出的订单/,
      );
    }
  } finally {
    await item.update({ platformOrderStatus: previous });
  }
});

test('正式自动注册按当前内部单号录入时间补录、并发去重，换号重扫，测试站只读', async () => {
  const { processTrackingRegistrations } = await import('../src/services/seventeen-track.js');
  const { migrateTrackingRegistration } =
    await import('../src/migrations/tracking-registration.js');
  const { AuditLog } = await import('../src/models.js');
  const prevMode = process.env.NODE_ENV,
    prevEnvironment = config.environment.name;
  const old = '2026-11-29 23:59:59',
    monday = '2026-11-30 00:00:00';
  const queriedAt = new Map();
  const seen = [],
    registered = [];
  const options = {
    transport: async (url, { body }) => {
      const [{ number, carrier }] = JSON.parse(body);
      const register = url.endsWith('/register');
      if (register) {
        assert.ok(Date.now() - queriedAt.get(number) >= 950, '自动查询与注册应分秒发送');
        registered.push(number);
      } else {
        queriedAt.set(number, Date.now());
        seen.push(number);
      }
      if (number === '009987654321') assert.equal(carrier, 100003);
      const exists = number === 'EXISTS-01';
      const code = register ? (number === 'NEEDS-CARRIER' ? -18019903 : 0) : exists ? 0 : -18019902;
      return new Response(
        JSON.stringify({
          code: 0,
          data: {
            accepted: code ? [] : [{ number: number.toUpperCase(), carrier: 100003 }],
            rejected: code ? [{ number: number.toUpperCase(), error: { code } }] : [],
          },
        }),
      );
    },
  };
  try {
    process.env.NODE_ENV = 'production';
    globalThis.fetch = options.transport;
    // 此前测试用的采购单不属于本批。
    await db.query('UPDATE purchases SET trackingNumberEnteredAt=NULL, createdAt=?', {
      replacements: [old],
    });
    const order = await Order.create({ orderNumber: 'AUTO-REGRESSION' });
    async function purchase(number, created, auditAfter) {
      const row = await OrderItem.create({
        orderId: order.id,
        purchaseChannelKey: '',
        orderDate: '2026-11-01',
      });
      const p = await Purchase.create({ itemId: row.id, trackingNumber: number });
      await db.query('UPDATE purchases SET trackingNumberEnteredAt=NULL, createdAt=? WHERE id=?', {
        replacements: [created, p.id],
      });
      if (auditAfter)
        await AuditLog.create({
          action: 'update_record',
          entityId: String(p.id),
          createdAt: new Date('2026-11-30T00:00:00+08:00'),
          details: {
            resource: 'purchases',
            changes: { trackingNumber: { before: null, after: auditAfter } },
          },
        });
      return p;
    }
    const historic = await purchase('HISTORIC', old);
    const audited = await purchase('009987654321', old, '009987654321');
    await purchase('009987654321', monday);
    await purchase('EXISTS-01', monday);
    await purchase('NEEDS-CARRIER', monday);
    await purchase('STALE-01', old, 'REPLACED-NO');
    await migrateTrackingRegistration();
    await migrateTrackingRegistration();
    await audited.reload();
    assert.equal(audited.trackingNumberEnteredAt?.toISOString(), '2026-11-29T16:00:00.000Z');
    config.environment.name = 'staging';
    await processTrackingRegistrations();
    assert.deepEqual(seen, []);
    config.environment.name = 'production';
    await Promise.all([processTrackingRegistrations(), processTrackingRegistrations()]);
    assert.deepEqual([...registered].sort(), ['009987654321', 'NEEDS-CARRIER']);
    assert.ok(seen.includes('EXISTS-01'));
    assert.ok(!seen.includes('STALE-01') && !seen.includes('HISTORIC'));
    await historic.reload();
    await historic.update({ trackingNumber: 'future-01' });
    assert.ok(historic.trackingNumberEnteredAt);
    const entered = historic.trackingNumberEnteredAt.getTime();
    await historic.update({ followupNote: 'test' });
    assert.equal(historic.trackingNumberEnteredAt.getTime(), entered);
    await processTrackingRegistrations();
    assert.deepEqual(registered.sort(), ['009987654321', 'NEEDS-CARRIER', 'future-01']);
    // 已到期重试的单号排在仍等待首查的旧任务之后，即便字母顺序更早。
    await purchase('AAA-RETRY', monday);
    await purchase('ZZZ-FIRST', monday);
    await migrateTrackingRegistration();
    await TrackingCarrier.create({
      trackingNumber: 'AAA-RETRY',
      autoRegistration: { status: 'retry', retryAt: Date.now() - 1 },
    });
    const attempts = [];
    const delay = await processTrackingRegistrations({
      transport: async (_url, { body }) => {
        attempts.push(JSON.parse(body)[0].number);
        return new Response('', { status: 429 });
      },
    });
    assert.deepEqual(attempts, ['ZZZ-FIRST']);
    assert.equal(delay, 300000);
  } finally {
    globalThis.fetch = originalFetch;
    config.environment.name = prevEnvironment;
    if (prevMode === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevMode;
  }
});
