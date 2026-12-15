import { Op } from 'sequelize';
import { db, Order, OrderItem } from '../../models.js';
import { auditContext } from '../../lib/audit-context.js';
import { WalmartReceipt } from './models.js';
import { upsertImported } from '../orders.js';
import { validatePatch } from '../../validation.js';
import { assert } from '../../errors.js';
import { mapOrderLine, sourceKey, orderLines, isActiveOrder } from './mapping.js';
import { warmProductImages } from '../thumbnail-warmer.js';
import { walmartImage } from '../../lib/product-image.js';

export async function persistOrder(store, order, catalog, actor) {
  const lines = orderLines(order);
  assert(lines.length > 0, 'Walmart 订单没有商品行');
  assert(
    new Set(lines.map((line) => line.lineNumber)).size === lines.length,
    'Walmart 商品行号重复',
  );
  const mapped = lines.map((line) => {
    const value = mapOrderLine(store, order, line, catalog.get(line.item?.sku));
    return { line, ...value, fields: validatePatch(value.fields, { requireKeys: true }) };
  });
  // 同一个平台订单多次返回同 SKU 时按出现顺序覆盖，最后一行生效，不再因行号新增。
  const uniqueEntries = [
    ...new Map(mapped.map((entry) => [entry.fields.walmartSku, entry])).values(),
  ];
  // 同步入库属于内部流程，即使由账号手动触发，也不生成模型变更操作日志。
  const closedEntries = new Set();
  const result = await auditContext.run(undefined, () =>
    db.transaction(async (transaction) => {
      const [parent] = await Order.findOrCreate({
        where: { orderNumber: mapped[0].fields.orderNumber },
        transaction,
      });
      await parent.reload({ transaction, lock: transaction.LOCK.UPDATE });
      let added = 0;
      let updated = 0;
      for (const entry of uniqueEntries) {
        const key = sourceKey(store.systemStoreName, order, entry.line);
        // 使用业务三字段匹配，Excel 手工录入、旧 PO/行号绑定记录同样参与查重。
        const candidates = await OrderItem.findAll({
          where: {
            orderId: parent.id,
            shopName: entry.fields.shopName,
            walmartSku: entry.fields.walmartSku,
          },
          transaction,
          lock: transaction.LOCK.UPDATE,
          order: [['id', 'ASC']],
        });
        // 原有重复行不删除，优先已绑定该三字段的记录，否则更新最早录入的一条。
        const target =
          candidates.find((item) => item.walmartSourceKey === key) ?? candidates[0] ?? null;
        if (target?.isManuallyClosed) {
          // 关闭订单仅接收官方平台订单状态快照；其他订单、商品和采购信息均保持关闭时的值。
          const statusChanged =
            Object.hasOwn(entry.fields, 'platformOrderStatus') &&
            entry.fields.platformOrderStatus !== target.platformOrderStatus;
          await target.update(
            {
              ...(Object.hasOwn(entry.fields, 'platformOrderStatus')
                ? { platformOrderStatus: entry.fields.platformOrderStatus }
                : {}),
              walmart: { ...(target.walmart || {}), statuses: entry.walmart.statuses },
              ...(statusChanged ? { version: target.version + 1 } : {}),
            },
            { transaction },
          );
          closedEntries.add(entry);
          updated += 1;
          continue;
        }
        // 人工编辑可能改变店铺/SKU，释放旧同步标识以免唯一索引阻止正确的业务匹配。
        await OrderItem.update(
          { walmartSourceKey: null },
          {
            where: { walmartSourceKey: key, ...(target ? { id: { [Op.ne]: target.id } } : {}) },
            transaction,
          },
        );
        // 保留历史人工图片；新记录及已有官方图片仍由 Walmart 同步维护。
        if (target?.productImage?.startsWith('/uploads/images/')) delete entry.fields.productImage;
        // 订单详情/确认回执可能省略图片，商品接口也可能临时失败；不因此抹掉已有官方图。
        if (!entry.fields.productImage && walmartImage(target?.productImage)) {
          delete entry.fields.productImage;
          entry.walmart.imageUrl = target.productImage;
        }
        const saved = await upsertImported(entry.fields, transaction, actor, target, {
          walmartSync: true,
        });
        const item = await OrderItem.findByPk(saved.id, { transaction });
        const snapshot = entry.walmart;
        // 商品接口临时失败不清空已验证的变体属性，保留抓取时间和失败提示。
        if (snapshot.variantError && item.walmart) {
          snapshot.attributes = item.walmart.attributes ?? [];
          snapshot.variantGroupId = item.walmart.variantGroupId;
          snapshot.variantFetchedAt = item.walmart.variantFetchedAt;
        }
        await item.update({ walmartSourceKey: key, walmart: snapshot }, { transaction });
        if (saved.created) added += 1;
        else updated += 1;
      }
      const [receipt] = await WalmartReceipt.findOrCreate({
        where: { storeId: store.id, purchaseOrderId: order.purchaseOrderId },
        defaults: { customerOrderId: order.customerOrderId, raw: order },
        transaction,
      });
      await receipt.update({ raw: order, active: isActiveOrder(order) }, { transaction });
      return { receipt, added, updated };
    }),
  );
  warmProductImages(
    uniqueEntries
      .filter((entry) => !closedEntries.has(entry))
      .map((entry) => entry.fields.productImage),
  );
  return result;
}
