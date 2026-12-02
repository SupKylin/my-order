import { DataTypes } from 'sequelize';
import { db } from '../models.js';

// 历史采购中的起点无法确定，保留空值，不用分配或更新时间推算。
export async function migratePurchaseStarted(query = db.getQueryInterface()) {
  const columns = await query.describeTable('purchases');
  if (!columns.purchaseStartedAt)
    await query.addColumn('purchases', 'purchaseStartedAt', {
      type: DataTypes.DATE(3),
      allowNull: true,
      comment: '本轮进入采购中的时间',
    });
}
