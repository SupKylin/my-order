import { assert } from '../../errors.js';
import { pstDay, amountText, amountUnits } from './statistics.js';
import { RECON_VERSION } from './reconciliation.js';

const units = (value) => {
  assert(
    typeof value !== 'boolean' && /^-?\d+(\.\d{1,20})?$/.test(String(value ?? '')),
    '财务退款金额格式无效',
  );
  return (String(value).startsWith('-') ? -1n : 1n) * amountUnits(String(value).replace(/^-/, ''));
};
const money = (value) =>
  `${value < 0n && amountText(-value) !== '0.00' ? '-' : ''}${amountText(value < 0n ? -value : value)}`;
export function refundReportWindow(startMonth, now = Date.now()) {
  const today = pstDay(now),
    year = Number(today.slice(0, 4));
  const start =
    startMonth || `${Math.max(2026, Number(today.slice(5, 7)) >= 11 ? year : year - 1)}-11`;
  assert(
    typeof start === 'string' &&
      /^\d{4}-(0[1-9]|1[0-2])$/.test(start) &&
      start >= '2026-11' &&
      (!startMonth || start <= today.slice(0, 7)),
    '退款报表起始月须在2026年11月至当前PST月份之间',
  );
  const [y, m] = start.split('-').map(Number);
  const months = Array.from({ length: 12 }, (_, i) =>
    new Date(Date.UTC(y, m - 1 + i, 1)).toISOString().slice(0, 7),
  );
  return {
    startMonth: start,
    endMonth: months.at(-1),
    months,
    source: 'reconciliation',
    currency: 'USD',
  };
}
function reportDate(value) {
  const match = /^(\d{2})\/?(\d{2})\/?(\d{4})$/.exec(String(value));
  if (!match) throw new Error('财务报表日期无效');
  const result = `${match[3]}-${match[1]}-${match[2]}`;
  if (new Date(`${result}T00:00:00Z`).toISOString().slice(0, 10) !== result)
    throw new Error('财务报表日期无效');
  return result;
}
const validDay = (value) =>
  typeof value === 'string' &&
  /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  Number.isFinite(Date.parse(value + 'T00:00:00Z')) &&
  new Date(value + 'T00:00:00Z').toISOString().slice(0, 10) === value;

/** 财务报表中Refund客户款项净额：商品、运费、税；冲正抵减，不含佣金/代扣税等结算调整。 */
export function financialRefundReports(cache, { marketplace = 'US', now = Date.now() } = {}) {
  if (marketplace === 'CA')
    return {
      status: 'unavailable',
      error: '沃尔玛公开财务API目前仅支持美国站；加拿大财报需从卖家中心下载',
      reports: [],
      fetchedAt: null,
    };
  if (!cache || cache.version !== RECON_VERSION)
    return { status: 'pending', error: '等待同步沃尔玛财务报表', reports: [], fetchedAt: null };
  const reports = new Map();
  let invalidDates = false;
  for (const key of new Set([
    ...(cache.availableDates || []),
    ...Object.keys(cache.reports || {}),
  ])) {
    try {
      const date = reportDate(key);
      if (date > pstDay(now)) continue;
      const raw = cache.reports?.[key];
      let entry = {
        date,
        month: date.slice(0, 7),
        status: 'missing',
        value: null,
        error: '报表已出具，尚未完整下载',
      };
      if (raw) {
        try {
          assert(raw.financeFormat === 2 && Array.isArray(raw.refunds), '财务退款缓存需要重新同步');
          assert(validDay(raw.start) && validDay(raw.end) && raw.start <= raw.end, '财务账期无效');
          // 完整报表已在采集时汇总为每订单净退款，仅读取金额，不下发订单号及交易明细。
          const seen = new Set();
          let total = 0n;
          for (const refund of raw.refunds) {
            assert(
              Array.isArray(refund) &&
                refund.length === 2 &&
                typeof refund[0] === 'string' &&
                refund[0] &&
                !seen.has(refund[0]),
              '财务退款汇总重复或格式无效',
            );
            seen.add(refund[0]);
            total += units(refund[1]);
          }
          entry = {
            ...entry,
            start: raw.start,
            end: raw.end,
            status: 'ok',
            value: money(total),
            error: null,
          };
        } catch (error) {
          entry = { ...entry, status: 'invalid', error: error.message };
        }
      }
      const previous = reports.get(date);
      if (!previous || previous.status === 'missing') reports.set(date, entry);
      else if (entry.status !== 'missing' && JSON.stringify(previous) !== JSON.stringify(entry))
        reports.set(date, {
          ...entry,
          status: 'invalid',
          value: null,
          error: '同一报表日期存在冲突，需重新核对',
        });
    } catch {
      invalidDates = true;
    }
  }
  // 多个不同日期报表覆盖完全相同账期时，不猜测是重发还是补充报表，阻止重复计入。
  const periods = new Map();
  for (const entry of reports.values()) {
    if (entry.status !== 'ok') continue;
    const key = `${entry.start}/${entry.end}`;
    const old = periods.get(key);
    if (old) {
      for (const value of [old, entry])
        reports.set(value.date, {
          ...value,
          status: 'invalid',
          value: null,
          error: '同一账期存在多份报表，请核对是否重发，暂不重复累计',
        });
    } else periods.set(key, entry);
  }
  return {
    status: cache.status === 'ok' && !invalidDates ? 'ok' : 'error',
    error: invalidDates
      ? '财务报表目录含无效日期'
      : cache.status === 'ok'
        ? null
        : cache.error || '财务报表更新失败',
    fetchedAt: cache.fetchedAt || null,
    reports: [...reports.values()].sort((a, b) => a.date.localeCompare(b.date)),
  };
}
export function currentReportRefund(finance, now = Date.now()) {
  const month = pstDay(now).slice(0, 7);
  const entries = finance.reports.filter((r) => r.month === month && r.status !== 'superseded');
  const valid = entries.filter((r) => r.status === 'ok');
  const ready = finance.status === 'ok' && entries.length >= 2 && valid.length === entries.length;
  return {
    source: 'reconciliation',
    currency: 'USD',
    reportMonth: month,
    status: ready
      ? 'ok'
      : valid.length
        ? 'partial'
        : finance.status === 'unavailable'
          ? 'unavailable'
          : finance.status === 'error'
            ? 'error'
            : 'pending',
    ...(valid.length ? { value: money(valid.reduce((sum, r) => sum + units(r.value), 0n)) } : {}),
    statusText: ready
      ? undefined
      : valid.length
        ? `已取得 ${valid.length} 期 · 仅汇总已取得报表`
        : '当月财务退款报表暂不可用',
    error: ready ? undefined : finance.error || '未取得的账期不按0处理；金额按报表出具月份归集',
    fetchedAt: finance.fetchedAt,
    reportUpdatedAt: valid.at(-1)?.date,
    reportCount: valid.length,
  };
}
