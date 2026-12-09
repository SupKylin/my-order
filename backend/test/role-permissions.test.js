import test from 'node:test';
import assert from 'node:assert/strict';
import {
  canVisit,
  canManageProcurement,
  canViewAllActivity,
  canAssignChannel,
  canEditPurchaseNotes,
} from '../../frontend/src/utils/permissions.js';
import { rolePermissions, requirePermission } from '../src/permissions.js';
import { ROLES } from '../src/fields.js';
import { readSkuSales } from '../src/services/purchase-statistics/sku-sales.js';

test('五角色菜单及业务权限矩阵，未知角色关闭', async () => {
  for (const role of Object.keys(ROLES)) {
    assert.ok(rolePermissions[role]);
    assert.equal(canVisit(role, '/external-purchase-orders'), true);
    assert.doesNotThrow(() => requirePermission({ role }, 'external-purchase-orders'));
    if (role === 'externalPurchasing') {
      for (const path of [
        '/home',
        '/orders',
        '/users',
        '/imports',
        '/store-summary',
        '/purchase-after-sales',
        '/channel-change-tickets',
      ])
        assert.equal(canVisit(role, path), false);
      for (const permission of ['orders', 'procurement', 'assign-channel', 'purchase-notes'])
        assert.throws(
          () => requirePermission({ role }, permission),
          (error) => error.status === 403,
        );
      continue;
    }
    for (const path of [
      '/home',
      '/store-summary',
      '/orders',
      '/purchase-after-sales',
      '/channel-change-tickets',
      '/imports/purchases/new',
      '/templates',
      '/imports',
    ])
      assert.equal(canVisit(role, path), true);
    assert.equal(canVisit(role, '/users'), role === 'admin');
    assert.equal(canVisit(role, '/stores'), ['admin', 'supervisor'].includes(role));
    for (const path of ['/settings/channels', '/settings/purchase-statuses'])
      assert.equal(canVisit(role, path), ['admin', 'purchasing'].includes(role));
    assert.equal(canVisit(role, '/settings/purchase-platforms'), role !== 'operations');
    for (const path of ['/settings/order-statuses', '/settings/risk-addresses'])
      assert.equal(canVisit(role, path), role !== 'purchasing');
    assert.equal(canManageProcurement(role), role !== 'operations');
    assert.equal(canAssignChannel(role), ['admin', 'purchasing'].includes(role));
    assert.equal(canEditPurchaseNotes(role), ['admin', 'purchasing'].includes(role));
    for (const permission of ['assign-channel', 'purchase-notes']) {
      if (canAssignChannel(role))
        assert.doesNotThrow(() => requirePermission({ role }, permission));
      else
        assert.throws(
          () => requirePermission({ role }, permission),
          (error) => error.status === 403,
        );
    }
    assert.equal(canViewAllActivity(role), ['admin', 'supervisor'].includes(role));
    if (canManageProcurement(role))
      assert.doesNotThrow(() => requirePermission({ role }, 'procurement'));
    else
      assert.throws(
        () => requirePermission({ role }, 'procurement'),
        (error) => error.status === 403,
      );
  }
  for (const role of [undefined, 'unknown']) {
    assert.equal(canVisit(role, '/orders'), false);
    assert.equal(canManageProcurement(role), false);
    assert.equal(canViewAllActivity(role), false);
    assert.throws(
      () => requirePermission({ role }, 'orders'),
      (error) => error.status === 403,
    );
  }
  for (const username of ['admin', 'liuhong', 'chenlin'])
    assert.equal(canVisit('operations', '/sku-sales', username), true);
  for (const username of ['supervisor', 'purchasing', 'operations', undefined])
    assert.equal(canVisit('admin', '/sku-sales', username), false);
  for (const username of ['supervisor', 'purchasing', 'operations', 'other-admin', undefined])
    await assert.rejects(readSkuSales({ username, role: 'admin' }), { status: 403 });
});
