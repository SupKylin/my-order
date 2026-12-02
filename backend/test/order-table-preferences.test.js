import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateOrderTablePreferences } from '../src/lib/order-table-preferences.js';
import { fields } from '../src/fields.js';
import { orderColumns } from '../../frontend/src/components/orders/orderColumns.js';
import { orderExportColumns } from '../src/lib/order-export-columns.js';
import { orderedColumns } from '../../frontend/src/utils/orderTablePreferences.js';

test('列排序保持固定列、去重并容纳后续新增字段', () => {
  const columns = ['shopName', 'orderNumber', 'orderDate', 'tax', 'newColumn'].map((key) => ({
    key,
  }));
  const preferences = { order: ['tax', 'removed', 'orderNumber', 'tax', 'orderDate'] };
  assert.deepEqual(
    orderedColumns(columns, preferences).map((column) => column.key),
    ['shopName', 'orderNumber', 'tax', 'orderDate', 'newColumn'],
  );
  assert.deepEqual(orderedColumns(columns, null), columns);
});

test('导出前可保存主表全部列，包括显示或隐藏物流状态的旧账号设置', () => {
  const columns = orderColumns(fields);
  const oldOrder = columns.map(({ key }) => key).filter((key) => key !== 'logisticsStatus');
  const exportOrder = orderExportColumns.map(({ key }) => key);
  for (const hidden of [[], ['logisticsStatus']]) {
    const order = orderedColumns(columns, { order: oldOrder }).map(({ key }) => key);
    assert.ok(order.includes('logisticsStatus'));
    const settings = { order, hidden, exportOrder, exportColumns: ['orderNumber'] };
    assert.deepEqual(validateOrderTablePreferences(settings), settings);
  }
});

test('偏好只接受主表已知列，拒绝重复、非法结构和超长输入', () => {
  for (const input of [
    null,
    {},
    [],
    { order: 'tax', hidden: [] },
    { order: ['passwordHash'], hidden: [] },
    { order: ['tax', 'tax'], hidden: [] },
    { order: [], hidden: ['productName'] },
    { order: [], hidden: ['tax', 'tax'] },
    { order: Array(1000).fill('tax'), hidden: [] },
  ])
    assert.throws(() => validateOrderTablePreferences(input));
  assert.deepEqual(
    validateOrderTablePreferences({ order: ['tax', 'orderNumber'], hidden: ['tax'], userId: 9 }),
    { order: ['shopName', 'orderNumber', 'tax'], hidden: ['tax'] },
  );
});

test('订单导出偏好支持保存顺序和字段选择，并拒绝空选、重复或未知字段', () => {
  const allowed = orderExportColumns.map(({ key }) => key);
  assert.deepEqual(
    validateOrderTablePreferences({
      order: [],
      hidden: [],
      exportOrder: ['walmartSku', 'orderNumber'],
      exportColumns: ['walmartSku'],
    }).exportOrder,
    ['walmartSku', 'orderNumber'],
  );
  for (const exportColumns of [[], ['invalidColumn'], ['orderNumber', 'orderNumber']])
    assert.throws(() =>
      validateOrderTablePreferences({
        order: [],
        hidden: [],
        exportColumns,
      }),
    );
  assert.ok(allowed.includes('orderNumber'));
});

test('保存全选导出设置时接受订单列表中的合成物流状态列', () => {
  const allTableColumns = orderColumns(fields).map(({ key }) => key);
  const allExportFields = orderExportColumns.map(({ key }) => key);
  const preferences = validateOrderTablePreferences({
    order: allTableColumns,
    hidden: [],
    exportOrder: allExportFields,
    exportColumns: allExportFields,
  });
  assert.equal(preferences.order.length, allTableColumns.length);
  assert.ok(preferences.order.includes('logisticsStatus'));
  assert.equal(preferences.exportColumns.length, allExportFields.length);
});

test('停用售后列从可选列移除，是否采购售后只读且保留旧列数据定义', () => {
  const columns = orderColumns(fields);
  const flag = columns.find((c) => c.key === 'afterSales');
  assert.equal(flag.label, '是否采购售后');
  assert.equal(flag.readOnly, true);
  for (const key of ['afterSalesScreenshot', 'afterSalesResult', 'afterSalesResultScreenshot']) {
    assert(!columns.some((c) => c.key === key));
    assert(fields.some((f) => f.key === key && f.retired && f.readOnly));
  }
});
