/** 只汇总当前权限及筛选内的全部店铺，包含表格未显示的分页；退款另用平台快照。 */
export function businessIssueSummary(stores = [], key = 'unallocatable') {
  let cents = 0n,
    availableStores = 0,
    missingStores = 0;
  let totalOrders = 0,
    totalCents = 0n,
    denominatorMissing = 0;
  let orders = 0,
    items = 0,
    missingAmounts = 0;
  for (const store of stores) {
    const metric = store.metrics;
    if (!Number.isSafeInteger(metric?.[`${key}Items`])) {
      missingStores++;
      continue;
    }
    if (
      !Number.isSafeInteger(metric.totalOrders) ||
      metric.periodMissingAmounts !== 0 ||
      !/^\d+\.\d{2}$/.test(String(metric.periodOrderAmount))
    )
      denominatorMissing++;
    totalOrders += metric.totalOrders || 0;
    if (/^\d+\.\d{2}$/.test(String(metric.periodOrderAmount)))
      totalCents += BigInt(metric.periodOrderAmount.replace('.', ''));
    orders += metric[`${key}Orders`];
    items += metric[`${key}Items`];
    missingAmounts += metric[`${key}MissingAmounts`];
    const match = /^(\d+)\.(\d{2})$/.exec(String(metric[`${key}Amount`] ?? ''));
    if (match) {
      cents += BigInt(match[1]) * 100n + BigInt(match[2]);
      availableStores++;
    }
  }
  return {
    value:
      availableStores || !stores.length
        ? `${cents / 100n}.${String(cents % 100n).padStart(2, '0')}`
        : '—',
    orders,
    items,
    missingAmounts,
    missingStores,
    orderShare:
      !missingStores && totalOrders > 0 ? percent(BigInt(orders), BigInt(totalOrders)) : '—',
    amountShare:
      !missingStores && !denominatorMissing && !missingAmounts && totalCents > 0n
        ? percent(cents, totalCents)
        : '—',
    totalOrders,
    denominatorMissing,
    totalAmount:
      !missingStores && !denominatorMissing
        ? `${totalCents / 100n}.${String(totalCents % 100n).padStart(2, '0')}`
        : '—',
  };
}

function percent(numerator, denominator) {
  const basisPoints = (numerator * 10000n + denominator / 2n) / denominator;
  return `${basisPoints / 100n}.${String(basisPoints % 100n).padStart(2, '0')}%`;
}
export const unallocatableSummary = (stores) => businessIssueSummary(stores);
