import { db, Purchase, TrackingCarrier } from '../models.js';

// Sequelize stores DATETIME in Beijing time for this database.
const registrationStart = '2026-11-30 00:00:00';

export async function migrateTrackingRegistration() {
  const query = db.getQueryInterface();
  for (const [model, column] of [
    [Purchase, 'trackingNumberEnteredAt'],
    [TrackingCarrier, 'autoRegistration'],
  ]) {
    const table = model.getTableName();
    if (!(await query.describeTable(table))[column])
      await query.addColumn(table, column, {
        type: model.rawAttributes[column].type,
        allowNull: true,
      });
  }
  // 仅恢复当前单号的实际写入。备注、状态和同号重复保存不能触发历史补注册。
  await db.query(
    `
    UPDATE purchases p JOIN (
      SELECT entityId, TRIM(JSON_UNQUOTE(JSON_EXTRACT(details, '$.changes.trackingNumber.after'))) AS number,
             MAX(createdAt) AS enteredAt
      FROM audit_logs
      WHERE createdAt >= :start AND action IN ('create_record','update_record')
        AND JSON_UNQUOTE(JSON_EXTRACT(details, '$.resource')) = 'purchases'
        AND JSON_TYPE(JSON_EXTRACT(details, '$.changes.trackingNumber.after')) = 'STRING'
        AND NOT (BINARY TRIM(JSON_UNQUOTE(JSON_EXTRACT(details, '$.changes.trackingNumber.before')))
                 <=> BINARY TRIM(JSON_UNQUOTE(JSON_EXTRACT(details, '$.changes.trackingNumber.after'))))
      GROUP BY entityId, number
    ) a ON a.entityId = CAST(p.id AS CHAR) AND BINARY a.number = BINARY TRIM(p.trackingNumber)
    SET p.trackingNumberEnteredAt = a.enteredAt
    WHERE p.trackingNumberEnteredAt IS NULL
  `,
    { replacements: { start: registrationStart } },
  );
  // 创建采购记录时或之后才可能录入当前单号；无逐字段日志时此时间是可靠下界。
  await db.query(
    `UPDATE purchases SET trackingNumberEnteredAt = createdAt
    WHERE trackingNumberEnteredAt IS NULL AND createdAt >= :start AND TRIM(trackingNumber) <> ''`,
    { replacements: { start: registrationStart } },
  );
  const index = 'purchases_tracking_entered_at';
  if (!(await query.showIndex('purchases')).some((i) => i.name === index))
    await query.addIndex('purchases', ['trackingNumberEnteredAt'], { name: index });
}
