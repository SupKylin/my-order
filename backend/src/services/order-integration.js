import { randomUUID } from 'node:crypto';
import { AuditLog } from '../models.js';
import { assert } from '../errors.js';
import { auditContext } from '../lib/audit-context.js';
import { installAuditHooks } from './audit.js';
import { editItem } from './orders.js';

// 固定白名单，新增数据库或页面字段不会自动扩大同一密钥的写权限。
export const integrationPurchaseFields = Object.freeze([
  'purchaseQuantity',
  'purchaseUrl',
  'purchaseSku',
  'purchaseLinkAmount',
  'purchasePlatform',
  'shippingMode',
  'purchaseImage',
  'merchantName',
  'allocatable',
  'unallocatableReason',
  'purchaseShipDate',
  'purchaseDeliveryDate',
  'purchaseAmount',
  'purchaseChannel',
  'purchaseStatus',
  'purchaseScreenshot',
  'trackingNumber',
  'trackingScreenshot',
  'purchaseNote',
  'followupNote',
  'settlement',
  'purchaseCostChannel',
]);
const allowedFields = new Set(integrationPurchaseFields);
const arrayFields = new Set([
  'purchaseChannel',
  'purchaseImage',
  'purchaseScreenshot',
  'trackingScreenshot',
]);
const actor = Object.freeze({
  id: null,
  username: 'order-integration',
  displayName: '系统对接（API Key）',
  role: 'integration',
});
// 仅供校验后的采购白名单调用既有编辑服务，不创建用户，不赋予原HTTP路由权限。
const serviceUser = Object.freeze({ id: null, role: 'admin' });
const objectValue = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const positiveInteger = (value) => Number.isSafeInteger(value) && value > 0;

function validateEntry(entry) {
  assert(objectValue(entry), '每条更新必须是对象');
  assert(
    Object.keys(entry).every((key) => ['id', 'version', 'fields'].includes(key)),
    '每条更新仅允许 id、version、fields',
  );
  assert(positiveInteger(entry.id), 'id 须为正整数商品明细ID');
  assert(positiveInteger(entry.version), '请提供查询结果中的正整数 version');
  assert(objectValue(entry.fields) && Object.keys(entry.fields).length > 0, 'fields 不能为空');
  for (const [field, value] of Object.entries(entry.fields)) {
    assert(allowedFields.has(field), `不允许通过采购接口修改字段：${field}`, 403);
    assert(
      value === null ||
        typeof value === 'string' ||
        (typeof value === 'number' && Number.isFinite(value)) ||
        (arrayFields.has(field) &&
          Array.isArray(value) &&
          value.every((item) => typeof item === 'string')),
      `字段 ${field} 的值类型无效`,
    );
  }
}

function publicFailure(error) {
  if (error.name === 'SequelizeUniqueConstraintError')
    return { status: 409, message: '订单标识冲突，请查询最新数据后重试' };
  if (error.name === 'SequelizeValidationError')
    return { status: 400, message: '数据校验失败，请检查字段格式' };
  if (Number.isInteger(error.status) && error.status >= 400 && error.status < 500)
    return {
      status: error.status,
      message: error.message,
      ...(Array.isArray(error.details) ? { details: error.details } : {}),
    };
  return { status: 500, message: '服务器处理失败，请查询最新数据并联系维护人员核对本条结果' };
}

export async function updateIntegrationPurchases(input) {
  assert(
    objectValue(input) && Object.keys(input).every((key) => key === 'items'),
    '请求体仅允许 items 数组',
  );
  assert(
    Array.isArray(input.items) && input.items.length > 0 && input.items.length <= 100,
    '每批请提交 1 至 100 条商品明细',
  );
  const ids = input.items.filter((entry) => positiveInteger(entry?.id)).map((entry) => entry.id);
  assert(new Set(ids).size === ids.length, '同一批次商品明细ID不能重复');
  installAuditHooks();
  const requestId = randomUUID();
  const context = {
    actor,
    id: requestId,
    method: 'PATCH',
    path: '/api/integration/orders/purchases',
  };
  return auditContext.run(context, async () => {
    const results = [];
    // 每条一个事务，串行执行；失败只回滚该条，不撤销已提交的其他条目。
    for (const [index, entry] of input.items.entries()) {
      const id = positiveInteger(entry?.id) ? entry.id : null;
      try {
        validateEntry(entry);
        const receipt = await editItem(
          entry.id,
          { version: entry.version, fields: entry.fields },
          serviceUser,
          { partial: true, returnReceipt: true },
        );
        results.push({ index, ...receipt, success: true, status: 200 });
      } catch (error) {
        const failure = publicFailure(error);
        if (failure.status >= 500)
          console.error('采购对接更新失败', { requestId, index, id, error: error.name });
        // 不写请求头或原始请求体，不泄露密钥/SQL；成功日志和字段前后值由编辑事务保存。
        await AuditLog.create({
          userId: null,
          action: 'request_failed',
          entityId: id === null ? '' : String(id),
          details: {
            resource: 'purchases',
            index,
            status: failure.status,
            message: failure.message,
          },
        });
        results.push({ index, id, success: false, ...failure });
      }
    }
    const succeeded = results.filter((result) => result.success).length;
    return {
      requestId,
      total: results.length,
      succeeded,
      failed: results.length - succeeded,
      results,
    };
  });
}
