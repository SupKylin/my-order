import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createCanadaPurchaseRefunds,
  canadaPurchaseRefundMetric,
} from '../src/services/home/canada-purchase-refunds.js';
import { canadaRefundSummary } from '../../frontend/src/utils/refund-report-summary.js';
const now = Date.parse('2026-12-22T12:00:00-08:00');
const success = ['采购成功（未出跟踪号）', '采购成功（已出跟踪号）', '采购成功（已发货无单号）'];
const refund = (id, amount = '10.25', extra = {}) => ({
  returnOrderId: id,
  lineNumber: '1',
  purchaseOrderId: 'PO',
  sku: 'SKU',
  status: '已退款',
  amount,
  currency: 'CAD',
  completedAt: '2026-12-03T12:00:00Z',
  ...extra,
});
const row = (status, lines, order = 'ORDER') => ({
  order: { orderNumber: order },
  orderAmount: '999',
  purchase: { purchaseStatus: status },
  returnInfo: { fetchedAt: '2026-12-22T10:00:00Z', statuses: ['已退款'], lines },
});

test('三种采购成功任选其一且同一明细已退款，其他组合一律不累计', () => {
  const stats = createCanadaPurchaseRefunds(now);
  const statuses = ['申请中', '退款处理中', '已退款', '已取消', '状态待核实'];
  let id = 0;
  for (const purchase of [...success, '采购中', '采购失败', '采购成功（砍单）', '采购成功', null])
    for (const status of statuses)
      stats.add(row(purchase, [refund(`R${++id}`, '10.25', { status })]));
  const data = stats.result();
  assert.equal(data.months[0].value, '30.75');
  assert.equal(data.months[0].refundedLines, 3);
  assert.equal(data.months[0].orders, 1);
  assert.equal(canadaPurchaseRefundMetric(data, now).value, '30.75');
});

test('实际退款金额独立于订单金额、采购退款、数量；混合退款只计已完成部分', () => {
  const stats = createCanadaPurchaseRefunds(now);
  const data = row('采购成功 (已出跟踪号)', [
    refund('R1', '0.10', { refundedQuantity: 3 }),
    refund('R2', '0.20'),
    refund('R3', '80', { status: '退款处理中' }),
    refund('R4', '0'),
  ]);
  data.purchaseAfterSale = { purchaseRefundAmount: '500' };
  stats.add(data);
  assert.equal(stats.result().months[0].value, '0.30');
  assert.equal(stats.result().months[0].refundedLines, 3);
  stats.add(data);
  assert.equal(stats.result().months[0].value, '0.30');
  assert.deepEqual(stats.result(), stats.result());
});

test('按PST退款完成月，不跟下单日期，未来/缺时间不猜测分月', () => {
  const stats = createCanadaPurchaseRefunds(now);
  stats.add(
    row(success[0], [
      refund('R1', '1', { completedAt: '2026-12-01T07:59:59Z' }),
      refund('R2', '2', { completedAt: '2026-12-01T08:00:00Z' }),
      refund('R3', '50', { completedAt: null }),
      refund('R4', '60', { completedAt: '2027-01-01T00:00:00Z' }),
    ]),
  );
  const data = stats.result();
  assert.deepEqual(
    data.months.map((m) => [m.month, m.value]),
    [
      ['2026-11', '1.00'],
      ['2026-12', '2.00'],
    ],
  );
  assert.equal(data.unknownMonthLines, 2);
  assert.equal(canadaPurchaseRefundMetric(data, now).status, 'partial');
});

test('缺失/负数/币种错误/身份缺失和冲突重复退款排除并提示，不冒充零', () => {
  const stats = createCanadaPurchaseRefunds(now);
  const list = [
    refund('missing', null),
    refund('negative', '-2'),
    refund('currency', '5', { currency: 'USD' }),
    refund(null, '10'),
    refund('conflict', '8'),
  ];
  stats.add(row(success[0], list));
  stats.add(row(success[0], [refund('conflict', '9')]));
  const data = stats.result();
  assert.equal(data.months[0].value, null);
  assert.equal(data.months[0].excludedLines, 4);
  assert.equal(data.unknownMonthLines, 1);
  const current = canadaPurchaseRefundMetric(data, now);
  assert.equal(current.value, undefined);
  assert.equal(current.status, 'partial');
});

test('跨店和跨页月汇总，真实零/未来/未知区分，加拿大不产生两期报表', () => {
  const stats = createCanadaPurchaseRefunds(now);
  stats.add(row(success[0], [refund('R1', '2')]));
  const shops = Array.from({ length: 26 }, (_, i) => ({
    id: i,
    name: `CA${i}`,
    canadaRefunds: stats.result(),
  }));
  const period = { months: ['2026-11', '2026-12', '2027-01'] };
  const data = canadaRefundSummary(shops, period, '2026-12-22');
  assert.equal(data.value, '52.00');
  assert.equal(data.recordCount, 26);
  assert.equal(data.months[0].value, '0.00');
  assert.equal(data.months[1].groups.length, 1);
  assert.equal(data.months[2].value, null);
  assert.equal(canadaRefundSummary([{}], period, '2026-12-22').value, null);
  assert.equal(canadaRefundSummary([], period, '2026-12-22').value, null);
});
