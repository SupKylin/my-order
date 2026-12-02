export function elapsedHours(start, now = Date.now()) {
  if (!start) return null;
  const time = new Date(start).getTime();
  if (!Number.isFinite(time)) return null;
  return Math.max(0, Math.floor((now - time) / 3600000));
}

export function afterSaleWait(ticket, now = Date.now()) {
  if (ticket?.status !== 'open') return null;
  const hours = elapsedHours(ticket.processingStartedAt || ticket.createdAt, now);
  const threshold = [48, 36, 24, 12].find((value) => hours !== null && hours >= value);
  return threshold
    ? { text: `已超${threshold}小时`, type: threshold >= 24 ? 'danger' : 'warning' }
    : null;
}

export function purchasingWait(row, now = Date.now()) {
  if (String(row?.purchaseStatus || '').trim() !== '采购中') return '';
  const hours = elapsedHours(row.purchaseStartedAt, now);
  return hours === null ? '采购中 · 起始时间未记录' : `采购中 · 已等待${hours}小时`;
}
