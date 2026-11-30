/** 服务端权限为准；兼容尚未刷新列表时的旧响应。 */
export const canEditOrder = (row) =>
  row?.manualEditable !== false &&
  !row?.isManuallyClosed &&
  !['WFS', 'WFSFULFILLED'].includes(
    String(row?.fulfillmentParty ?? '')
      .trim()
      .toUpperCase(),
  );

export const orderReadOnlyMessage = (row) =>
  row?.isManuallyClosed
    ? '订单已关闭，需由管理员、主管或采购重新打开后才能操作'
    : 'WFS 订单只读，不能人工修改';
