import { parseArgs } from 'node:util';
import { Op } from 'sequelize';
import { db, Store } from '../src/models.js';
import { WalmartReceipt } from '../src/services/walmart/models.js';
import { acquireLock } from '../src/services/walmart/sync.js';
import { repairCanadaAmounts } from '../src/services/walmart/canada-amount-repair.js';

// 必须显式选择店铺；默认只预览。读取已保存快照，不调用任何 Walmart 接口。
try {
  const { values } = parseArgs({
    options: {
      store: { type: 'string' },
      order: { type: 'string' },
      apply: { type: 'boolean', default: false },
    },
  });
  if (!values.store?.trim())
    throw new Error('必须通过 --store 指定加拿大店铺；不加 --apply 仅预览');
  const store = await Store.findOne({
    where: { systemStoreName: values.store, marketplace: 'CA' },
  });
  if (!store) throw new Error('没有匹配的加拿大店铺');
  const release = await acquireLock(store.id);
  if (!release) throw new Error('店铺正在同步，请稍后重试');
  const counts = { scanned: 0, would_update: 0, updated: 0, unchanged: 0, skipped: 0, failed: 0 };
  console.log(
    JSON.stringify({ mode: values.apply ? 'apply' : 'preview', shop: store.systemStoreName }),
  );
  try {
    let lastId = 0;
    while (true) {
      const receipts = await WalmartReceipt.findAll({
        where: {
          storeId: store.id,
          id: { [Op.gt]: lastId },
          ...(values.order ? { customerOrderId: values.order } : {}),
        },
        attributes: ['id', 'customerOrderId'],
        order: [['id', 'ASC']],
        limit: 100,
      });
      for (const receipt of receipts) {
        counts.scanned++;
        try {
          const results = await repairCanadaAmounts(store, receipt.id, { apply: values.apply });
          for (const result of results) {
            counts[result.status]++;
            console.log(JSON.stringify(result));
          }
        } catch (error) {
          counts.failed++;
          console.log(
            JSON.stringify({
              order: receipt.customerOrderId,
              status: 'failed',
              reason: error.name?.startsWith('Sequelize')
                ? '数据库操作失败，本单已回滚'
                : error.message,
            }),
          );
        }
      }
      if (receipts.length < 100) break;
      lastId = receipts.at(-1).id;
    }
    console.log(JSON.stringify({ summary: counts }));
    if (!counts.scanned || counts.skipped || counts.failed) process.exitCode = 1;
  } finally {
    await release();
  }
} catch (error) {
  console.error(error.name?.startsWith('Sequelize') ? '数据库连接或查询失败' : error.message);
  process.exitCode = 1;
} finally {
  await db.close();
}
