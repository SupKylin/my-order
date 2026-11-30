import { db, Order, OrderItem, Purchase, AuditLog } from '../models.js';
import { assert } from '../errors.js';
import { requirePermission, assertItemAccess } from '../permissions.js';
import { canClosePurchaseFailure } from '../lib/order-closure.js';
import { assertOrderEditable, isWfsOrder } from '../lib/order-write-policy.js';
import { getItem } from './orders.js';

/** 订单明细关闭锁定全部人工写入口；仅 Walmart 同步绕过此锁。 */
export async function updateOrderClosure(id, input, user) {
  requirePermission(user, 'close-orders');
  assert(Number.isInteger(input?.version), '缺少数据版本，请刷新后重试');
  assert(typeof input.isManuallyClosed === 'boolean', '关闭状态无效');
  await db.transaction(async (transaction) => {
    const item = await OrderItem.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE });
    assert(item, '商品明细不存在', 404);
    await assertItemAccess(item, user, transaction);
    assert(item.version === input.version, '商品已被其他人修改，请刷新后重试', 409);
    assert(item.isManuallyClosed !== input.isManuallyClosed, '订单状态未发生变化', 409);
    const purchase = await Purchase.findOne({
      where: { itemId: item.id },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    assert(purchase, '采购记录不存在', 404);
    const order = await Order.findByPk(item.orderId, { transaction });
    if (input.isManuallyClosed) {
      assertOrderEditable(item);
      assert(
        canClosePurchaseFailure(purchase.purchaseStatus, purchase.allocatable),
        '仅采购失败、采购成功（砍单）或不可分配订单可以关闭',
        409,
      );
    } else {
      assert(!isWfsOrder(item), 'WFS 订单只允许由 Walmart 同步更新，不能人工修改', 403);
    }
    await item.update(
      { isManuallyClosed: input.isManuallyClosed, version: item.version + 1 },
      { transaction },
    );
    await AuditLog.create(
      {
        userId: user.id,
        action: input.isManuallyClosed ? 'close_order' : 'reopen_order',
        entityId: String(item.id),
        details: {
          shopName: item.shopName,
          orderNumber: order?.orderNumber || null,
          walmartSku: item.walmartSku,
          purchaseStatus: purchase.purchaseStatus,
        },
      },
      { transaction },
    );
  });
  return getItem(id, user);
}

/** 批量关闭/重开同一目标状态；一次事务校验，任一记录不合法则全部回滚。 */
export async function updateOrderClosures(input, user) {
  requirePermission(user, 'close-orders');
  const entries = input?.items;
  assert(
    Array.isArray(entries) && entries.length > 0 && entries.length <= 500,
    '请选择 1 至 500 条商品明细',
  );
  assert(
    entries.every(
      (entry) => Number.isSafeInteger(entry?.id) && entry.id > 0 && Number.isInteger(entry?.version),
    ),
    '关闭参数错误',
  );
  assert(new Set(entries.map((entry) => entry.id)).size === entries.length, '商品明细不能重复');
  assert(typeof input.isManuallyClosed === 'boolean', '关闭状态无效');
  const changes = [];
  await db.transaction(async (transaction) => {
    for (const entry of [...entries].sort((a, b) => a.id - b.id)) {
      const item = await OrderItem.findByPk(entry.id, { transaction, lock: transaction.LOCK.UPDATE });
      assert(item, '部分商品已不存在，请刷新', 404);
      await assertItemAccess(item, user, transaction);
      assert(item.version === entry.version, '部分商品已被其他人修改，请刷新后重试', 409);
      assert(item.isManuallyClosed !== input.isManuallyClosed, '所选订单包含相同关闭状态，请刷新选择', 409);
      const purchase = await Purchase.findOne({
        where: { itemId: item.id },
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      assert(purchase, '采购记录不存在', 404);
      if (input.isManuallyClosed) {
        assertOrderEditable(item);
        assert(
          canClosePurchaseFailure(purchase.purchaseStatus, purchase.allocatable),
          `商品 ${item.walmartSku || item.id} 既非采购失败/砍单，也非不可分配，不能关闭`,
          409,
        );
      } else {
        assert(!isWfsOrder(item), 'WFS 订单只允许由 Walmart 同步更新，不能人工修改', 403);
      }
      changes.push({ item, purchase });
    }
    for (const { item, purchase } of changes) {
      await item.update({ isManuallyClosed: input.isManuallyClosed, version: item.version + 1 }, { transaction });
      const [order] = await Promise.all([Order.findByPk(item.orderId, { transaction })]);
      await AuditLog.create(
        {
          userId: user.id,
          action: input.isManuallyClosed ? 'close_order' : 'reopen_order',
          entityId: String(item.id),
          details: {
            shopName: item.shopName,
            orderNumber: order?.orderNumber || null,
            walmartSku: item.walmartSku,
            purchaseStatus: purchase.purchaseStatus,
          },
        },
        { transaction },
      );
    }
  });
  return { updated: changes.length };
}
