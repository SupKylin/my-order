import { test as baseTest, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createHash, randomBytes } from 'node:crypto';
import mysql from 'mysql2/promise';
import { config } from '../src/config.js';
import { db, User, Store, Order, OrderItem, Purchase, Session } from '../src/models.js';
import { createApp } from '../src/app.js';
import { listOrders } from '../src/services/orders.js';

// 只允许一次性隔离测试库，绝不清空用户数据库。
const isolated = /^my_order_api_integration_test_\d+$/.test(config.db.database);
const test = (name, fn) => baseTest(name, { skip: !isolated }, fn);
const key = randomBytes(32).toString('hex');
const digest = createHash('sha256').update(key).digest('hex');
let connection,
  created = false,
  server,
  base;
const fixtures = [];

async function request(query = '', options = {}) {
  const suffix = query || '?startDate=2026-11-01&endDate=2026-11-30';
  const response = await fetch(`${base}/api/integration/orders${suffix}`, {
    ...options,
    headers: { 'X-API-Key': key, ...options.headers },
  });
  return {
    status: response.status,
    headers: response.headers,
    data: response.status === 405 && options.method === 'HEAD' ? null : await response.json(),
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
  config.orderIntegrationKeyHash = digest;
  for (let i = 0; i < 3; i++) {
    const owner = await User.create({
      username: `owner${i}`,
      displayName: `运营${i}`,
      role: 'operations',
      passwordHash: 'not-a-real-password',
    });
    const store = await Store.create({
      systemStoreName: `店铺${i}`,
      walmartStoreName: `W${i}`,
      ownerId: owner.id,
      clientId: 'do-not-return-id',
      clientSecret: 'do-not-return-secret',
    });
    const [order] = await Order.findOrCreate({
      where: { orderNumber: i < 2 ? '000100' : '000200' },
    });
    const item = await OrderItem.create({
      orderId: order.id,
      shopName: store.systemStoreName,
      purchaseChannelKey: `fixture-${i}`,
      walmartSku: `SKU${i}`,
      orderDate: `2026-11-0${i + 1}`,
      orderAmount: '100.00',
      currency: 'USD',
      productName: `商品${i}`,
      recipientName: '收件示例',
      platformOrderStatus: '已确认',
      fulfillmentParty: i === 2 ? 'WFS' : 'SellerFulfilled',
      isManuallyClosed: i === 1,
    });
    await Purchase.create({
      itemId: item.id,
      purchaseStatus: '采购中',
      purchaseChannel: [`渠道${i}`],
      purchaseAmount: '50.00',
      purchaseDiscount: '0.8000',
      purchaseCost: '40.00',
      settlement: '已结算',
      commissionRate: i === 2 ? null : '15.00',
      followupNote: '测试跟单备注',
      trackingScreenshot: '["/uploads/images/a.png","/uploads/images/b.png"]',
    });
    fixtures.push(item);
  }
  server = createApp().listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }
  await db.close();
  if (created) await connection.query(`DROP DATABASE ${mysql.escapeId(config.db.database)}`);
  await connection?.end();
});

test('独立密钥返回全部店铺完整明细，不暴露账号密码或店铺凭据，不创建会话', async () => {
  const { status, data, headers } = await request();
  assert.equal(status, 200);
  assert.equal(data.total, 3);
  assert.equal('page' in data, false);
  assert.equal('pageSize' in data, false);
  assert.equal(headers.get('cache-control'), 'no-store');
  assert.equal(headers.get('set-cookie'), null);
  assert.deepEqual(
    data.rows.map((r) => r.id),
    fixtures.map((r) => r.id).reverse(),
  );
  assert.equal(data.rows[1].orderAmount, '100.00');
  assert.equal(data.rows[1].purchaseCost, '40.00');
  assert.equal(data.rows[1].orderProfit, '45.00');
  assert.equal(data.rows[1].recipientName, '收件示例');
  assert.equal(data.rows[1].followupNote, '测试跟单备注');
  assert.equal(data.rows[1].isManuallyClosed, true);
  assert.equal(data.rows[0].fulfillmentParty, 'WFS');
  assert.equal(data.rows[0].orderProfit, null);
  assert.match(data.rows[0].profitMessage, /佣金率/);
  assert.deepEqual(data.rows[1].purchaseChannel, ['渠道1']);
  assert.equal(
    data.rows[1].trackingScreenshot,
    '["/uploads/images/a.png","/uploads/images/b.png"]',
  );
  assert.ok(!JSON.stringify(data).includes('do-not-return'));
  assert.ok(!JSON.stringify(data).includes('passwordHash'));
  assert.ok(!('shippingDates' in data));
  assert.ok(!('purchaseAssignmentSummary' in data));
  assert.equal(await Session.count(), 0);
});

test('结果和原页面一致，原页面辅助统计不受影响', async () => {
  const existing = await listOrders({ pageSize: 100 }, { role: 'admin' });
  const result = await request();
  assert.deepEqual(result.data.rows, JSON.parse(JSON.stringify(existing.rows)));
  assert.ok('shippingDates' in existing);
  assert.ok('purchaseAssignmentSummary' in existing);
});

test('必填日期范围一次返回全部明细，无分页参数', async () => {
  const all = await request('?startDate=2026-11-01&endDate=2026-11-30');
  assert.equal(all.data.total, 3);
  assert.equal(all.data.rows.length, 3);
  assert.equal(new Set(all.data.rows.map((r) => r.id)).size, 3);
  assert.equal((await request('?page=1&startDate=2026-11-01&endDate=2026-11-30')).status, 400);
  assert.equal(
    (await request('?pageSize=100&startDate=2026-11-01&endDate=2026-11-30')).status,
    400,
  );
});

test('订单号精确批量去重、店铺与日期取交集且包含两端', async () => {
  const params = new URLSearchParams({
    orderNumbers: '000100\n000100',
    shopNames: JSON.stringify(['店铺0', '店铺1']),
    startDate: '2026-11-02',
    endDate: '2026-11-02',
  });
  const result = await request(`?${params}`);
  assert.equal(result.status, 200);
  assert.equal(result.data.total, 1);
  assert.equal(result.data.rows[0].id, fixtures[1].id);
  const exact = await request('?orderNumbers=100&startDate=2026-11-01&endDate=2026-11-30');
  assert.equal(exact.data.total, 0);
  const single = await request(
    `?${new URLSearchParams({ shopName: '店铺2', startDate: '2026-11-01', endDate: '2026-11-30' })}`,
  );
  assert.equal(single.data.rows[0].id, fixtures[2].id);
});

test('空缺错误密钥被拒绝，Cookie和URL参数不能替代密钥', async () => {
  for (const value of ['', 'wrong-key', 'x'.repeat(64), 'x'.repeat(257)]) {
    assert.equal((await request('', { headers: { 'X-API-Key': value } })).status, 401);
  }
  const without = await fetch(`${base}/api/integration/orders?apiKey=${key}`, {
    headers: { Cookie: 'order.sid=not-a-session' },
  });
  assert.equal(without.status, 401);
});

test('密钥未配置或摘要格式无效时拒绝开放，轮换后旧密钥失效', async () => {
  try {
    for (const value of ['', 'invalid']) {
      config.orderIntegrationKeyHash = value;
      assert.equal((await request()).status, 503);
    }
    const replacement = randomBytes(32).toString('hex');
    config.orderIntegrationKeyHash = createHash('sha256').update(replacement).digest('hex');
    assert.equal((await request()).status, 401);
    assert.equal((await request('', { headers: { 'X-API-Key': replacement } })).status, 200);
  } finally {
    config.orderIntegrationKeyHash = digest;
  }
});

test('只读边界拒绝写入和未开放路径，密钥不能登录原业务接口', async () => {
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'HEAD']) {
    const result = await request('', { method });
    assert.equal(result.status, 405);
    assert.equal(result.headers.get('allow'), 'GET');
  }
  const unknown = await fetch(`${base}/api/integration/orders/1`, {
    headers: { 'X-API-Key': key },
  });
  assert.equal(unknown.status, 404);
  for (const route of ['/api/orders', '/api/users', '/api/auth/me']) {
    const response = await fetch(base + route, { headers: { 'X-API-Key': key } });
    assert.equal(response.status, 401);
  }
  assert.equal(await OrderItem.count(), 3);
});

test('严格拒绝非法日期、分页、重复参数、超量订单号和不支持的增量参数', async () => {
  const queries = [
    '',
    'startDate=2026-11-01',
    'endDate=2026-11-30',
    'page=1&startDate=2026-11-01&endDate=2026-11-30',
    'pageSize=100&startDate=2026-11-01&endDate=2026-11-30',
    'startDate=2026-02-30&endDate=2026-03-01',
    'startDate=2026-02-30',
    'startDate=2026-2-01&endDate=2026-11-30',
    'startDate=2026-11-03&endDate=2026-11-01',
    'updatedSince=2026-11-01',
    'shopNames=bad&startDate=2026-11-01&endDate=2026-11-30',
    'shopNames={}&startDate=2026-11-01&endDate=2026-11-30',
    'shopName=&startDate=2026-11-01&endDate=2026-11-30',
    `orderNumbers=${encodeURIComponent(Array.from({ length: 201 }, (_, i) => i).join(' '))}&startDate=2026-11-01&endDate=2026-11-30`,
  ];
  for (const query of queries) {
    assert.equal((await request(`?${query}`)).status, 400, query);
  }
});

test('超过100条一次完整返回，空日期和范围外明细不计入', async () => {
  const items = await OrderItem.bulkCreate(
    Array.from({ length: 103 }, (_, i) => ({
      orderId: fixtures[0].orderId,
      purchaseChannelKey: `bulk-${i}`,
      shopName: '店铺0',
      walmartSku: `bulk-${i}`,
      orderDate: i === 102 ? null : i === 101 ? '2026-10-31' : '2026-11-15',
    })),
  );
  await Purchase.bulkCreate(items.map((item) => ({ itemId: item.id })));
  try {
    const result = await request();
    assert.equal(result.status, 200);
    assert.equal(result.data.total, 104);
    assert.equal(result.data.rows.length, 104);
    assert.equal(new Set(result.data.rows.map((row) => row.id)).size, 104);
    const empty = await request('?startDate=2026-12-01&endDate=2026-12-01');
    assert.equal(empty.status, 200);
    assert.equal(empty.data.total, 0);
    assert.deepEqual(empty.data.rows, []);
    const original = await listOrders({ page: 1, pageSize: 2 }, { role: 'admin' });
    assert.equal(original.rows.length, 2);
    assert.equal(original.pageSize, 2);
  } finally {
    await Purchase.destroy({ where: { itemId: items.map((item) => item.id) } });
    await OrderItem.destroy({ where: { id: items.map((item) => item.id) } });
  }
});

test('频繁请求返回429且带重试提示', async () => {
  let result;
  for (let i = 0; i < 125; i++) {
    result = await request('', { headers: { 'X-API-Key': 'wrong' } });
    if (result.status === 429) break;
  }
  assert.equal(result.status, 429);
  assert.ok(Number(result.headers.get('retry-after')) > 0);
});
