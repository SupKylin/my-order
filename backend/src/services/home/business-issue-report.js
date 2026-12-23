import ExcelJS from 'exceljs';
import { Op } from 'sequelize';
import { assert } from '../../errors.js';
import { allowedStoreNames, storeScope } from '../../permissions.js';
import { Order, OrderItem, Purchase, Store } from '../../models.js';
import { WALMART_ORDER_START_MS } from '../walmart/order-range.js';
import { homeFilters } from './filters.js';
import { amountText, amountUnits, pstDay } from './statistics.js';
import { walmartMarket } from '../../lib/walmart-market.js';

const ISSUE_LABELS = {
  unallocatable: '不可分配',
  purchaseFailed: '采购失败',
  lossMarked: '人工标记亏损',
};

function amount(value) {
  if (value == null || String(value).trim() === '') return null;
  try {
    return amountUnits(value);
  } catch {
    return null;
  }
}

export function classifyBusinessIssueRow(row) {
  const statuses = Array.isArray(row.walmart?.statuses) ? row.walmart.statuses : [];
  const cancelled = statuses.length > 0 && statuses.every((status) => status === 'Cancelled');
  const refunded =
    row.returnInfo?.statuses?.includes('已退款') ||
    row.returnInfo?.lines?.some((line) => line.status === '已退款') ||
    statuses.includes('Refunded');
  const issues = [];
  if (row.purchase?.allocatable === '否') issues.push(ISSUE_LABELS.unallocatable);
  if (row.purchase?.purchaseStatus === '采购失败') issues.push(ISSUE_LABELS.purchaseFailed);
  if (row.isLoss === true) issues.push(ISSUE_LABELS.lossMarked);
  return {
    issues,
    issueKey: issues.length ? issues.join(' + ') : '无业务问题',
    platformKey:
      cancelled && refunded
        ? '已取消且已退款'
        : cancelled
          ? '已取消'
          : refunded
            ? '已退款'
            : '未取消/未退款',
    cancelled,
    refunded,
  };
}

function rowDate(row) {
  const time = Number(row.walmart?.orderDate);
  return Number.isFinite(time) ? time : null;
}

function addGroup(map, key, row, rowAmount) {
  let group = map.get(key);
  if (!group) {
    group = { items: 0, orders: new Set(), amount: 0n, missingAmounts: 0 };
    map.set(key, group);
  }
  group.items++;
  group.orders.add(row.order.orderNumber);
  if (rowAmount == null) group.missingAmounts++;
  else group.amount += rowAmount;
}

function groupRows(map, labelKey = '维度') {
  return [...map.entries()]
    .map(([key, group]) => ({
      [labelKey]: key,
      商品明细数: group.items,
      订单数: group.orders.size,
      涉及订单金额:
        group.items && group.missingAmounts === group.items ? '—' : amountText(group.amount),
      金额缺失明细数: group.missingAmounts,
    }))
    .sort((a, b) => b.商品明细数 - a.商品明细数 || b.订单数 - a.订单数);
}

function percent(numerator, denominator) {
  if (!denominator) return '—';
  const basisPoints = (numerator * 10000n + denominator / 2n) / denominator;
  return `${basisPoints / 100n}.${String(basisPoints % 100n).padStart(2, '0')}%`;
}

export function buildBusinessIssueReportRows(rows, filters) {
  const summary = {
    totalItems: 0,
    totalOrders: new Set(),
    totalAmount: 0n,
    missingAmounts: 0,
    issueRows: 0,
    issueOrders: new Set(),
    issueAmount: 0n,
    issueMissingAmounts: 0,
  };
  const categories = new Map();
  const cross = new Map();
  const causes = new Map();
  const detailRows = [];
  for (const row of rows) {
    const time = rowDate(row);
    if (
      time == null ||
      time < WALMART_ORDER_START_MS ||
      time < filters.start ||
      time >= filters.end
    )
      continue;
    const classified = classifyBusinessIssueRow(row);
    const rowAmount = amount(row.orderAmount);
    summary.totalItems++;
    summary.totalOrders.add(row.order.orderNumber);
    if (rowAmount == null) summary.missingAmounts++;
    else summary.totalAmount += rowAmount;
    const hasProblem = classified.issues.length > 0 || classified.cancelled || classified.refunded;
    if (hasProblem) {
      summary.issueRows++;
      summary.issueOrders.add(row.order.orderNumber);
      if (rowAmount == null) summary.issueMissingAmounts++;
      else summary.issueAmount += rowAmount;
    }
    for (const issue of classified.issues) {
      const key = Object.entries(ISSUE_LABELS).find(([, label]) => label === issue)?.[0];
      addGroup(categories, issue, row, rowAmount);
      if (key === 'unallocatable')
        addGroup(
          causes,
          `不可分配原因：${row.purchase?.unallocatableReason || '未填写'}`,
          row,
          rowAmount,
        );
      if (key === 'purchaseFailed') {
        addGroup(
          causes,
          `采购失败渠道：${(row.purchase?.purchaseChannel || []).join('、') || '未分配'}`,
          row,
          rowAmount,
        );
        addGroup(
          causes,
          `采购失败平台：${row.purchase?.purchasePlatform || '未填写'}`,
          row,
          rowAmount,
        );
        addGroup(
          causes,
          `采购失败发货模式：${row.purchase?.shippingMode || '未填写'}`,
          row,
          rowAmount,
        );
        addGroup(
          causes,
          `采购失败商品SKU：${row.walmartSku || row.sku || '未填写'}`,
          row,
          rowAmount,
        );
      }
    }
    addGroup(cross, `${classified.issueKey}｜${classified.platformKey}`, row, rowAmount);
    if (hasProblem) {
      detailRows.push({
        店铺: row.shopName || '',
        订单号: row.order.orderNumber,
        WalmartSku: row.walmartSku || row.sku || '',
        商品名称: row.productName || '',
        出单日期: pstDay(time),
        订单金额: row.orderAmount == null ? '' : String(row.orderAmount),
        业务问题: classified.issueKey,
        平台结果: classified.platformKey,
        采购状态: row.purchase?.purchaseStatus || '',
        是否可分配: row.purchase?.allocatable || '',
        不可分配原因: row.purchase?.unallocatableReason || '',
        采购渠道: (row.purchase?.purchaseChannel || []).join('、'),
        采购平台: row.purchase?.purchasePlatform || '',
        发货模式: row.purchase?.shippingMode || '',
        人工亏损: row.isLoss ? '是' : '否',
      });
    }
  }
  const totalItems = summary.totalItems;
  const totalOrders = summary.totalOrders.size;
  const categoryRows = [...categories.entries()].map(([name, group]) => ({
    问题分类: name,
    商品明细数: group.items,
    订单数: group.orders.size,
    涉及订单金额: amountText(group.amount),
    订单占比: percent(BigInt(group.orders.size), BigInt(totalOrders)),
    金额占比:
      group.missingAmounts || summary.missingAmounts
        ? '—'
        : percent(group.amount, summary.totalAmount),
    金额缺失明细数: group.missingAmounts,
  }));
  return {
    filters: { startDate: filters.startDate, endDate: filters.endDate },
    summary: {
      商品明细数: totalItems,
      订单数: totalOrders,
      订单金额:
        totalItems && summary.missingAmounts === totalItems ? '—' : amountText(summary.totalAmount),
      金额缺失明细数: summary.missingAmounts,
      问题商品明细数: summary.issueRows,
      问题订单数: summary.issueOrders.size,
      问题涉及金额:
        summary.issueRows && summary.issueMissingAmounts === summary.issueRows
          ? '—'
          : amountText(summary.issueAmount),
      问题金额缺失明细数: summary.issueMissingAmounts,
    },
    categories: categoryRows,
    cross: groupRows(cross, '交叉分类｜平台结果'),
    causes: groupRows(causes, '原因维度'),
    details: detailRows,
  };
}

async function readRows(user, filters) {
  const names = await allowedStoreNames(user);
  const permitted = await Store.findAll({
    where: { [Op.and]: [storeScope(user), { marketplace: filters.marketplace }] },
    attributes: ['id', 'systemStoreName', 'ownerId'],
  });
  const selected = permitted.filter(
    (store) =>
      (!filters.ownerId || store.ownerId === filters.ownerId) &&
      (!filters.storeIds.length || filters.storeIds.includes(store.id)) &&
      (!names || names.has(store.systemStoreName)),
  );
  const shopNames = selected.map((store) => store.systemStoreName);
  if (!shopNames.length) return { rows: [], stores: selected };
  const rows = [];
  let cursor = 0;
  for (;;) {
    const batch = await OrderItem.findAll({
      attributes: [
        'id',
        'shopName',
        'sku',
        'walmartSku',
        'productName',
        'walmart',
        'returnInfo',
        'orderAmount',
        'isLoss',
        'orderStatus',
      ],
      where: { shopName: { [Op.in]: shopNames }, id: { [Op.gt]: cursor } },
      include: [
        { model: Order, as: 'order', attributes: ['orderNumber'], required: true },
        {
          model: Purchase,
          as: 'purchase',
          required: false,
          attributes: [
            'allocatable',
            'unallocatableReason',
            'purchaseStatus',
            'purchaseChannel',
            'purchasePlatform',
            'shippingMode',
          ],
        },
      ],
      order: [['id', 'ASC']],
      limit: 500,
    });
    rows.push(...batch.map((row) => row.toJSON()));
    if (batch.length < 500) break;
    cursor = batch.at(-1).id;
  }
  return { rows, stores: selected };
}

function addSheet(workbook, name, rows) {
  const sheet = workbook.addWorksheet(name);
  if (!rows.length) return sheet;
  const headers = Object.keys(rows[0]);
  sheet.addRow(headers);
  for (const row of rows) sheet.addRow(headers.map((header) => row[header] ?? ''));
  sheet.getRow(1).font = { bold: true };
  sheet.views = [{ state: 'frozen', ySplit: 1 }];
  sheet.autoFilter = {
    from: 'A1',
    to: `${String.fromCharCode(64 + Math.min(headers.length, 26))}1`,
  };
  for (const column of sheet.columns) column.width = 18;
  return sheet;
}

export async function buildBusinessIssueReport(query, user) {
  const marketplace = walmartMarket({ marketplace: query.marketplace || 'US' });
  const filters = homeFilters({ ...query, scope: 'summary', marketplace }, Date.now());
  const { rows, stores } = await readRows(user, { ...filters, marketplace });
  const report = buildBusinessIssueReportRows(rows, filters);
  const workbook = new ExcelJS.Workbook();
  workbook.creator = '订单协作台';
  const summaryRows = [
    { 项目: '统计开始日期（PST）', 数值: report.filters.startDate },
    { 项目: '统计结束日期（PST）', 数值: report.filters.endDate },
    { 项目: '统计店铺数', 数值: stores.length },
    ...Object.entries(report.summary).map(([项目, 数值]) => ({ 项目, 数值 })),
  ];
  addSheet(workbook, '分析摘要', summaryRows);
  addSheet(workbook, '问题分类', report.categories);
  addSheet(workbook, '交叉分析', report.cross);
  addSheet(workbook, '原因分析', report.causes);
  addSheet(workbook, '问题订单明细', report.details);
  const buffer = await workbook.xlsx.writeBuffer();
  return {
    buffer,
    filename: `业务问题分析报告_${report.filters.startDate}_${report.filters.endDate}.xlsx`,
    report,
  };
}
