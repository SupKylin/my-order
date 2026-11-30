import { DataTypes } from 'sequelize';
import { db } from '../models.js';

export async function migrateOrderClosure() {
  const query = db.getQueryInterface();
  const columns = await query.describeTable('order_items');
  if (!columns.isManuallyClosed)
    await query.addColumn('order_items', 'isManuallyClosed', {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    });
}
