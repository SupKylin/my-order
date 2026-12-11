import { shippingDeadline } from './shippingWarning.js';
import { purchaseWarning } from './purchaseWarning.js';

const HOUR = 3600000;
const PURCHASE_STEP = HOUR / 10;

/** 下一次可见预警变化：颜色/整小时、待填单号0.1小时、定制提醒及分配汇总到期。 */
export function nextOrderWarningTime(rows, dates, summary, now) {
  let next = Infinity;
  const consider = (time) => {
    if (Number.isFinite(time) && time > now) next = Math.min(next, time);
  };
  for (const { date } of dates) {
    const deadline = shippingDeadline(date);
    if (!deadline) continue;
    consider(deadline - 48 * HOUR);
    consider(deadline - 24 * HOUR);
    consider(deadline + 1);
  }
  for (const row of rows) {
    if (row.platformOrderStatus === '已确认') {
      const deadline = shippingDeadline(row.platformShipDate);
      if (deadline) {
        const remaining = deadline - now;
        if (remaining > 48 * HOUR) consider(deadline - 48 * HOUR);
        else if (remaining > 0) consider(deadline - (Math.ceil(remaining / HOUR) - 1) * HOUR);
        else if (remaining === 0) consider(deadline + 1);
      }
    }
    if (purchaseWarning(row, now)) {
      const confirmed = Date.parse(row.purchaseConfirmedAt);
      if (Number.isFinite(confirmed)) {
        const steps = Math.floor(Math.max(0, now - confirmed) / PURCHASE_STEP) + 1;
        consider(confirmed + steps * PURCHASE_STEP);
      }
    }
    consider(row.customTracking?.upcoming?.at);
  }
  consider(Date.parse(summary?.expiresAt));
  return next === Infinity ? null : next;
}
