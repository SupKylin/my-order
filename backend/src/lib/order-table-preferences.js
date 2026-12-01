import { fields } from '../fields.js';
import { assert } from '../errors.js';
import { orderExportColumns } from './order-export-columns.js';

const columnKeys = new Set([
  ...fields
    .filter((field) => ['order', 'purchase'].includes(field.group))
    .map((field) => field.key),
  'purchaseConfirmedAt',
  'quantity',
  'purchaseAssignedAt',
  'logisticsStatus',
  'reviewStatus',
  'supplierAssignmentStatus',
  'storeOwner',
  'returnStatuses',
]);
const fixedKeys = ['shopName', 'orderNumber'];
const exportColumnKeys = new Set(orderExportColumns.map(({ key }) => key));

function validateKeyArray(keys, allowed, message, { minimum = 0 } = {}) {
  assert(
    Array.isArray(keys) &&
      keys.length >= minimum &&
      keys.length <= allowed.size &&
      keys.every((key) => typeof key === 'string' && allowed.has(key)) &&
      new Set(keys).size === keys.length,
    message,
  );
  return [...keys];
}

/** 只接受列键和隐藏列表，不能通过偏好接口修改账号或其他用户设置。 */
export function validateOrderTablePreferences(input) {
  assert(input && typeof input === 'object' && !Array.isArray(input), '表头设置格式无效');
  for (const name of ['order', 'hidden']) {
    const keys = input[name];
    assert(
      Array.isArray(keys) &&
        keys.length <= columnKeys.size &&
        keys.every((key) => typeof key === 'string' && columnKeys.has(key)) &&
        new Set(keys).size === keys.length,
      '表头设置包含无效或重复字段',
    );
  }
  return {
    order: [...fixedKeys, ...input.order.filter((key) => !fixedKeys.includes(key))],
    hidden: [...input.hidden],
    ...(input.exportOrder === undefined
      ? {}
      : { exportOrder: validateKeyArray(input.exportOrder, exportColumnKeys, '导出字段排序无效') }),
    ...(input.exportColumns === undefined
      ? {}
      : {
          exportColumns: validateKeyArray(
            input.exportColumns,
            exportColumnKeys,
            '导出字段至少选择一项且不能重复',
            {
              minimum: 1,
            },
          ),
        }),
  };
}
