import { Op, col } from 'sequelize';
import { OrderItem, TrackingCarrier } from '../models.js';
import { customTrackingReview, trackingStatus } from '../lib/custom-tracking.js';
import { assert } from '../errors.js';

export async function withTrackingReview(rows, now) {
  const numbers = [...new Set(rows.map((row) => row.trackingNumber?.trim()).filter(Boolean))];
  if (!numbers.length) return rows;
  const records = await TrackingCarrier.findAll({
    where: { trackingNumber: numbers },
    attributes: ['trackingNumber', 'scan', 'estimated', 'registeredCode', 'delivery'],
  });
  const byNumber = new Map(records.map((r) => [r.trackingNumber, r]));
  for (const row of rows) {
    const record = byNumber.get(row.trackingNumber?.trim());
    row.customTracking = customTrackingReview(row, record, now);
    row.logisticsStatus = row.trackingNumber?.trim() ? trackingStatus(record) : null;
  }
  return rows;
}

// 先按原筛选和店铺权限缩小范围，再按同一套定制规则决定分页、计数和导出使用的明细 ID。
export async function applyCustomTrackingFilter(filters, value, now) {
  if (value == null || value === '') return filters;
  assert([true, false, 'true', 'false'].includes(value), '需要定制筛选无效');
  const required = value === true || value === 'true';
  const matching = [];
  let after = 0;
  const include = filters.include.map((i) => ({
    ...i,
    attributes: [],
    include: (i.include || []).map((n) => ({ ...n, attributes: [] })),
  }));
  const attributes = [
    'id',
    'orderDate',
    'platformShipDate',
    'city',
    'state',
    'address1',
    'address2',
    'postalCode',
    [col('purchase.trackingNumber'), 'trackingNumber'],
  ];
  while (true) {
    const rows = await OrderItem.findAll({
      where: { [Op.and]: [filters.where, { id: { [Op.gt]: after } }] },
      include,
      attributes,
      order: [['id', 'ASC']],
      limit: 500,
      subQuery: false,
      raw: true,
    });
    for (const row of await withTrackingReview(rows, now)) {
      if (Boolean(row.customTracking?.reasons.length) === required) matching.push(row.id);
    }
    if (rows.length < 500) break;
    after = rows.at(-1).id;
  }
  return { ...filters, where: { [Op.and]: [filters.where, { id: { [Op.in]: matching } }] } };
}
