import { assert } from '../errors.js';

const normalized = (value) => String(value ?? '').replace(/[\s（）()]/g, '');
const closablePurchaseStatuses = new Set(['采购失败', '采购成功砍单', '砍单']);

export const canClosePurchaseFailure = (status, allocatable) =>
  closablePurchaseStatuses.has(normalized(status)) || normalized(allocatable) === '否';

export function assertOrderOpen(item) {
  assert(!item?.isManuallyClosed, '订单已关闭，不能再进行人工操作；如需处理请先重新打开', 409);
}
