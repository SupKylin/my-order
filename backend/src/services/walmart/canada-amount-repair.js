import { db, Order, OrderItem, Purchase, AuditLog } from '../../models.js';
import { WalmartReceipt } from './models.js';
import { canadaProductCharges, orderLineAmount, orderLines } from './mapping.js';
import { derivePurchaseFields } from '../../lib/purchase-derived.js';
import { sameFieldValue } from '../../lib/order-concurrency.js';
import { auditContext } from '../../lib/audit-context.js';
import { assert } from '../../errors.js';

/** 调用方持有店铺同步锁；只使用已有平台快照，默认预览，不请求或确认订单。 */
export async function repairCanadaAmounts(store, receiptId, { apply = false } = {}) {
  assert(store.marketplace === 'CA', '仅允许核对加拿大店铺');
  return auditContext.run(undefined, () =>
    db.transaction(async (transaction) => {
      const receipt = await WalmartReceipt.findByPk(receiptId, {
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      assert(receipt && receipt.storeId === store.id, '平台快照与店铺不匹配');
      const raw = receipt.raw;
      assert(
        raw?.customerOrderId === receipt.customerOrderId &&
          raw?.purchaseOrderId === receipt.purchaseOrderId,
        '平台快照订单标识不一致',
      );
      const parent = await Order.findOne({
        where: { orderNumber: receipt.customerOrderId },
        transaction,
      });
      assert(parent, '本地订单不存在');
      const lines = orderLines(raw);
      const results = [];
      for (const line of lines) {
        const products = (line.charges?.charge ?? []).filter(
          (charge) => charge.chargeType === 'PRODUCT',
        );
        if (
          !products.some((charge) => charge.chargeName === 'ITEM_PRICE_AFTER_DISCOUNT') ||
          !products.some((charge) => charge.chargeName === 'ItemPrice')
        )
          continue;
        const identity = {
          shop: store.systemStoreName,
          order: parent.orderNumber,
          sku: line.item?.sku,
          receiptId: receipt.id,
        };
        const skip = (reason) => results.push({ ...identity, status: 'skipped', reason });
        if (
          !line.item?.sku ||
          lines.filter((entry) => entry.item?.sku === line.item.sku).length !== 1
        ) {
          skip('同SKU商品行不唯一或缺失');
          continue;
        }
        canadaProductCharges(line);
        const amount = orderLineAmount(line, 'CAD');
        // 仅重现旧版按PRODUCT累加的结果，不能拿任意旧金额直接覆盖。
        const legacy = orderLineAmount(
          {
            ...line,
            charges: {
              charge: (line.charges?.charge ?? []).map((charge) => ({
                ...charge,
                chargeName: undefined,
              })),
            },
          },
          'CAD',
        );
        // 例如 Walmart 出资已按原价计算的订单不受本次重复字段影响。
        if (sameFieldValue('orderAmount', legacy, amount)) continue;
        const items = await OrderItem.findAll({
          where: { orderId: parent.id, shopName: store.systemStoreName, walmartSku: line.item.sku },
          transaction,
          lock: transaction.LOCK.UPDATE,
        });
        const item = items[0];
        if (
          items.length !== 1 ||
          Number(item.walmart?.storeId) !== Number(store.id) ||
          item.walmart?.purchaseOrderId !== raw.purchaseOrderId ||
          item.walmart?.lineNumber !== line.lineNumber ||
          Number(item.quantity) !== Number(line.orderLineQuantity?.amount) ||
          item.walmart?.marketplace !== 'CA' ||
          item.walmart?.currency !== 'CAD'
        ) {
          skip('本地明细不唯一，或平台绑定/数量/币种不一致');
          continue;
        }
        identity.itemId = item.id;
        if (item.isManuallyClosed) {
          skip('订单已手动关闭，请先人工核对');
          continue;
        }
        if (
          !sameFieldValue('orderAmount', item.orderAmount, legacy) &&
          !sameFieldValue('orderAmount', item.orderAmount, amount)
        ) {
          skip('当前金额与快照的新旧计算均不匹配，拒绝覆盖');
          continue;
        }
        const purchase = await Purchase.findOne({
          where: { itemId: item.id },
          transaction,
          lock: transaction.LOCK.UPDATE,
        });
        const { priceFactor } = derivePurchaseFields({
          orderAmount: amount,
          tax: item.tax,
          purchaseLinkAmount: purchase?.purchaseLinkAmount,
        });
        const changed = !sameFieldValue('orderAmount', item.orderAmount, amount);
        const factorChanged =
          purchase && !sameFieldValue('priceFactor', purchase.priceFactor, priceFactor);
        const before = {
          orderAmount: item.orderAmount,
          priceFactor: purchase?.priceFactor ?? null,
        };
        const after = { orderAmount: amount, priceFactor: purchase ? priceFactor : null };
        const status =
          changed || factorChanged ? (apply ? 'updated' : 'would_update') : 'unchanged';
        if (apply && (changed || factorChanged)) {
          await item.update({ orderAmount: amount, version: item.version + 1 }, { transaction });
          if (factorChanged) await purchase.update({ priceFactor }, { transaction });
          await AuditLog.create(
            {
              action: 'repair_canada_order_amount',
              entityId: String(item.id),
              details: {
                resource: 'orders',
                content: '修正加拿大商品原价与折后价重复计入',
                ...identity,
                before,
                after,
              },
            },
            { transaction },
          );
        }
        results.push({ ...identity, status, before, after });
      }
      return results;
    }),
  );
}
