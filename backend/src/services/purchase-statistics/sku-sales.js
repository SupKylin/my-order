import { Op, col } from 'sequelize';
import { db, OrderItem, Purchase } from '../../models.js';
import { allowedStoreNames, requirePermission } from '../../permissions.js';
import { assert } from '../../errors.js';

const skuSalesUsernames = new Set(['admin', 'liuhong', 'chenlin']);

export async function readSkuSales(user) {
  assert(skuSalesUsernames.has(user?.username), '当前账号没有此功能权限', 403);
  requirePermission(user, 'purchase-statistics');
  return db.transaction(async (transaction) => {
    const allowed = await allowedStoreNames(user, transaction);
    if (allowed && !allowed.size) return [];
    const groups = new Map();
    let before;
    // 最新的可用商品名和图片用于展示，销量以原商品明细的件数累计。
    while (true) {
      const rows = await OrderItem.findAll({
        where: {
          ...(allowed && { shopName: [...allowed] }),
          ...(before && { id: { [Op.lt]: before } }),
        },
        include: [
          {
            model: Purchase,
            as: 'purchase',
            attributes: [],
            required: true,
            where: { purchaseSku: { [Op.ne]: '' } },
          },
        ],
        attributes: [
          'id',
          'productName',
          'productImage',
          'quantity',
          'platformOrderStatus',
          'returnInfo',
          [col('purchase.purchaseSku'), 'sku'],
        ],
        raw: true,
        order: [['id', 'DESC']],
        limit: 500,
        transaction,
      });
      for (const row of rows) {
        const sku = row.sku.trim();
        if (!sku || !row.quantity || /已取消|\bcancell?ed\b/i.test(row.platformOrderStatus))
          continue;
        const product = groups.get(sku) || { sku, name: null, image: null, sold: 0, returns: 0 };
        product.name ||= row.productName;
        if (!product.image && row.productImage?.trim() && row.productImage.trim() !== '[]')
          product.image = row.productImage;
        product.sold += row.quantity;
        for (const line of row.returnInfo?.lines || []) {
          if (line.status === '已取消' || ['CANCELLED', 'CANCELED'].includes(line.returnStatus))
            continue;
          const qty = Number(line.quantity);
          if (Number.isSafeInteger(qty) && qty > 0) product.returns += qty;
        }
        groups.set(sku, product);
      }
      if (rows.length < 500) break;
      before = rows.at(-1).id;
    }
    return [...groups.values()]
      .map((product) => ({
        ...product,
        returnRate: product.returns / product.sold,
      }))
      .sort((a, b) => b.sold - a.sold || a.sku.localeCompare(b.sku));
  });
}
