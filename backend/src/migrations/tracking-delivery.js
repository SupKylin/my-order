import { db, TrackingCarrier } from '../models.js';

export async function migrateTrackingDelivery() {
  const table = TrackingCarrier.getTableName();
  const query = db.getQueryInterface();
  await TrackingCarrier.sync();
  const columns = await query.describeTable(table);
  for (const name of ['scan', 'pairedCode', 'delivery', 'deliveryCarrier', 'transitDays']) {
    if (!columns[name])
      await query.addColumn(table, name, {
        type: TrackingCarrier.rawAttributes[name].type,
        allowNull: true,
      });
  }
  const index = 'tracking_carriers_delivery_history';
  if (!(await query.showIndex(table)).some((i) => i.name === index))
    await query.addIndex(table, ['deliveryCarrier', 'transitDays'], { name: index });
}
