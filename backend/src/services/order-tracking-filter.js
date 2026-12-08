import { Op, col } from 'sequelize';
import { OrderItem, TrackingCarrier } from '../models.js';
import { customTrackingReview, trackingSummary } from '../lib/custom-tracking.js';
import { assert } from '../errors.js';

export async function withTrackingReview(rows, now) {
  const numbers = [...new Set(rows.map((row) => row.trackingNumber?.trim()).filter(Boolean))];
  const records = numbers.length
    ? await TrackingCarrier.findAll({
        where: { trackingNumber: numbers },
        attributes: ['trackingNumber', 'scan', 'estimated', 'registeredCode', 'delivery'],
      })
    : [];
  const byNumber = new Map(records.map((r) => [r.trackingNumber, r]));
  for (const row of rows) {
    const record = byNumber.get(row.trackingNumber?.trim());
    row.customTracking = customTrackingReview(row, record, now);
    if (row.trackingNumber?.trim()) Object.assign(row, trackingSummary(record, now, row));
    else row.logisticsStatus = null;
  }
  return rows;
}

// 先按原筛选和店铺权限缩小范围，再按定制和物流状态决定分页、计数和导出使用的明细 ID。
export async function applyTrackingFilters(filters, { needsCustom, logisticsStatus } = {}, now) {
  const filterCustom = needsCustom != null && needsCustom !== '';
  const filterStatus = logisticsStatus != null && logisticsStatus !== '';
  if (!filterCustom && !filterStatus) return filters;
  if (filterCustom)
    assert([true, false, 'true', 'false'].includes(needsCustom), '需要定制筛选无效');
  if (filterStatus)
    assert(
      ['待注册', '待发货', '在途中', '已送达', '物流异常'].includes(logisticsStatus),
      '物流状态筛选无效',
    );
  const required = needsCustom === true || needsCustom === 'true';
  const matching = [];
  let after = 0;
  const include = filters.include.map((i) => ({
    ...i,
    attributes: [],
    include: (i.include || []).map((n) => ({ ...n, attributes: [] })),
  }));
  const attributes = [
    'id',
    'platformOrderStatus',
    'fulfillmentParty',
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
      if (filterCustom && Boolean(row.customTracking?.reasons.length) !== required) continue;
      if (filterStatus && row.logisticsStatus !== logisticsStatus) continue;
      matching.push(row.id);
    }
    if (rows.length < 500) break;
    after = rows.at(-1).id;
  }
  return { ...filters, where: { [Op.and]: [filters.where, { id: { [Op.in]: matching } }] } };
}
