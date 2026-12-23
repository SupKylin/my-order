import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildBusinessIssueReportRows,
  classifyBusinessIssueRow,
} from '../src/services/home/business-issue-report.js';

const filters = {
  startDate: '2026-12-01',
  endDate: '2026-12-22',
  start: Date.parse('2026-12-01T00:00:00-08:00'),
  end: Date.parse('2026-12-23T00:00:00-08:00'),
};
const row = (orderNumber, amount, extra = {}) => ({
  order: { orderNumber },
  shopName: '店铺A',
  walmartSku: 'SKU-1',
  productName: '商品',
  orderAmount: amount,
  walmart: {
    orderDate: Date.parse('2026-12-10T00:00:00-08:00'),
    statuses: ['Acknowledged'],
  },
  purchase: { allocatable: '是', purchaseStatus: '采购中', purchaseChannel: ['渠道A'] },
  ...extra,
});

test('问题分析按明细去重统计，并保留交叉组合', () => {
  const report = buildBusinessIssueReportRows(
    [
      row('A', '10.00', {
        purchase: {
          allocatable: '否',
          purchaseStatus: '采购失败',
          unallocatableReason: '价格过高',
          purchaseChannel: ['渠道A'],
        },
        returnInfo: { statuses: ['已退款'] },
        isLoss: true,
      }),
      row('A', '20.00'),
      row('B', '30.00', {
        walmart: { orderDate: Date.parse('2026-12-10T00:00:00-08:00'), statuses: ['Cancelled'] },
      }),
      row('C', '40.00', {
        purchase: { allocatable: '是', purchaseStatus: '采购失败', purchaseChannel: ['渠道B'] },
      }),
    ],
    filters,
  );
  assert.equal(report.summary.商品明细数, 4);
  assert.equal(report.summary.订单数, 3);
  assert.equal(report.summary.订单金额, '100.00');
  assert.equal(report.summary.问题商品明细数, 3);
  assert.equal(report.summary.问题订单数, 3);
  assert.equal(report.categories.find((row) => row.问题分类 === '采购失败').商品明细数, 2);
  assert.equal(
    report.cross.find((row) => row['交叉分类｜平台结果'].startsWith('不可分配')).商品明细数,
    1,
  );
  assert.equal(report.details.length, 3);
  assert.match(report.details[0].平台结果, /已退款/);
  assert.ok(report.causes.some((row) => row.原因维度 === '不可分配原因：价格过高'));
});

test('平台取消和退款可同时识别，正常明细不进入问题订单明细', () => {
  const classified = classifyBusinessIssueRow(
    row('A', '1.00', {
      walmart: { statuses: ['Cancelled'] },
      returnInfo: { lines: [{ status: '已退款' }] },
    }),
  );
  assert.equal(classified.platformKey, '已取消且已退款');
  const report = buildBusinessIssueReportRows([row('N', '1.00')], filters);
  assert.equal(report.details.length, 0);
  assert.equal(report.summary.问题商品明细数, 0);
});
