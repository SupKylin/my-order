import { fields } from '../fields.js';
import { assert } from '../errors.js';

/** 订单明细导出可选列；顺序即工作簿列顺序。 */
export const orderExportColumns = [
  ...fields.flatMap(({ key, label }) => [
    { key, header: label },
    ...(key === 'platformOrderStatus' ? [{ key: 'returnStatuses', header: '退货退款状态' }] : []),
    ...(key === 'purchaseStatus' ? [{ key: 'purchaseConfirmedAt', header: '采购成功时间' }] : []),
    ...(key === 'allocatable' ? [{ key: 'reviewStatus', header: '审核状态' }] : []),
    ...(key === 'purchaseChannel'
      ? [
          { key: 'purchaseAssignedAt', header: '采购分配时间' },
          { key: 'supplierAssignmentStatus', header: '分配供应商状态' },
        ]
      : []),
  ]),
  { key: 'assigneeName', header: '采购人员' },
  { key: 'addressRisk', header: '风险地址标记' },
  { key: 'addressRiskNote', header: '风险地址备注' },
];

const columnsByKey = new Map(orderExportColumns.map((column) => [column.key, column]));

export function selectOrderExportColumns(keys) {
  if (keys === undefined || keys === null) return orderExportColumns;
  assert(
    Array.isArray(keys) &&
      keys.length > 0 &&
      keys.length <= orderExportColumns.length &&
      keys.every((key) => typeof key === 'string' && columnsByKey.has(key)) &&
      new Set(keys).size === keys.length,
    '导出字段至少选择一项且不能包含无效或重复字段',
  );
  return keys.map((key) => columnsByKey.get(key));
}
