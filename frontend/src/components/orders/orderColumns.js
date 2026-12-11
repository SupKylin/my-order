// 主表先展示订单信息（含商品数量），再展示采购信息；其余商品及收件字段在折叠区展示。
const orderKeys = [
  'shopName',
  'orderNumber',
  'currency',
  'logisticsStatus',
  'quantity',
  'orderDate',
  'platformShipDate',
  'platformTrackingNumber',
  'platformDeliveryDate',
  'actualDeliveryDate',
  'orderStatus',
  'platformOrderStatus',
  'returnStatuses',
  'fulfillmentParty',
  'orderAmount',
  'settlementOrderAmount',
  'settlementExchangeRate',
  'walmartRefundAmount',
  'commissionRate',
  'commissionAmount',
  'orderProfit',
  'tax',
];
const purchaseKeys = [
  'purchaseQuantity',
  'purchaseSku',
  'purchaseStatus',
  'purchaseConfirmedAt',
  'purchasePlatform',
  'shippingMode',
  'merchantName',
  'purchaseLinkAmount',
  'purchaseAmount',
  'purchaseCost',
  'purchaseRefundAmount',
  'disputeSuccessAmount',
  'purchaseDiscount',
  'purchaseCostChannel',
  'purchaseLimit',
  'priceFactor',
  'allocatable',
  'reviewStatus',
  'unallocatableReason',
  'purchaseChannel',
  'purchaseAssignedAt',
  'supplierAssignmentStatus',
  'purchaseScreenshot',
  'trackingNumber',
  'trackingScreenshot',
];
const labels = { purchaseStatus: '采购状态', merchantName: '商家名' };
const widths = {
  shopName: 180,
  orderNumber: 220,
  quantity: 90,
  purchaseQuantity: 100,
  platformShipDate: 155,
  platformTrackingNumber: 200,
  orderStatus: 210,
  platformOrderStatus: 145,
  returnStatuses: 200,
  purchaseStatus: 200,
  purchaseChannel: 190,
  trackingNumber: 200,
  purchaseLinkAmount: 160,
};
export function orderColumns(fields) {
  fields = fields.filter((field) => !field.retired);
  const byKey = new Map(fields.map((field) => [field.key, field]));
  byKey.set('logisticsStatus', {
    key: 'logisticsStatus',
    label: '物流状态',
    group: 'order',
    type: 'text',
  });
  byKey.set('returnStatuses', {
    key: 'returnStatuses',
    label: '退货退款状态',
    group: 'order',
    type: 'multiselect',
  });
  // 服务端自动维护的只读列，不加入可编辑/可导入字段元数据。
  byKey.set('purchaseConfirmedAt', {
    key: 'purchaseConfirmedAt',
    label: '采购成功时间',
    group: 'purchase',
    type: 'datetime',
  });
  byKey.set('purchaseAssignedAt', {
    key: 'purchaseAssignedAt',
    label: '采购分配时间',
    group: 'purchase',
    type: 'datetime',
  });
  for (const [key, label] of [
    ['reviewStatus', '审核状态'],
    ['supplierAssignmentStatus', '分配供应商状态'],
  ])
    byKey.set(key, { key, label, group: 'purchase', type: 'text' });
  // 组内指定字段优先，其余字段沿用元数据顺序，新增字段也能自动归组。
  const groupColumns = (group, keys) => {
    const prioritized = new Set(keys);
    return [
      ...keys.map((key) => byKey.get(key)).filter(Boolean),
      ...fields.filter((field) => field.group === group && !prioritized.has(field.key)),
    ];
  };
  return [
    ...groupColumns('order', orderKeys),
    ...groupColumns('purchase', purchaseKeys),
    { key: 'storeOwner', label: '店铺所属账号', type: 'storeOwner' },
  ].map((field) => ({
    ...field,
    label: labels[field.key] || field.label,
    width:
      widths[field.key] ||
      { image: 140, textarea: 220, url: 230, datetime: 185, date: 135 }[field.type] ||
      145,
    fixed: ['shopName', 'orderNumber'].includes(field.key) ? 'left' : false,
  }));
}
