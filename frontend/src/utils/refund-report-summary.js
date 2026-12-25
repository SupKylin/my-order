const cents = (value) => {
  const match = /^(-?)(\d+)\.(\d{2})$/.exec(String(value ?? ''));
  return match ? (match[1] ? -1n : 1n) * (BigInt(match[2]) * 100n + BigInt(match[3])) : null;
};
const money = (value) =>
  `${value < 0n ? '-' : ''}${(value < 0n ? -value : value) / 100n}.${String((value < 0n ? -value : value) % 100n).padStart(2, '0')}`;
const labels = ['第1期', '第2期', '其他期'];

export function refundReportSummary(stores = [], period, today = '') {
  let windowTotal = 0n,
    validReports = 0;
  const months = (period?.months || []).map((month) => {
    const groups = labels.map((label) => ({ label, positive: 0n, negative: 0n, count: 0 }));
    let total = 0n,
      available = 0,
      missing = 0,
      staleStores = 0,
      fewerThanTwo = 0;
    const details = [];
    for (const store of stores) {
      const finance = store.refundReports;
      if (finance?.status !== 'ok') staleStores++;
      const entries = (finance?.reports || [])
        .filter((r) => r.month === month && r.status !== 'superseded')
        .sort((a, b) => a.date.localeCompare(b.date));
      if (entries.filter((entry) => entry.status === 'ok').length < 2) fewerThanTwo++;
      entries.forEach((entry, i) => {
        const value = entry.status === 'ok' ? cents(entry.value) : null;
        const phase = Math.min(i, 2);
        details.push({
          ...entry,
          storeId: store.id,
          storeName: store.name,
          phase: labels[phase],
          fetchedAt: finance.fetchedAt,
          historical: finance.status !== 'ok',
        });
        if (value == null) {
          missing++;
          return;
        }
        available++;
        groups[phase].count++;
        if (value >= 0n) groups[phase].positive += value;
        else groups[phase].negative += value;
        total += value;
      });
    }
    windowTotal += total;
    validReports += available;
    const future = month > today.slice(0, 7);
    return {
      month,
      value: available ? money(total) : null,
      available,
      missing,
      staleStores,
      fewerThanTwo,
      status:
        future && !available
          ? '未到报表月份'
          : !stores.length
            ? '无符合条件的店铺'
            : !available
              ? '未取得报表'
              : missing || staleStores || fewerThanTwo
                ? '仅汇总已取得报表'
                : '已取得各店至少两期报表',
      groups: groups.map((group) => ({
        ...group,
        positive: money(group.positive),
        negative: money(group.negative),
        value: group.count ? money(group.positive + group.negative) : null,
      })),
      details,
    };
  });
  return {
    months,
    value: validReports ? money(windowTotal) : null,
    reportCount: validReports,
    storeCount: stores.length,
  };
}

/** 加拿大按已同步退款完成月统计，不伪装成每月两期财务报表。 */
export function canadaRefundSummary(stores = [], period, today = '') {
  let windowTotal = 0n,
    knownMonths = 0,
    recordCount = 0;
  const months = (period?.months || []).map((month) => {
    let total = 0n,
      known = 0,
      excluded = 0,
      missingStores = 0,
      refundedLines = 0;
    const details = [];
    const future = month > today.slice(0, 7);
    for (const store of stores) {
      const data = store.canadaRefunds;
      const entry = data?.months?.find((row) => row.month === month);
      const issues = (entry?.excludedLines || 0) + (data?.unknownMonthLines || 0);
      const value =
        future || !data
          ? null
          : entry?.value == null && issues
            ? null
            : cents(entry?.value ?? '0.00');
      if (!data) missingStores++;
      excluded += issues;
      refundedLines += entry?.refundedLines || 0;
      if (value != null) {
        known++;
        total += value;
      }
      details.push({
        storeId: store.id,
        storeName: store.name,
        month,
        value: value == null ? null : money(value),
        orders: entry?.orders || 0,
        refundedLines: entry?.refundedLines || 0,
        fetchedAt: data?.fetchedAt,
        error: !data ? '未取得统计' : issues ? `${issues}条记录待核实（含完成月份不明）` : null,
        status: future ? '未来月份' : '采购成功且已退款 · 已同步记录',
      });
    }
    if (known) {
      windowTotal += total;
      knownMonths++;
    }
    recordCount += refundedLines;
    return {
      month,
      value: known ? money(total) : null,
      available: refundedLines,
      missing: excluded,
      staleStores: missingStores,
      fewerThanTwo: 0,
      status: future
        ? '未来月份'
        : !stores.length
          ? '无符合条件的店铺'
          : missingStores || excluded
            ? '部分数据待核实'
            : '按已同步符合条件的退款统计',
      groups: [
        {
          label: '采购成功且已退款',
          positive: money(total),
          negative: '0.00',
          count: refundedLines,
          value: known ? money(total) : null,
        },
      ],
      details,
    };
  });
  return {
    months,
    value: knownMonths ? money(windowTotal) : null,
    reportCount: 0,
    recordCount,
    storeCount: stores.length,
  };
}
