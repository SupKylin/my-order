import { test as baseTest, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomBytes, createHash } from 'node:crypto';
import mysql from 'mysql2/promise';
import { config } from '../src/config.js';
import {
  db,
  Store,
  Order,
  OrderItem,
  Purchase,
  DictionaryOption,
  AuditLog,
  Session,
} from '../src/models.js';
import { createApp } from '../src/app.js';
import { getItem, editItem } from '../src/services/orders.js';
import { listAudit, drainAudit } from '../src/services/audit.js';
import { integrationPurchaseFields } from '../src/services/order-integration.js';

const isolated = /^my_order_api_write_test_\d+$/.test(config.db.database);
const test = (name, fn) => baseTest(name, { skip: !isolated }, fn);
const key = randomBytes(32).toString('hex');
let connection,
  created = false,
  server,
  base,
  sequence = 0;
async function request(
  items,
  { headers = {}, method = 'PATCH', path = '/api/integration/orders/purchases', body } = {},
) {
  const response = await fetch(base + path, {
    method,
    headers: { 'X-API-Key': key, 'Content-Type': 'application/json', ...headers },
    ...(method === 'GET' || method === 'HEAD'
      ? {}
      : { body: body === undefined ? JSON.stringify({ items }) : body }),
  });
  return {
    status: response.status,
    headers: response.headers,
    data: method === 'HEAD' ? null : await response.json(),
  };
}
async function fixture(purchase = {}, item = {}) {
  const n = ++sequence;
  const order = await Order.create({ orderNumber: `WRITE-${n}` });
  const row = await OrderItem.create({
    orderId: order.id,
    purchaseChannelKey: `f-${n}`,
    walmartSku: `SKU-${n}`,
    productName: `产品${n}`,
    shopName: '店铺A',
    orderDate: '2026-11-01',
    fulfillmentParty: 'SellerFulfilled',
    orderAmount: '100.00',
    tax: '5.00',
    currency: 'USD',
    ...item,
  });
  await Purchase.create({
    itemId: row.id,
    purchaseStatus: '采购中',
    purchaseNote: '原采购备注',
    followupNote: '原跟单备注',
    purchaseQuantity: 2,
    purchaseAmount: '50',
    settlement: '未结算',
    allocatable: '是',
    ...purchase,
  });
  return row;
}
const entry = (row, fields, version = row.version) => ({ id: row.id, version, fields });
const read = (row) => getItem(row.id, { role: 'admin' });
async function success(row, fields, version = row.version) {
  const result = await request([entry(row, fields, version)]);
  assert.equal(result.status, 200, JSON.stringify(result.data));
  assert.equal(result.data.succeeded, 1, JSON.stringify(result.data));
  return result.data;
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
  config.orderIntegrationKeyHash = createHash('sha256').update(key).digest('hex');
  for (const name of ['店铺A', '店铺B'])
    await Store.create({ systemStoreName: name, walmartStoreName: name, commissionRate: '15' });
  for (const name of ['渠道A', '渠道B'])
    await DictionaryOption.create({
      kind: 'purchaseChannel',
      value: name,
      active: true,
      fbaPurchaseDiscount: '0.7',
      fbmPurchaseDiscount: '0.8',
    });
  for (const value of ['采购中', '采购失败', '采购成功已出跟踪号'])
    await DictionaryOption.create({ kind: 'purchaseStatus', value, active: true });
  await DictionaryOption.create({ kind: 'purchasePlatform', value: 'Amazon', active: true });
  server = createApp().listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  await drainAudit();
  await db.close();
  if (created) await connection.query(`DROP DATABASE ${mysql.escapeId(config.db.database)}`);
  await connection?.end();
});

test('同一密钥查询和批量采购更新，跨店铺、无登录会话', async () => {
  const a = await fixture(),
    b = await fixture({}, { shopName: '店铺B' });
  const result = await request([
    entry(a, { purchaseNote: 'API采购备注', purchaseQuantity: 3 }),
    entry(b, { followupNote: '跨店铺更新' }),
  ]);
  assert.equal(result.status, 200);
  assert.equal(result.data.succeeded, 2);
  assert.equal(result.data.failed, 0);
  assert.ok(result.data.requestId);
  assert.deepEqual(
    result.data.results.map((r) => [r.id, r.version]),
    [
      [a.id, a.version + 1],
      [b.id, b.version + 1],
    ],
  );
  const actual = await read(a);
  assert.equal(actual.purchaseNote, 'API采购备注');
  assert.equal(actual.followupNote, '原跟单备注');
  assert.equal(actual.orderNumber, `WRITE-${a.orderId}`);
  assert.equal(actual.orderAmount, '100.00');
  assert.equal(actual.productName, `产品${a.orderId}`);
  const query = await request(undefined, {
    method: 'GET',
    path: '/api/integration/orders?startDate=2026-11-01&endDate=2026-11-01',
  });
  assert.equal(query.status, 200);
  assert.ok(query.data.rows.some((row) => row.id === b.id && row.followupNote === '跨店铺更新'));
  assert.equal(await Session.count(), 0);
  assert.equal(result.headers.get('set-cookie'), null);
});

test('未传字段不变，null或空字符串清空，空数组清空采购渠道和图片', async () => {
  const row = await fixture({
    purchaseChannel: ['渠道A'],
    purchaseImage: '/uploads/images/abc.png',
  });
  const result = await success(row, {
    purchaseNote: null,
    followupNote: '',
    purchaseImage: [],
    purchaseChannel: [],
  });
  const current = await read(row);
  for (const name of ['purchaseNote', 'followupNote', 'purchaseImage', 'purchaseChannel'])
    assert.equal(current[name], null, name);
  assert.equal(current.purchaseQuantity, 2);
  assert.equal(current.supplierAssignmentStatus, null);
  assert.ok(current.purchaseAssignedAt);
  assert.equal(current.version, result.results[0].version);
});

test('每条独立事务，WFS/关闭/旧版本/不存在分别失败，其他条目仍成功', async () => {
  const a = await fixture(),
    wfs = await fixture({}, { fulfillmentParty: 'WFSFulfilled' }),
    closed = await fixture({}, { isManuallyClosed: true });
  const stale = await fixture();
  const result = await request([
    entry(a, { purchaseNote: '成功' }),
    entry(wfs, { purchaseNote: '禁止' }),
    entry(closed, { purchaseNote: '禁止' }),
    entry(stale, { purchaseNote: '过期' }, stale.version + 99),
    { id: 4294967294, version: 1, fields: { purchaseNote: '不存在' } },
  ]);
  assert.equal(result.status, 200);
  assert.deepEqual(
    result.data.results.map((r) => r.status),
    [200, 403, 409, 409, 404],
  );
  assert.equal(result.data.succeeded, 1);
  for (const row of [wfs, closed, stale]) {
    assert.equal((await read(row)).purchaseNote, '原采购备注');
    assert.equal((await OrderItem.findByPk(row.id)).version, row.version);
  }
});

test('通过原规则计算FBA/FBM成本、结算佣金、利润，渠道配置变更不覆盖快照', async () => {
  const row = await fixture();
  let result = await success(row, {
    purchaseChannel: ['渠道A'],
    shippingMode: 'FBM',
    settlement: '已结算',
    purchaseLinkAmount: '20',
  });
  let current = await read(row);
  assert.equal(current.purchaseCost, '40.00');
  assert.equal(current.purchaseDiscount, '0.8000');
  assert.equal(current.commissionRate, '15.00');
  assert.equal(current.orderProfit, '45.00');
  assert.equal(current.purchaseLimit, '22.00');
  assert.equal(current.supplierAssignmentStatus, '已分配');
  await Store.update({ commissionRate: '20' }, { where: { systemStoreName: '店铺A' } });
  await DictionaryOption.update(
    { fbmPurchaseDiscount: '0.9' },
    { where: { kind: 'purchaseChannel', value: '渠道A' } },
  );
  try {
    result = await success(row, { purchaseAmount: '60' }, result.results[0].version);
    current = await read(row);
    assert.equal(current.purchaseCost, '48.00');
    assert.equal(current.commissionRate, '15.00');
    assert.equal(current.orderProfit, '37.00');
    result = await success(row, { shippingMode: 'FBA' }, result.results[0].version);
    current = await read(row);
    assert.equal(current.purchaseCost, '42.00');
    assert.equal(current.orderProfit, '43.00');
    await success(row, { settlement: '未结算' }, result.results[0].version);
    current = await read(row);
    assert.equal(current.purchaseCost, null);
    assert.equal(current.commissionRate, null);
    assert.equal(current.orderProfit, null);
  } finally {
    await Store.update({ commissionRate: '15' }, { where: { systemStoreName: '店铺A' } });
    await DictionaryOption.update(
      { fbmPurchaseDiscount: '0.8' },
      { where: { kind: 'purchaseChannel', value: '渠道A' } },
    );
  }
});

test('结算及分配校验失败时整条回滚，不留下版本、备注或成功日志', async () => {
  const row = await fixture({ allocatable: '否' });
  const result = await request([
    entry(row, { purchaseChannel: ['渠道A'], purchaseNote: '不应提交' }),
  ]);
  assert.equal(result.data.results[0].status, 400);
  assert.equal((await read(row)).purchaseNote, '原采购备注');
  assert.equal((await read(row)).version, row.version);
  const failedSettlement = await request([
    entry(row, { settlement: '已结算', shippingMode: 'FBM', purchaseNote: '不应提交' }),
  ]);
  assert.equal(failedSettlement.data.failed, 1);
  assert.equal((await read(row)).settlement, '未结算');
  assert.equal(
    await AuditLog.count({ where: { entityId: String(row.id), action: 'edit_item' } }),
    0,
  );
  const settle = await fixture({
    purchaseChannel: ['渠道A'],
    shippingMode: 'FBM',
    settlement: '已结算',
    purchaseDiscount: '0.8',
    purchaseCost: '40',
    commissionRate: '15',
  });
  const clear = await request([entry(settle, { purchaseAmount: null, followupNote: '不应提交' })]);
  assert.equal(clear.data.results[0].status, 400);
  assert.equal((await read(settle)).purchaseCost, '40.00');
  assert.equal((await read(settle)).followupNote, '原跟单备注');
});

test('并发和重复提交旧版本只允许一次提交', async () => {
  const row = await fixture();
  const responses = await Promise.all(
    ['甲', '乙'].map((value) => request([entry(row, { purchaseNote: value })])),
  );
  assert.deepEqual(responses.map((r) => r.data.results[0].status).sort(), [200, 409]);
  assert.equal((await read(row)).version, row.version + 1);
  const replay = await request([entry(row, { purchaseNote: '重放' })]);
  assert.equal(replay.data.results[0].status, 409);
});

test('不允许官方/计算/售后/争议/权限字段，未知字段和baseFields不能绕过版本', async () => {
  const row = await fixture();
  for (const name of [
    'orderAmount',
    'orderNumber',
    'walmartSku',
    'shopName',
    'platformOrderStatus',
    'walmartRefundAmount',
    'purchaseRefundAmount',
    'commissionRate',
    'purchaseDiscount',
    'purchaseCost',
    'purchaseLimit',
    'priceFactor',
    'orderProfit',
    'afterSales',
    'afterSalesResult',
    'disputeSuccessAmount',
    'isManuallyClosed',
    'fulfillmentParty',
    'assignedTo',
    'randomField',
  ]) {
    const result = await request([entry(row, { [name]: 'not allowed', purchaseNote: '不应提交' })]);
    assert.equal(result.data.results[0].status, 403, name);
  }
  for (const override of [
    { baseFields: {} },
    { version: null },
    { version: '1' },
    { fields: {} },
    { fields: { purchaseNote: { nested: 'x' } } },
  ]) {
    const result = await request([{ ...entry(row, { purchaseNote: 'x' }), ...override }]);
    assert.equal(result.data.results[0].status, 400);
  }
  assert.equal((await read(row)).purchaseNote, '原采购备注');
  assert.equal((await read(row)).version, row.version);
  assert.equal(integrationPurchaseFields.length, 22);
});

test('真实字典及字段规则生效，状态计时及物流/多图更新一致', async () => {
  const row = await fixture({ purchaseStatus: null });
  for (const fields of [
    { purchaseStatus: '不存在状态' },
    { purchaseChannel: ['不存在渠道'] },
    { purchaseQuantity: 0 },
    { purchaseUrl: 'ftp://invalid' },
    { purchaseImage: ['https://untrusted/image.png'] },
  ]) {
    const result = await request([entry(row, fields)]);
    assert.equal(result.data.results[0].status, 400);
  }
  const r = await success(row, {
    purchaseStatus: '采购中',
    purchaseShipDate: '2026-11-01 09:00:00',
    trackingNumber: 'API-TRACK',
    purchaseScreenshot: [
      '/uploads/images/11111111-1111-4111-8111-111111111111.webp',
      '/uploads/images/22222222-2222-4222-8222-222222222222.webp',
    ],
  });
  const current = await read(row);
  assert.ok(current.purchaseStartedAt);
  assert.equal(current.trackingNumber, 'API-TRACK');
  assert.deepEqual(JSON.parse(current.purchaseScreenshot), [
    '/uploads/images/11111111-1111-4111-8111-111111111111.webp',
    '/uploads/images/22222222-2222-4222-8222-222222222222.webp',
  ]);
  const startedAt = current.purchaseStartedAt;
  await success(row, { purchaseStatus: '采购中' }, r.results[0].version);
  assert.deepEqual((await read(row)).purchaseStartedAt, startedAt);
});

test('日志记专用接口来源和字段前后值，管理员可查看，不伪装成人员或记录密钥', async () => {
  const row = await fixture();
  const result = await success(row, { purchaseNote: '审计新值' });
  const logs = await AuditLog.findAll({ where: { entityId: String(row.id), action: 'edit_item' } });
  assert.equal(logs.length, 1);
  assert.equal(logs[0].userId, null);
  assert.equal(logs[0].details.actor.displayName, '系统对接（API Key）');
  assert.equal(logs[0].details.requestId, result.requestId);
  assert.equal(logs[0].details.path, '/api/integration/orders/purchases');
  const changes = await AuditLog.findAll({ where: { action: 'update_record' } });
  const change = changes.find(
    (log) => log.details.itemId === row.id && log.details.changes.purchaseNote,
  );
  assert.deepEqual(change.details.changes.purchaseNote, {
    before: '原采购备注',
    after: '审计新值',
  });
  assert.equal(JSON.stringify(await AuditLog.findAll()).includes(key), false);
  const visible = await listAudit({ page: 1, pageSize: 100 }, { role: 'admin' });
  assert.ok(
    visible.rows.some(
      (log) =>
        log.details?.actor?.displayName === '系统对接（API Key）' ||
        log.actor?.displayName === '系统对接（API Key）',
    ),
  );
});

test('日志写入失败时采购修改回滚，响应不泄露数据库错误', async () => {
  const row = await fixture();
  const original = AuditLog.create;
  AuditLog.create = function (values, options) {
    if (values.action === 'edit_item') throw new Error('test database password SQL leak');
    return original.call(this, values, options);
  };
  try {
    const r = await request([entry(row, { purchaseNote: '不应提交' })]);
    assert.equal(r.data.results[0].status, 500);
    assert.equal(JSON.stringify(r.data).includes('password'), false);
    assert.equal((await read(row)).purchaseNote, '原采购备注');
    assert.equal((await read(row)).version, row.version);
  } finally {
    AuditLog.create = original;
  }
});

test('重复ID和非法批次整体拒绝且不写入，错误密钥或方法不能修改', async () => {
  const row = await fixture();
  for (const body of [
    JSON.stringify({
      items: [entry(row, { purchaseNote: 'x' }), entry(row, { purchaseNote: 'y' })],
    }),
    JSON.stringify({ items: [], role: 'admin' }),
    JSON.stringify({ items: [] }),
    JSON.stringify({
      items: Array.from({ length: 101 }, (_, i) => ({
        id: i + 1,
        version: 1,
        fields: { purchaseNote: 'x' },
      })),
    }),
  ]) {
    assert.equal((await request(undefined, { body })).status, 400);
  }
  assert.equal(
    (await request([entry(row, { purchaseNote: 'x' })], { headers: { 'X-API-Key': 'wrong' } }))
      .status,
    401,
  );
  assert.equal(
    (
      await request([entry(row, { purchaseNote: 'x' })], {
        headers: { 'Content-Type': 'text/plain' },
      })
    ).status,
    415,
  );
  assert.equal(
    (
      await request([entry(row, { purchaseNote: 'x' })], {
        path: '/api/integration/orders/purchases?shopName=x',
      })
    ).status,
    400,
  );
  for (const method of ['GET', 'POST', 'PUT', 'DELETE'])
    assert.equal((await request([entry(row, { purchaseNote: 'x' })], { method })).status, 405);
  assert.equal((await read(row)).purchaseNote, '原采购备注');
  assert.equal((await read(row)).version, row.version);
});

test('原编辑接口仍校验完整表单必填，不能通过请求体指定内部partial选项', async () => {
  const row = await fixture();
  await assert.rejects(
    editItem(
      row.id,
      { version: row.version, fields: { purchaseNote: '不应提交' }, partial: true },
      { id: null, role: 'admin' },
    ),
    (error) => error.status === 400,
  );
  assert.equal((await read(row)).purchaseNote, '原采购备注');
});
