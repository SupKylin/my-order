import test from 'node:test';
import assert from 'node:assert/strict';
import { canClosePurchaseFailure, assertOrderOpen } from '../src/lib/order-closure.js';
import { assertOrderEditable } from '../src/lib/order-write-policy.js';
import { rolePermissions } from '../src/permissions.js';
import { buildFilters } from '../src/services/orders.js';

test('采购失败和砍单状态允许关闭，其他采购状态不允许', () => {
  for (const status of ['采购失败', '砍单', '采购成功（砍单）', '采购成功 ( 砍单 )'])
    assert.equal(canClosePurchaseFailure(status), true, status);
  assert.equal(canClosePurchaseFailure('采购中', '否'), true);
  for (const status of [null, '', '采购中', '采购成功', '取消采购', '采购失败虚拟单号发货'])
    assert.equal(canClosePurchaseFailure(status), false, String(status));
  assert.equal(canClosePurchaseFailure('采购中', '是'), false);
});

test('已关闭订单被统一人工写入策略拒绝', () => {
  assert.throws(() => assertOrderOpen({ isManuallyClosed: true }), /订单已关闭/);
  assert.throws(() => assertOrderEditable({ isManuallyClosed: true }), /订单已关闭/);
  assert.throws(() => assertOrderEditable({ fulfillmentParty: 'WFS', isManuallyClosed: true }), /WFS/);
  assert.doesNotThrow(() => assertOrderOpen({ isManuallyClosed: false }));
  assert.doesNotThrow(() => assertOrderEditable({ isManuallyClosed: false }));
});

test('管理员、主管、采购和运营角色拥有关闭权限', () => {
  assert.ok(rolePermissions.admin.includes('*'));
  for (const role of ['supervisor', 'purchasing', 'operations'])
    assert.ok(rolePermissions[role].includes('close-orders'));
  assert.equal(rolePermissions.externalPurchasing.includes('close-orders'), false);
});

test('是否关闭订单筛选接受已关闭和未关闭，并与导出共用服务端筛选', () => {
  assert.equal(buildFilters({ isManuallyClosed: 'true' }).where.isManuallyClosed, true);
  assert.equal(buildFilters({ isManuallyClosed: 'false' }).where.isManuallyClosed, false);
  assert.throws(() => buildFilters({ isManuallyClosed: 'yes' }), /是否关闭订单筛选无效/);
});
