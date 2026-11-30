import { test as baseTest, before, after } from 'node:test';
import assert from 'node:assert/strict';
import mysql from 'mysql2/promise';
import { once } from 'node:events';
import { config } from '../src/config.js';
import { db, Order, OrderItem, Purchase, Store, User } from '../src/models.js';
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
