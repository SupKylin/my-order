import { test as baseTest, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import mysql from 'mysql2/promise';
import ExcelJS from 'exceljs';
import { DataTypes } from 'sequelize';
import { config } from '../src/config.js';
import {
  db,
  User,
  Store,
  Order,
  OrderItem,
  Purchase,
  DictionaryOption,
  AuditLog,
  Upload,
  ProcurementConversation,
  ProcurementConversationRecord,
  PurchaseAfterSale,
  AfterSaleNotification,
} from '../src/models.js';
import { hashPassword } from '../src/auth.js';
import { createApp } from '../src/app.js';
import { drainAudit } from '../src/services/audit.js';
import { migrateUserRoles } from '../src/migrations/user-roles.js';
import { externalVisibleKeys } from '../src/lib/external-purchasing.js';
import { channelKey, orderIdentityKey } from '../src/lib/order-identity.js';

// 强制隔离数据库，不访问真实订单、不调用 Walmart 或群机器人。
const isolated = /^my_order_external_test_\d+$/.test(config.db.database);
const test = (name, fn) => baseTest(name, { skip: !isolated }, fn);
const users = {},
  sessions = {},
  items = {},
  channels = {};
let connection, created, server, base;
const prefix = '/external-purchase-orders';
async function request(role, path, method = 'GET', body, binary = false) {
  const response = await fetch(base + path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      'X-Requested-With': 'XMLHttpRequest',
      ...sessions[role],
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return {
    status: response.status,
    headers: response.headers,
    data: binary && response.ok ? Buffer.from(await response.arrayBuffer()) : await response.json(),
  };
}
async function read(name, role = 'external') {
  const response = await request(role, `${prefix}/${items[name].id}`);
  assert.equal(response.status, 200, JSON.stringify(response.data));
  return response.data;
}
async function edit(name, fields, role = 'external') {
  const row = await read(name, role);
  return request(role, `${prefix}/${row.id}`, 'PUT', { fields, version: row.version });
}
function safe(row) {
  for (const key of Object.keys(row))
    assert.ok(
      [
        ...externalVisibleKeys,
        'id',
        'version',
        'manualEditable',
        'isManuallyClosed',
        'storeIsThirdParty',
        'conversation',
      ].includes(key),
      key,
    );
  for (const key of [
    'orderAmount',
    'tax',
    'commissionRate',
    'commissionAmount',
    'purchaseDiscount',
    'purchaseCost',
    'orderProfit',
    'walmart',
    'returnInfo',
    'storeOwner',
    'walmartRefundAmount',
    'purchaseRefundAmount',
  ])
    assert.equal(Object.hasOwn(row, key), false, key);
}
before(async () => {
  if (!isolated) return;
  config.wecom.webhook = '';
  config.wecom.channelChangeWebhook = '';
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
  // 模拟旧库：只扩展角色和可空绑定，不改账号业务值，重复执行安全。
  const qi = db.getQueryInterface();
  await qi.removeColumn('users', 'purchaseChannelId');
  await qi.changeColumn('users', 'role', {
    type: DataTypes.ENUM('operations', 'purchasing', 'admin', 'supervisor'),
    allowNull: false,
  });
  await migrateUserRoles();
  await migrateUserRoles();
  for (const name of ['甲', '乙'])
    channels[name] = await DictionaryOption.create({
      kind: 'purchaseChannel',
      value: name,
      active: true,
    });
  for (const value of ['采购中', '采购失败', '采购成功（未出跟踪号）', '采购成功（已出跟踪号）'])
    await DictionaryOption.create({ kind: 'purchaseStatus', value });
  const passwordHash = await hashPassword('External-test-123');
  for (const [key, role] of Object.entries({
    admin: 'admin',
    supervisor: 'supervisor',
    operations: 'operations',
    purchasing: 'purchasing',
    external: 'externalPurchasing',
    external2: 'externalPurchasing',
  }))
    users[key] = await User.create({
      username: key,
      displayName: key,
      role,
      passwordHash,
      purchaseChannelId: role === 'externalPurchasing' ? channels['甲'].id : null,
    });
  for (const name of ['A', 'B'])
    await Store.create({
      systemStoreName: name,
      walmartStoreName: name,
      ownerId: users[name === 'A' ? 'operations' : 'admin'].id,
      clientId: 'test-id',
      clientSecret: 'test-secret',
    });
  for (const [name, channel, shop] of [
    ['own', ['甲'], 'A'],
    ['other', ['乙'], 'B'],
    ['multi', ['甲', '乙'], 'B'],
    ['empty', null, 'A'],
    ['wfs', ['甲'], 'A'],
    ['closed', ['甲'], 'A'],
    ['blank', ['甲'], 'A'],
  ]) {
    const order = await Order.create({ orderNumber: `TEST-${name}` });
    items[name] = await OrderItem.create({
      orderId: order.id,
      shopName: shop,
      walmartSku: name,
      sku: name,
      purchaseChannelKey: channelKey(channel),
      productName: `商品-${name}`,
      quantity: 1,
      orderDate: '2026-11-29',
      orderAmount: '100',
      tax: '5',
      fulfillmentParty: name === 'wfs' ? 'WFSFulfilled' : 'SellerFulfilled',
      platformOrderStatus: '已确认',
      isManuallyClosed: name === 'closed',
    });
    await items[name].update({ orderIdentityKey: orderIdentityKey(items[name]) });
    await Purchase.create({
      itemId: items[name].id,
      purchaseChannel: channel,
      purchaseStatus: name === 'blank' ? '  ' : '采购中',
      allocatable: '是',
      purchaseQuantity: 1,
      shippingMode: 'FBM',
      purchaseAmount: '20',
      settlement: name === 'own' ? '已结算' : null,
      commissionRate: name === 'own' ? '10' : null,
      purchaseDiscount: name === 'own' ? '0.8' : null,
      purchaseCost: name === 'own' ? '16' : null,
    });
  }
  server = createApp().listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = `http://127.0.0.1:${server.address().port}/api`;
  for (const key of Object.keys(users)) {
    const login = await request(key, '/auth/login', 'POST', {
      username: key,
      password: 'External-test-123',
    });
    assert.equal(login.status, 200);
    sessions[key] = {
      Cookie: login.headers.get('set-cookie').split(';')[0],
      'X-CSRF-Token': login.data.csrfToken,
    };
  }
});
after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  await drainAudit();
  await db.close();
  if (created) await connection.query(`DROP DATABASE ${mysql.escapeId(config.db.database)}`);
  await connection?.end();
});

test('外部账号必须绑定一个有效渠道，同渠道可绑定多个账号，切换角色清空绑定', async () => {
  const payload = {
    username: 'new-external',
    displayName: '外部',
    role: 'externalPurchasing',
    active: true,
    password: 'External-test-123',
  };
  assert.equal((await request('admin', '/users', 'POST', payload)).status, 400);
  assert.equal(
    (
      await request('admin', '/users', 'POST', {
        ...payload,
        purchaseChannelId: [channels['甲'].id],
      })
    ).status,
    400,
  );
  assert.equal(
    (await request('admin', '/users', 'POST', { ...payload, purchaseChannelId: 999999 })).status,
    400,
  );
  const made = await request('admin', '/users', 'POST', {
    ...payload,
    purchaseChannelId: channels['甲'].id,
  });
  assert.equal(made.status, 201, JSON.stringify(made.data));
  assert.equal(made.data.purchaseChannelId, channels['甲'].id);
  assert.equal(
    (await request('admin', `/users/${made.data.id}`, 'PUT', { purchaseChannelId: null })).status,
    400,
  );
  const changed = await request('admin', `/users/${made.data.id}`, 'PUT', { role: 'operations' });
  assert.equal(changed.status, 200);
  assert.equal(changed.data.purchaseChannelId, null);
  const listing = await request('admin', '/management/users?role=externalPurchasing');
  assert.equal(listing.data.total, 2);
  assert.ok(listing.data.rows.every((row) => row.purchaseChannelId === channels['甲'].id));
});
test('外部角色只能访问专属页面接口与认证、图片上传，不能使用旧业务接口', async () => {
  for (const [path, method] of [
    ['/orders', 'GET'],
    ['/orders/1', 'PUT'],
    ['/dashboard', 'GET'],
    ['/home', 'GET'],
    ['/order-owners', 'GET'],
    ['/management/users', 'GET'],
    ['/stores', 'GET'],
    ['/dictionaries/purchaseChannel', 'GET'],
    ['/purchase-after-sales', 'GET'],
    ['/channel-change-tickets', 'GET'],
    ['/imports', 'GET'],
    ['/templates', 'GET'],
    ['/uploads/excel', 'POST'],
    ['/auth/order-table-preferences', 'GET'],
  ])
    assert.equal(
      (await request('external', path, method, method === 'GET' ? undefined : {})).status,
      403,
      path,
    );
  assert.equal((await request('external', '/uploads/image', 'POST', {})).status, 400); // 已通过权限，缺文件
  assert.equal((await request('external', '/auth/me')).status, 200);
});
test('元数据不含财务字段或渠道折扣，筛选店铺只来自有权限明细', async () => {
  const meta = await request('external', '/meta');
  assert.equal(meta.status, 200);
  assert.deepEqual(meta.data.purchaseChannels, []);
  assert.ok(meta.data.fields.every((field) => externalVisibleKeys.includes(field.key)));
  const options = await request('external', `${prefix}/meta`);
  assert.equal(options.status, 200, JSON.stringify(options.data));
  assert.deepEqual(options.data.shops, ['A', 'B']);
  assert.equal(
    options.data.fields.find((field) => field.key === 'purchaseQuantity').readOnly,
    true,
  );
  assert.equal(options.data.fields.find((field) => field.key === 'purchaseAmount').readOnly, false);
});
test('当前渠道包括多选匹配，全部采购状态可见；详情、列表严格输出白名单', async () => {
  const list = await request('external', prefix);
  assert.equal(list.status, 200, JSON.stringify(list.data));
  assert.equal(list.data.total, 5);
  list.data.rows.forEach(safe);
  assert.equal((await request('external', `${prefix}/${items.other.id}`)).status, 403);
  assert.equal((await request('external', `${prefix}/${items.empty.id}`)).status, 403);
  safe(await read('multi'));
  assert.equal((await request('external2', prefix)).data.total, 5);
  assert.equal(
    (await request('external', `${prefix}?priceType=orderAmount&minPrice=50`)).status,
    400,
  );
  assert.equal(
    (await request('external', `${prefix}?purchaseChannel=${encodeURIComponent('["乙"]')}`)).status,
    400,
  );
});
test('新页面内部角色沿用原店铺范围和采购状态、备注权限', async () => {
  for (const role of ['admin', 'supervisor', 'purchasing'])
    assert.equal((await request(role, prefix)).data.total, 6);
  assert.equal((await request('operations', prefix)).data.total, 4);
  assert.equal((await request('operations', `${prefix}/${items.multi.id}`)).status, 403);
  assert.equal((await edit('own', { purchaseStatus: '采购失败' }, 'operations')).status, 403);
  assert.equal((await edit('own', { purchaseNote: '不能改' }, 'supervisor')).status, 403);
  assert.equal((await edit('own', { trackingNumber: 'INTERNAL' }, 'operations')).status, 200);
});
test('不可通过外部更新修改只读字段、角色、渠道或财务字段；WFS/关闭均只读', async () => {
  for (const fields of [
    { shopName: 'B' },
    { orderAmount: '1' },
    { tax: '0' },
    { purchaseChannel: ['乙'] },
    { purchaseQuantity: 2 },
    { followupNote: '越权' },
    { settlement: '已结算' },
    { purchaseCost: '0' },
    { disputeSuccessAmount: '5' },
    { role: 'admin' },
  ])
    assert.equal((await edit('own', fields)).status, 403);
  for (const name of ['closed', 'wfs']) {
    assert.equal((await read(name)).manualEditable, false);
    assert.equal(
      (await edit(name, { purchaseNote: '只读' })).status,
      name === 'closed' ? 409 : 403,
    );
  }
});
test('保存更新原采购数据，成功计时生效，结算成本和订单利润同步重算但不返回财务', async () => {
  const changed = await edit('own', {
    purchaseAmount: '50',
    purchaseStatus: '采购成功（未出跟踪号）',
    purchaseNote: '已购买',
    trackingNumber: 'TRACK-1',
  });
  assert.equal(changed.status, 200, JSON.stringify(changed.data));
  safe(changed.data);
  const purchase = await Purchase.findOne({ where: { itemId: items.own.id } });
  assert.equal(purchase.purchaseNote, '已购买');
  assert.equal(Number(purchase.purchaseCost), 40);
  assert.ok(purchase.purchaseConfirmedAt);
  const full = await request('admin', `/orders/${items.own.id}`);
  assert.equal(full.status, 200);
  assert.equal(Number(full.data.orderProfit), 50);
  assert.ok(await AuditLog.count({ where: { userId: users.external.id, action: 'edit_item' } }));
  assert.equal((await request('external', prefix)).data.total, 5); // 成功后仍可追踪
});
test('同一渠道多人编辑发生冲突不覆盖，渠道移走后立即失去读写权限', async () => {
  const stale = await read('own');
  assert.equal((await edit('own', { purchaseNote: '第二账号' }, 'external2')).status, 200);
  assert.equal(
    (
      await request('external', `${prefix}/${stale.id}`, 'PUT', {
        version: stale.version,
        fields: { purchaseNote: '旧版本' },
      })
    ).status,
    409,
  );
  const row = await read('multi');
  await Purchase.update({ purchaseChannel: ['乙'] }, { where: { itemId: row.id } });
  assert.equal((await request('external', `${prefix}/${row.id}`)).status, 403);
  assert.equal(
    (
      await request('external', `${prefix}/${row.id}`, 'PUT', {
        version: row.version,
        fields: { trackingNumber: '越权' },
      })
    ).status,
    403,
  );
  assert.equal((await request('external', prefix)).data.total, 4);
  await Purchase.update({ purchaseChannel: ['甲', '乙'] }, { where: { itemId: row.id } });
});
test('采购状态多选与空值并集，导出跨页且仅一个可见字段工作表，无财务或历史附表', async () => {
  const query =
    '?purchaseStatus=' +
    encodeURIComponent('["采购成功（未出跟踪号）"]') +
    '&purchaseStatusEmpty=true';
  assert.equal((await request('external', prefix + query)).data.total, 2);
  const output = await request(
    'external',
    `${prefix}/export`,
    'POST',
    {
      filters: {
        purchaseStatus: ['采购成功（未出跟踪号）'],
        purchaseStatusEmpty: true,
        page: 2,
        pageSize: 20,
      },
    },
    true,
  );
  assert.equal(output.status, 200, JSON.stringify(output.data));
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(output.data);
  assert.equal(workbook.worksheets.length, 1);
  const sheet = workbook.worksheets[0];
  assert.equal(sheet.rowCount, 3);
  assert.equal(sheet.columnCount, externalVisibleKeys.length + 1);
  const headings = sheet.getRow(1).values.filter(Boolean);
  for (const label of [
    '订单金额',
    '税费',
    '佣金金额',
    '订单利润',
    '采购成本',
    '采购折扣',
    'Walmart退款金额',
  ])
    assert.ok(!headings.includes(label), label);
  assert.ok(headings.includes('采购金额'));
});
test('所有角色排除未分配渠道，兼容空数组及旧空文本，详情同样禁止访问', async () => {
  const purchase = await Purchase.findOne({ where: { itemId: items.empty.id } });
  for (const raw of [null, '', '  ', '[]', '["", "  "]', 'null', '""']) {
    await db.query('UPDATE purchases SET purchaseChannel = :value WHERE id = :id', {
      replacements: { value: raw, id: purchase.id },
    });
    assert.equal((await request('admin', prefix)).data.total, 6, String(raw));
    assert.equal((await request('admin', `${prefix}/${items.empty.id}`)).status, 403);
  }
  await purchase.update({ purchaseChannel: null });
  const output = await request('admin', `${prefix}/export`, 'POST', { filters: {} }, true);
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(output.data);
  assert.equal(book.worksheets[0].rowCount, 7);
});

test('独立催单工单支持多图和多角色沟通、幂等重试，不改变采购售后或订单财务', async () => {
  const path = `${prefix}/${items.own.id}/conversation`;
  const before = (await Purchase.findOne({ where: { itemId: items.own.id } })).toJSON();
  const itemVersion = (await items.own.reload()).version;
  const images = [];
  for (let i = 0; i < 2; i++) {
    const id = randomUUID(),
      filename = `${id}.webp`;
    await Upload.create({ id, filename, kind: 'image', uploadedBy: users.external.id });
    images.push(`/uploads/images/${filename}`);
  }
  assert.equal((await request('external', path)).data.ticket, null);
  const payload = { content: '请核实物流', images, requestId: randomUUID(), create: true };
  const made = await request('external', `${path}/messages`, 'POST', payload);
  assert.equal(made.status, 200, JSON.stringify(made.data));
  assert.equal((await request('external', `${path}/messages`, 'POST', payload)).status, 200);
  assert.equal(
    (
      await request('external', `${path}/messages`, 'POST', {
        ...payload,
        content: '不能复用ID修改',
      })
    ).status,
    409,
  );
  assert.equal(
    (
      await request('external2', `${path}/messages`, 'POST', {
        ...payload,
        requestId: randomUUID(),
        images: [],
      })
    ).status,
    409,
  );
  assert.equal(await ProcurementConversation.count(), 1);
  assert.equal(await ProcurementConversationRecord.count(), 1);
  for (const role of ['admin', 'supervisor', 'purchasing', 'operations', 'external2']) {
    const response = await request(role, `${path}/messages`, 'POST', {
      content: `${role}回复`,
      images: [],
      requestId: randomUUID(),
      create: false,
    });
    assert.equal(response.status, 200, JSON.stringify(response.data));
  }
  assert.equal(
    (
      await request('external2', `${path}/messages`, 'POST', {
        content: '别人图片',
        images,
        requestId: randomUUID(),
        create: false,
      })
    ).status,
    400,
  );
  const detail = (await request('external', path)).data;
  assert.equal(detail.records.length, 6);
  assert.deepEqual(detail.records[0].images, images);
  assert.equal(detail.records[0].actorRole, 'externalPurchasing');
  assert.equal(await PurchaseAfterSale.count(), 0);
  assert.equal(await AfterSaleNotification.count(), 0);
  assert.deepEqual((await Purchase.findOne({ where: { itemId: items.own.id } })).toJSON(), before);
  assert.equal((await items.own.reload()).version, itemVersion);
  assert.equal((await request('external', path, 'DELETE')).status, 404);
  assert.equal(
    (await request('external', `${path}/messages/1`, 'PUT', { content: '篡改' })).status,
    404,
  );
});

test('工单关闭须最新版本、可重开，关闭后仍匹配有工单；筛选与导出一致', async () => {
  const path = `${prefix}/${items.own.id}/conversation`;
  const old = (await request('external', path)).data.ticket;
  await request('external2', `${path}/messages`, 'POST', {
    content: '新回复',
    requestId: randomUUID(),
    create: false,
  });
  assert.equal(
    (
      await request('external', `${path}/status`, 'PUT', {
        status: 'completed',
        version: old.version,
      })
    ).status,
    409,
  );
  const current = (await request('external', path)).data.ticket;
  assert.equal(
    (
      await request('operations', `${path}/status`, 'PUT', {
        status: 'completed',
        version: current.version,
      })
    ).status,
    200,
  );
  assert.equal(
    (
      await request('external', `${path}/messages`, 'POST', {
        content: '结束禁止回复',
        requestId: randomUUID(),
        create: false,
      })
    ).status,
    409,
  );
  assert.equal((await request('external', prefix + '?hasConversation=yes')).data.total, 1);
  assert.equal((await request('external', prefix + '?hasConversation=no')).data.total, 4);
  const marked = await read('own');
  assert.equal(marked.conversation.status, 'completed');
  const output = await request(
    'external',
    `${prefix}/export`,
    'POST',
    { filters: { hasConversation: 'yes' } },
    true,
  );
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(output.data);
  assert.equal(book.worksheets[0].rowCount, 2);
  assert.equal(book.worksheets[0].getRow(2).getCell(externalVisibleKeys.length + 1).value, '是');
  const closed = (await request('external', path)).data.ticket;
  assert.equal(
    (
      await request('supervisor', `${path}/status`, 'PUT', {
        status: 'open',
        version: closed.version,
      })
    ).status,
    200,
  );
  const records = (await request('external', path)).data.records;
  assert.deepEqual(
    records.slice(-2).map((r) => r.kind),
    ['completed', 'reopened'],
  );
});

test('工单沿用当前渠道与店铺权限，WFS、已关闭只读，新渠道可见历史且支持记录分页', async () => {
  for (const name of ['wfs', 'closed', 'empty', 'other']) {
    const result = await request(
      'external',
      `${prefix}/${items[name].id}/conversation/messages`,
      'POST',
      { content: '禁止', requestId: randomUUID(), create: true },
    );
    assert.equal(result.status, name === 'closed' ? 409 : 403);
  }
  assert.equal(
    (await request('operations', `${prefix}/${items.multi.id}/conversation`)).status,
    403,
  );
  const path = `${prefix}/${items.own.id}/conversation`;
  const ticket = await ProcurementConversation.findOne({ where: { itemId: items.own.id } });
  await ProcurementConversationRecord.bulkCreate(
    Array.from({ length: 52 }, (_, i) => ({
      ticketId: ticket.id,
      requestId: randomUUID(),
      kind: 'message',
      actorId: users.admin.id,
      actorName: '管理员',
      actorRole: 'admin',
      content: `历史${i}`,
      images: [],
    })),
  );
  const latest = (await request('external', path)).data;
  assert.equal(latest.records.length, 50);
  assert.equal(latest.hasMore, true);
  const older = (await request('external', `${path}?before=${latest.before}`)).data;
  assert.ok(older.records.every((r) => r.id < latest.before));
  await Purchase.update({ purchaseChannel: ['乙'] }, { where: { itemId: items.own.id } });
  assert.equal((await request('external', path)).status, 403);
  assert.equal(
    (
      await request('external', `${path}/status`, 'PUT', {
        status: 'completed',
        version: ticket.version,
      })
    ).status,
    403,
  );
  await User.update(
    { purchaseChannelId: channels['乙'].id },
    { where: { id: users.external2.id } },
  );
  assert.equal((await request('external2', path)).data.ticket.id, ticket.id);
  await Purchase.update({ purchaseChannel: ['甲'] }, { where: { itemId: items.own.id } });
  await User.update(
    { purchaseChannelId: channels['甲'].id },
    { where: { id: users.external2.id } },
  );
  await items.own.update({ isManuallyClosed: true });
  assert.equal((await request('external', path)).data.manualEditable, false);
  assert.equal(
    (
      await request('admin', `${path}/status`, 'PUT', {
        status: 'completed',
        version: ticket.version,
      })
    ).status,
    409,
  );
  await items.own.update({ isManuallyClosed: false });
});

test('渠道绑定修改、停用、删除不沿用旧权限；无绑定失败关闭', async () => {
  await User.update(
    { purchaseChannelId: channels['乙'].id },
    { where: { id: users.external2.id } },
  );
  assert.equal((await request('external2', prefix)).data.total, 2);
  assert.equal((await request('external2', `${prefix}/${items.own.id}`)).status, 403);
  await channels['乙'].update({ active: false });
  assert.equal((await request('external2', prefix)).status, 403);
  assert.equal(
    (
      await request('admin', `/users/${users.external2.id}`, 'PUT', {
        purchaseChannelId: channels['乙'].id,
      })
    ).status,
    400,
  );
  await channels['乙'].destroy();
  assert.equal(
    (await request('external2', `${prefix}/export`, 'POST', { filters: {} })).status,
    403,
  );
  await User.update({ purchaseChannelId: null }, { where: { id: users.external2.id } });
  assert.equal((await request('external2', prefix)).status, 403);
});
