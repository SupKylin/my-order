import test from 'node:test';
import assert from 'node:assert/strict';
import { createStatistics } from '../src/services/home/statistics.js';
import {
  unallocatableSummary,
  businessIssueSummary,
} from '../../frontend/src/utils/business-issue-summary.js';
import { settlementSummary } from '../../frontend/src/utils/settlement-summary.js';

const now = Date.parse('2026-12-22T12:00:00-08:00');
const range = {
  start: Date.parse('2026-12-01T00:00:00-08:00'),
  end: Date.parse('2026-12-22T00:00:00-08:00'),
};
const row = (order, amount, allocatable = '否', extra = {}) => ({
  order: { orderNumber: order },
  orderAmount: amount,
  walmart: { orderDate: Date.parse('2026-12-10T00:00:00-08:00'), statuses: ['Acknowledged'] },
  purchase: { allocatable },
  ...extra,
});

test('不可分配只累计标记明细、跨SKU订单去重，含取消/关闭但不推断未分配或采购失败', () => {
  const stats = createStatistics(now, range);
  stats.add(row('A', '10.10'));
  stats.add(row('A', '20.20'));
  stats.add(row('A', '100', '是'));
  stats.add(
    row('B', '5', '否', {
      walmart: { orderDate: range.start, statuses: ['Cancelled'] },
      isManuallyClosed: true,
    }),
  );
  stats.add(
    row('C', '80', null, { purchase: { reviewStatus: '不可分配', purchaseStatus: '采购失败' } }),
  );
  stats.add(row('D', '90', '是', { purchase: { allocatable: '是', purchaseStatus: '采购失败' } }));
  const result = stats.result();
  assert.equal(result.unallocatableAmount, '35.30');
  assert.equal(result.unallocatableItems, 3);
  assert.equal(result.unallocatableOrders, 2);
  assert.equal(result.totalSales, '300.30');
});

test('金额缺失不冒充零，全缺时不可用，无问题订单时为零', () => {
  const stats = createStatistics(now, range);
  stats.add(row('A', null));
  assert.equal(stats.result().unallocatableAmount, null);
  assert.equal(stats.result().unallocatableMissingAmounts, 1);
  stats.add(row('B', '0'));
  assert.equal(stats.result().unallocatableAmount, '0.00');
  stats.add(row('C', '0.10'));
  stats.add(row('D', '0.20'));
  assert.equal(stats.result().unallocatableAmount, '0.30');
  assert.equal(stats.result().unallocatableItems, 4);
  assert.equal(createStatistics(now, range).result().unallocatableAmount, '0.00');
});

test('不可分配按PST订单时间筛选，缺时间、范围外及未来不计入', () => {
  const stats = createStatistics(now, range);
  for (const [time, amount] of [
    [range.start, '1'],
    [range.start - 1, '50'],
    [range.end - 1, '2'],
    [range.end, '50'],
    [now + 1, '50'],
  ])
    stats.add(
      row(String(time), amount, '否', { walmart: { orderDate: time, statuses: ['Acknowledged'] } }),
    );
  stats.add(row('missing', '50', '否', { walmart: {} }));
  assert.equal(stats.result().unallocatableAmount, '3.00');
  assert.equal(stats.result().unallocatableOrders, 2);
  assert.equal(stats.result().missingOrderTime, 1);
});

test('全店跨页精确汇总，区分金额缺失与缺统计，退款独立不相减或相加', () => {
  const stores = Array.from({ length: 26 }, (_, i) => {
    const stats = createStatistics(now, range);
    stats.add(row('SAME-ORDER', '0.10'));
    return {
      id: i,
      snapshotDate: '2026-12-22',
      metrics: stats.result(),
      remote: { monthlyRefund: { value: '5.00', status: 'ok' } },
    };
  });
  assert.deepEqual(unallocatableSummary(stores), {
    value: '2.60',
    orders: 26,
    items: 26,
    missingAmounts: 0,
    missingStores: 0,
    orderShare: '100.00%',
    amountShare: '100.00%',
    totalOrders: 26,
    totalAmount: '2.60',
    denominatorMissing: 0,
  });
  assert.equal(settlementSummary(stores, '2026-12-22', 'monthlyRefund').value, '130.00');
  const unknown = createStatistics(now, range);
  unknown.add(row('X', null));
  assert.equal(unallocatableSummary([{ metrics: unknown.result() }]).value, '—');
  const combined = unallocatableSummary([...stores, { metrics: unknown.result() }, {}]);
  assert.equal(combined.value, '2.60');
  assert.equal(combined.missingAmounts, 1);
  assert.equal(combined.missingStores, 1);
  assert.equal(unallocatableSummary([{}]).value, '—');
  assert.equal(unallocatableSummary([]).value, '0.00');
});

test('采购失败、取消、亏损标记按各自字段独立计数，重叠订单不相加为总损失', () => {
  const stats = createStatistics(now, range);
  stats.add(
    row('A', '10', '否', {
      isLoss: true,
      purchase: { allocatable: '否', purchaseStatus: '采购失败' },
      walmart: { orderDate: range.start, statuses: ['Cancelled'] },
    }),
  );
  stats.add(row('A', '30', '是'));
  stats.add(row('B', '60', '是'));
  const m = stats.result();
  assert.equal(m.periodOrderAmount, '100.00');
  assert.equal(m.totalSales, '90.00');
  for (const key of ['unallocatable', 'purchaseFailed', 'platformCancelled', 'lossMarked']) {
    assert.equal(m[`${key}Amount`], '10.00');
    const summary = businessIssueSummary([{ metrics: m }], key);
    assert.equal(summary.orderShare, '50.00%');
    assert.equal(summary.amountShare, '10.00%');
    assert.equal(summary.orders, 1);
  }
});

test('跨店汇总用总分子除总分母，不平均百分比；零分母和缺金额不伪造占比', () => {
  const a = createStatistics(now, range),
    b = createStatistics(now, range);
  a.add(row('same', '10'));
  b.add(row('same', '10'));
  b.add(row('B', '80', '是'));
  const result = businessIssueSummary([{ metrics: a.result() }, { metrics: b.result() }]);
  assert.equal(result.orderShare, '66.67%');
  assert.equal(result.amountShare, '20.00%');
  b.add(row('C', null, '是'));
  const missing = businessIssueSummary([{ metrics: b.result() }]);
  assert.equal(missing.orderShare, '33.33%');
  assert.equal(missing.amountShare, '—');
  const zero = createStatistics(now, range);
  zero.add(row('Z', '0'));
  assert.equal(businessIssueSummary([{ metrics: zero.result() }]).orderShare, '100.00%');
  assert.equal(businessIssueSummary([{ metrics: zero.result() }]).amountShare, '—');
  assert.equal(businessIssueSummary([]).orderShare, '—');
});
