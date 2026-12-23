import test from 'node:test';
import assert from 'node:assert/strict';
import {
  refundReportWindow,
  financialRefundReports,
  currentReportRefund,
} from '../src/services/home/financial-refunds.js';
import { fetchReconciliation } from '../src/services/home/reconciliation.js';
import { refundReportSummary } from '../../frontend/src/utils/refund-report-summary.js';
const now = Date.parse('2026-12-22T12:00:00-08:00');
const report = (value = '10', start = '2026-10-20', end = '2026-11-02') => ({
  financeFormat: 2,
  start,
  end,
  refunds: [['A', value]],
});
const cache = (reports, extra = {}) => ({
  version: 2,
  status: 'ok',
  fetchedAt: new Date(now).toISOString(),
  availableDates: Object.keys(reports),
  reports,
  ...extra,
});
const store = (data, id = 1) => ({
  id,
  name: `店铺${id}`,
  refundReports: financialRefundReports(data, { now }),
});

test('默认从11月连续12个月，跨年到次年10月，支持改起点及严格校验', () => {
  const period = refundReportWindow(undefined, now);
  assert.equal(period.startMonth, '2026-11');
  assert.equal(period.endMonth, '2027-10');
  assert.equal(period.months.length, 12);
  assert.equal(refundReportWindow('2026-12', now).endMonth, '2027-11');
  assert.equal(
    refundReportWindow(undefined, Date.parse('2027-02-01T12:00:00Z')).startMonth,
    '2026-11',
  );
  for (const invalid of ['2026-13', '2026-10', '2027-01', ['2026-11'], '']) {
    if (invalid === '') continue;
    assert.throws(() => refundReportWindow(invalid, now));
  }
});

test('报表月份归属整份Refund客户退款，含税、冲正抵减，排除佣金代扣税和支付汇总', async () => {
  const rows = [
    {
      'Transaction Type': 'PaymentSummary',
      'Period Start Date': '10/20/2026',
      'Period End Date': '11/02/2026',
      'Total Payable': '999',
    },
    ...[
      ['Product price', '-100'],
      ['Shipping', '-10'],
      ['Product tax', '-5'],
      ['Shipping tax', '-1'],
      ['Product price', '20'],
      ['Commission on product', '15'],
      ['Product tax withheld', '5'],
    ].map(([type, amount], i) => ({
      'Transaction Type': 'Refund',
      'Amount Type': type,
      Amount: amount,
      Currency: 'USD',
      'Customer Order #': 'ORDER-PRIVATE',
      'Transaction Key': `T${i}`,
      'Transaction Posted Timestamp': '10/30/2026',
    })),
  ];
  const result = await fetchReconciliation(
    {
      request: async (path) =>
        path.includes('availableReconFiles')
          ? { availableApReportDates: ['11032026'] }
          : { reportData: rows, totalRecords: rows.length, nextOffset: -1 },
    },
    {},
    new Date(now),
  );
  const finance = financialRefundReports(result, { now });
  assert.equal(finance.reports[0].value, '96.00');
  assert.equal(finance.reports[0].month, '2026-11');
  assert.equal(finance.reports[0].start, '2026-10-20');
  assert.ok(!JSON.stringify(finance).includes('ORDER-PRIVATE'));
  assert.equal(currentReportRefund(finance, now).value, undefined);
});

test('同月两期堆叠，跨店合计、额外第三期保留，冲正净负值不取绝对值', () => {
  const a = store(
    cache({
      11032026: report('10'),
      11172026: report('20', '2026-11-03', '2026-11-16'),
      11282026: report('-3', '2026-11-17', '2026-11-27'),
    }),
  );
  const b = store(
    cache({ 11052026: report('2'), 11192026: report('5', '2026-11-03', '2026-11-16') }),
    2,
  );
  const result = refundReportSummary([a, b], refundReportWindow(undefined, now), '2026-12-22');
  assert.equal(result.months.length, 12);
  assert.equal(result.months[0].value, '34.00');
  assert.deepEqual(
    result.months[0].groups.map((g) => g.value),
    ['12.00', '25.00', '-3.00'],
  );
  assert.equal(result.months[0].groups[2].negative, '-3.00');
  assert.equal(result.value, '34.00');
  assert.equal(result.months[0].details.length, 5);
});

test('缺一期不当零，保留期次位置，真实零退款与未取得及未来区分', () => {
  const data = cache(
    { 11172026: report('0', '2026-11-03', '2026-11-16') },
    { availableDates: ['11032026', '11172026'] },
  );
  const result = refundReportSummary(
    [store(data)],
    refundReportWindow(undefined, now),
    '2026-12-22',
  );
  assert.equal(result.months[0].value, '0.00');
  assert.equal(result.months[0].missing, 1);
  assert.equal(result.months[0].groups[0].value, null);
  assert.equal(result.months[0].groups[1].value, '0.00');
  assert.match(result.months[0].status, /仅汇总/);
  assert.equal(result.months[1].value, null);
  assert.equal(result.months[2].status, '未到报表月份');
  assert.equal(
    refundReportSummary([], refundReportWindow(undefined, now), '2026-12-22').value,
    null,
  );
});

test('目录失败保留并标记历史；错版本、坏金额、重复报表日期和重复账期不重复计入', () => {
  const stale = store(cache({ 11032026: report('10') }, { status: 'error', error: '采集失败' }));
  const data = refundReportSummary([stale], refundReportWindow(undefined, now), '2026-12-22');
  assert.equal(data.value, '10.00');
  assert.equal(data.months[0].staleStores, 1);
  assert.equal(data.months[0].details[0].historical, true);
  assert.deepEqual(financialRefundReports({ version: 1, reports: {} }, { now }).reports, []);
  assert.equal(
    financialRefundReports(cache({ 11032026: report('bad') }), { now }).reports[0].value,
    null,
  );
  const same = report('10');
  assert.equal(
    financialRefundReports(cache({ 11032026: same, '11/03/2026': same }), { now }).reports.length,
    1,
  );
  const conflict = financialRefundReports(cache({ 11032026: same, '11/03/2026': report('20') }), {
    now,
  });
  assert.equal(conflict.reports[0].status, 'invalid');
  const periodConflict = financialRefundReports(cache({ 11032026: same, 11042026: same }), { now });
  assert.ok(periodConflict.reports.every((r) => r.value === null));
});

test('加拿大不回退到美国报表或Returns，当前月份仅来自当月出具财务报表', () => {
  const data = cache({
    12012026: report('10'),
    12152026: report('-2', '2026-11-03', '2026-11-16'),
    11032026: report('900', '2026-10-01', '2026-10-19'),
  });
  const finance = financialRefundReports(data, { now });
  const current = currentReportRefund(finance, now);
  assert.equal(current.value, '8.00');
  assert.equal(current.status, 'ok');
  assert.equal(current.source, 'reconciliation');
  const ca = financialRefundReports(data, { now, marketplace: 'CA' });
  assert.equal(ca.status, 'unavailable');
  assert.equal(currentReportRefund(ca, now).value, undefined);
});
