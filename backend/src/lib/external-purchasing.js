/** 外部采购的展示与写入白名单；接口、元数据和导出共用，禁止透传完整订单。 */
export const EXTERNAL_ROLE = 'externalPurchasing';
export const externalEditableKeys = [
  'purchaseShipDate',
  'purchaseDeliveryDate',
  'purchaseAmount',
  'purchaseStatus',
  'purchaseScreenshot',
  'trackingNumber',
  'trackingScreenshot',
  'purchaseNote',
];
export const externalVisibleKeys = [
  'shopName',
  'orderNumber',
  'orderDate',
  'platformShipDate',
  'platformTrackingNumber',
  'platformDeliveryDate',
  'actualDeliveryDate',
  'orderStatus',
  'platformOrderStatus',
  'fulfillmentParty',
  'operationsNote',
  'productName',
  'productSpecification',
  'walmartSku',
  'productImage',
  'quantity',
  'recipientName',
  'address1',
  'address2',
  'city',
  'state',
  'postalCode',
  'phone',
  'purchaseQuantity',
  'purchaseUrl',
  'purchaseSku',
  'purchaseLinkAmount',
  'purchasePlatform',
  'shippingMode',
  'merchantName',
  'purchaseImage',
  'purchaseLimit',
  'allocatable',
  'unallocatableReason',
  'priceFactor',
  'purchaseChannel',
  'followupNote',
  'settlement',
  'purchaseCostChannel',
  ...externalEditableKeys,
];
export function externalFields(definitions) {
  return externalVisibleKeys
    .map((key) => definitions.find((field) => field.key === key))
    .filter(Boolean)
    .map((field) => ({ ...field, readOnly: !externalEditableKeys.includes(field.key) }));
}
export function externalOrder(row) {
  return Object.fromEntries(
    [
      ...externalVisibleKeys,
      'id',
      'version',
      'isManuallyClosed',
      'manualEditable',
      'storeIsThirdParty',
    ].map((key) => [key, row[key] ?? null]),
  );
}
