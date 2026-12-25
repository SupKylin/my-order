import { isPurchaseSuccess } from '../../lib/purchase-timer.js';
import { amountUnits, amountText, pstDay } from './statistics.js';

/** 加拿大独立业务口径：当前采购成功且官方退款明细已退款；不按下单日期筛选。 */
export function createCanadaPurchaseRefunds(now = Date.now()) {
  const entries = new Map();
  let invalidIdentity = 0,
    fetchedAt = null;
  const timestamp = (value) =>
    typeof value === 'string' &&
    /T.*(?:Z|[+-]\d{2}:?\d{2})$/.test(value) &&
    Number.isFinite(Date.parse(value))
      ? Date.parse(value)
      : null;
  return {
    add(row) {
      if (!isPurchaseSuccess(row.purchase?.purchaseStatus)) return;
      const fetched = timestamp(row.returnInfo?.fetchedAt);
      if (
        fetched != null &&
        fetched <= Number(now) &&
        (!fetchedAt || fetchedAt < row.returnInfo.fetchedAt)
      )
        fetchedAt = row.returnInfo.fetchedAt;
      for (const line of row.returnInfo?.lines || []) {
        if (line.status !== '已退款') continue;
        const fields = [line.returnOrderId, line.lineNumber, line.purchaseOrderId, line.sku];
        if (fields.some((value) => value == null || String(value).trim() === '')) {
          invalidIdentity++;
          continue;
        }
        const key = JSON.stringify(fields.map(String));
        const completed = timestamp(line.completedAt);
        const month =
          completed != null && completed <= Number(now) ? pstDay(completed).slice(0, 7) : null;
        let amount = null;
        if (line.currency === 'CAD' && line.amount != null && String(line.amount).trim() !== '') {
          try {
            amount = amountUnits(line.amount);
          } catch {
            /* 无效金额只提示，不伪装为零。 */
          }
        }
        const entry = {
          month,
          amount,
          order: row.order?.orderNumber,
          fingerprint: JSON.stringify([month, line.completedAt, line.currency, line.amount]),
          conflict: false,
        };
        const previous = entries.get(key);
        if (previous) {
          if (previous.fingerprint !== entry.fingerprint || previous.order !== entry.order) {
            previous.conflict = true;
            if (previous.month !== entry.month) previous.month = null;
          }
        } else entries.set(key, entry);
      }
    },
    result() {
      let unknownMonth = 0;
      const months = new Map();
      for (const entry of entries.values()) {
        if (!entry.month) {
          unknownMonth++;
          continue;
        }
        if (!months.has(entry.month))
          months.set(entry.month, {
            units: 0n,
            refundedLines: 0,
            orders: new Set(),
            excludedLines: 0,
          });
        const month = months.get(entry.month);
        if (entry.amount == null || entry.conflict || !entry.order) {
          month.excludedLines++;
          continue;
        }
        month.units += entry.amount;
        month.refundedLines++;
        month.orders.add(String(entry.order));
      }
      return {
        source: 'canadaPurchaseReturns',
        currency: 'USD',
        originalCurrency: 'CAD',
        fetchedAt,
        unknownMonthLines: unknownMonth + invalidIdentity,
        months: [...months.entries()]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([month, value]) => ({
            month,
            value: value.refundedLines || !value.excludedLines ? amountText(value.units) : null,
            refundedLines: value.refundedLines,
            orders: value.orders.size,
            excludedLines: value.excludedLines,
          })),
      };
    },
  };
}
export function canadaPurchaseRefundMetric(data, now = Date.now()) {
  const month = pstDay(now).slice(0, 7);
  const item = data?.months.find((entry) => entry.month === month);
  const excluded = (item?.excludedLines || 0) + (data?.unknownMonthLines || 0);
  return {
    source: 'canadaPurchaseReturns',
    currency: 'USD',
    month,
    ...(data && (item?.value != null || !excluded) ? { value: item?.value ?? '0.00' } : {}),
    status: !data ? 'pending' : excluded ? 'partial' : 'ok',
    statusText: !data
      ? '等待查询'
      : excluded
        ? `${excluded} 条退款待核实`
        : '采购成功且已退款 · 已同步记录',
    error: excluded
      ? '已跳过金额、币种、退款时间或关联信息异常的记录，不按订单金额猜算；缺少完成月份的记录不分摊到任意月份'
      : undefined,
    periodStart: `${month}-01`,
    periodEnd: pstDay(now),
    fetchedAt: data?.fetchedAt,
    orders: item?.orders || 0,
    refundedLines: item?.refundedLines || 0,
  };
}
