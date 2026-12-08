import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateImportMappings, previewResult } from '../src/services/imports.js';

const mapping = (field) => ({ field });
const template = (fields, purchaseChannelId = null) => ({
  mappings: fields.map(mapping),
  purchaseChannelId,
});

test('报错订单号覆盖完整错误和跳过行，按文件区分并去重保留前导零', () => {
  const rows = Array.from({ length: 205 }, (_, i) => ({
    sourceId: 'a',
    sourceName: '同名.xlsx',
    rowNumber: i + 2,
    patch: { orderNumber: `00${i}` },
    action: 'update',
  }));
  const errors = rows.map((row) => ({ sourceId: 'a', row: row.rowNumber }));
  rows.push(
    {
      sourceId: 'b',
      sourceName: '同名.xlsx',
      rowNumber: 2,
      patch: { orderNumber: '正常行' },
      action: 'update',
    },
    { sourceId: 'b', rowNumber: 3, patch: { orderNumber: '000' }, action: 'missing' },
    { sourceId: 'b', rowNumber: 4, patch: { orderNumber: ' 跳过行 ' }, action: 'missing' },
    { sourceId: 'b', rowNumber: 5, patch: { orderNumber: ' ' }, action: 'missing' },
  );
  errors.push({ sourceId: 'b', row: 5 }, { sourceId: 'b', row: 5 });
  const result = previewResult({
    rows,
    errors,
    warnings: [],
    templateSnapshot: { importKind: 'purchase' },
  });
  assert.equal(result.rows.length, 100);
  assert.equal(result.errors.length, 200);
  assert.deepEqual(result.failedOrderNumbers, [
    ...Array.from({ length: 205 }, (_, i) => `00${i}`),
    '跳过行',
  ]);
  assert.equal(result.missingOrderNumberCount, 1);
});

test('历史无来源ID预览只关联唯一文件行，缺失或歧义不误复制', () => {
  const rows = [
    { sourceName: '旧.xlsx', rowNumber: 2, patch: { orderNumber: '00123' }, action: 'update' },
    {
      sourceId: 'a',
      sourceName: '重名.xlsx',
      rowNumber: 3,
      patch: { orderNumber: '不可猜测1' },
      action: 'update',
    },
    {
      sourceId: 'b',
      sourceName: '重名.xlsx',
      rowNumber: 3,
      patch: { orderNumber: '不可猜测2' },
      action: 'update',
    },
  ];
  const result = previewResult({
    rows,
    errors: [
      { sourceName: '旧.xlsx', row: 2 },
      { sourceName: '重名.xlsx', row: 3 },
      { sourceName: '无明细.xlsx', row: 1 },
    ],
    warnings: [],
    templateSnapshot: { importKind: 'purchase' },
  });
  assert.deepEqual(result.failedOrderNumbers, ['00123']);
  assert.equal(result.missingOrderNumberCount, 2);
  const empty = previewResult({
    rows,
    errors: [],
    warnings: [],
    templateSnapshot: { importKind: 'purchase' },
  });
  assert.deepEqual(empty.failedOrderNumbers, []);
  assert.equal(empty.missingOrderNumberCount, 0);
});

test('订单入口拒绝采购字段和采购渠道绑定', () => {
  assert.doesNotThrow(() =>
    validateImportMappings(template(['orderNumber', 'walmartSku']), 'order'),
  );
  assert.throws(
    () => validateImportMappings(template(['orderNumber', 'purchaseNote']), 'order'),
    /不属于订单导入字段/,
  );
  assert.throws(
    () => validateImportMappings(template(['orderNumber'], 1), 'order'),
    /订单导入不能绑定采购渠道/,
  );
});

test('采购入口需要采购字段且拒绝订单业务字段', () => {
  assert.throws(
    () => validateImportMappings(template(['orderNumber', 'purchaseNote']), 'purchase'),
    /采购导入必须映射/,
  );
  assert.doesNotThrow(() =>
    validateImportMappings(
      template(['orderNumber', 'walmartSku', 'shopName', 'purchaseSku', 'purchaseNote']),
      'purchase',
    ),
  );
  assert.throws(
    () => validateImportMappings(template(['orderNumber', 'walmartSku']), 'purchase'),
    /至少需要映射一个采购字段/,
  );
  assert.throws(
    () =>
      validateImportMappings(template(['orderNumber', 'productName', 'purchaseNote']), 'purchase'),
    /不属于采购导入字段/,
  );
});
