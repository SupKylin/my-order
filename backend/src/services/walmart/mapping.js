import { walmartMarket, marketCurrency } from '../../lib/walmart-market.js';
import { createHash } from 'node:crypto';
import { assert } from '../../errors.js';
import { walmartItemImage } from '../../lib/product-image.js';
import { hasCancellationIntent } from '../../lib/cancellation-intent.js';

export const lineStatuses = (line) =>
  (line.orderLineStatuses?.orderLineStatus ?? []).map((entry) => entry.status);
export const orderLines = (order) => order.orderLines?.orderLine ?? [];

const statusLabels = {
  Created: '待确认',
  Acknowledged: '已确认',
  Shipped: '已发货',
  Cancelled: '已取消',
  Delivered: '已送达',
};

export function platformStatusText(statuses = []) {
  return [...new Set(statuses)].map((status) => statusLabels[status] ?? status).join(', ');
}

/** 按接口属性顺序拼接属性值，不从标题或 SKU 推断颜色、款式等规格。 */
export function specificationText(attributes = []) {
  return attributes
    .filter(
      (attribute) =>
        attribute.value !== null && attribute.value !== undefined && attribute.value !== '',
    )
    .map((attribute) =>
      typeof attribute.value === 'object'
        ? JSON.stringify(attribute.value)
        : String(attribute.value),
    )
    .join(', ');
}

/** 美西标准时间固定 UTC-8；原始毫秒时间另存，绝不拼装平台截止时间。 */
export function platformDate(value) {
  if (value === null || value === undefined) return undefined;
  const millis = Number(value);
  assert(Number.isFinite(millis), 'Walmart 返回了无效时间戳');
  return new Date(millis - 8 * 3600000).toISOString().slice(0, 10);
}

export function sourceKey(systemStoreName, order, line) {
  return createHash('sha256')
    .update(
      JSON.stringify(
        [systemStoreName, order.customerOrderId, line.item.sku].map((value) =>
          String(value ?? '').trim(),
        ),
      ),
    )
    .digest('hex');
}

/** 整单确认接口不能用于混有已发货/取消商品行的订单，保留待人工核对提示。 */
export function acknowledgementDecision(order) {
  if (order.shipNode?.type !== 'SellerFulfilled')
    return { action: 'skip', reason: '非卖家自配送订单，不自动确认' };
  const lines = orderLines(order);
  const statuses = lines.flatMap(lineStatuses);
  if (!lines.length || lines.some((line) => !lineStatuses(line).length))
    return { action: 'review', reason: '平台商品行状态缺失，需核对' };
  if (!statuses.includes('Created')) return { action: 'skip', reason: '平台已无 Created 商品行' };
  if (!statuses.every((status) => status === 'Created'))
    return { action: 'review', reason: '商品行状态混合，跳过整单自动确认，请在 Walmart 核对' };
  return { action: 'acknowledge', reason: '' };
}

export function isActiveOrder(order) {
  const statuses = orderLines(order).flatMap(lineStatuses);
  return (
    !statuses.length || !statuses.every((status) => ['Delivered', 'Cancelled'].includes(status))
  );
}

/** 费用为 API 商品行金额，用十进制整数相加，不按商品数量再次乘算。 */
function sumAmounts(values, multiplier = 1n) {
  if (!values.length) return undefined;
  const scale = 10n ** 20n;
  const total =
    values.reduce((sum, value) => {
      const text = String(value);
      assert(/^\d+(\.\d{1,20})?$/.test(text), 'Walmart 金额格式无效');
      const [whole, fraction = ''] = text.split('.');
      return sum + BigInt(whole) * scale + BigInt(fraction.padEnd(20, '0'));
    }, 0n) * multiplier;
  return `${total / scale}.${String(total % scale).padStart(20, '0')}`;
}

export function isWalmartFunded(line) {
  return (
    String(line.incentive?.type ?? '')
      .trim()
      .toLowerCase()
      .replace(/[_\s]+/g, ' ') === 'walmart funded'
  );
}

/** 加拿大可同时返回原商品价和折后价，折后价是替代金额，不是另一笔商品费。 */
export function canadaProductCharges(line) {
  const products = (line.charges?.charge ?? []).filter((charge) => charge.chargeType === 'PRODUCT');
  const discounted = products.filter((charge) => charge.chargeName === 'ITEM_PRICE_AFTER_DISCOUNT');
  if (!discounted.length) return products;
  assert(discounted.length === 1, '加拿大商品折后价不唯一，需核对平台费用');
  assert(
    products.every((charge) =>
      ['ItemPrice', 'ITEM_PRICE_AFTER_DISCOUNT'].includes(charge.chargeName),
    ) && products.filter((charge) => charge.chargeName === 'ItemPrice').length <= 1,
    '加拿大商品费用结构不明确，需核对平台费用',
  );
  assert(
    discounted[0].chargeAmount?.amount != null && discounted[0].isDiscount !== true,
    '加拿大商品折后价缺失或标记异常，需核对平台费用',
  );
  // 必须保留0；不按金额相同去重，也不按商品数量再次相乘。
  sumAmounts([discounted[0].chargeAmount.amount]);
  return discounted;
}

/** 平台出资原价为单价，乘售出数量；PRODUCT/SHIPPING 已是行金额，不再乘数量。 */
export function orderLineAmount(line, currency = 'USD') {
  const charges = line.charges?.charge ?? [];
  assert(
    charges.every(
      (charge) => !charge.chargeAmount?.currency || charge.chargeAmount.currency === currency,
    ),
    `订单金额币种必须为 ${currency}`,
  );
  const amounts = (type) =>
    charges
      .filter((charge) => charge.chargeType === type && charge.chargeAmount?.amount != null)
      .map((charge) => charge.chargeAmount.amount);
  let product =
    currency === 'CAD'
      ? canadaProductCharges(line)
          .filter((charge) => charge.chargeAmount?.amount != null)
          .map((charge) => charge.chargeAmount.amount)
      : amounts('PRODUCT');
  if (isWalmartFunded(line)) {
    const original = line.incentive.originalPrice;
    assert(original?.amount != null, 'Walmart 资助订单缺少原商品金额，需重新查询');
    assert(original.currency === currency, `Walmart 资助原商品金额必须为 ${currency}`);
    const quantity = String(line.orderLineQuantity?.amount ?? '');
    assert(/^\d+$/.test(quantity) && BigInt(quantity) > 0n, 'Walmart 资助商品数量无效');
    product = [sumAmounts([original.amount], BigInt(quantity))];
  }
  return sumAmounts([...product, ...amounts('SHIPPING')]);
}

export function mapOrderLine(store, order, line, catalog) {
  assert(typeof order.purchaseOrderId === 'string' && order.purchaseOrderId, '缺少 Walmart PO 号');
  assert(
    typeof order.customerOrderId === 'string' && order.customerOrderId,
    '缺少 Walmart 客户订单号',
  );
  assert(typeof line.lineNumber === 'string' && line.lineNumber, '缺少 Walmart 商品行号');
  assert(typeof line.item?.sku === 'string' && line.item.sku, '缺少 Walmart SKU');
  // 商品查询必须匹配同一 SKU，不借用同组其他变体或其他订单行的图片。
  const catalogImageUrl =
    catalog?.item?.sku === line.item.sku ? walmartItemImage(catalog.item) : null;
  const imageUrl = walmartItemImage(line.item) ?? catalogImageUrl;
  const address = order.shippingInfo?.postalAddress ?? {};
  const charges = line.charges?.charge ?? [];
  assert(
    charges.every(
      (charge) =>
        !charge.tax?.taxAmount?.currency || charge.tax.taxAmount.currency === marketCurrency(store),
    ),
    `税费币种必须为 ${marketCurrency(store)}`,
  );
  const fields = {
    orderNumber: order.customerOrderId,
    shopName: store.systemStoreName,
    walmartSku: line.item.sku,
    productName: line.item.productName,
    quantity: line.orderLineQuantity?.amount,
    orderDate: platformDate(order.orderDate),
    platformShipDate: platformDate(order.shippingInfo?.estimatedShipDate),
    platformDeliveryDate: platformDate(order.shippingInfo?.estimatedDeliveryDate),
    recipientName: address.name,
    address1: address.address1,
    address2: address.address2,
    city: address.city,
    state: address.state,
    postalCode: address.postalCode,
    phone: order.shippingInfo?.phone,
    platformOrderStatus: platformStatusText(lineStatuses(line)),
    fulfillmentParty: order.shipNode?.type,
    currency: 'USD',
    orderAmount: orderLineAmount(line, marketCurrency(store)),
    tax: sumAmounts(
      charges.filter((c) => c.tax?.taxAmount?.amount != null).map((c) => c.tax.taxAmount.amount),
    ),
  };
  const tracking = (line.orderLineStatuses?.orderLineStatus ?? [])
    .map((s) => s.trackingInfo?.trackingNumber)
    .filter(Boolean);
  if (tracking.length) fields.platformTrackingNumber = [...new Set(tracking)].join(', ');
  // 成功查询但没有属性时清空旧规格；查询失败时不提供该字段，保留原值。
  const productSpecification = catalog?.item
    ? {
        productSpecification:
          specificationText(catalog.item.variantGroupInfo?.groupingAttributes ?? []) || null,
      }
    : {};
  return {
    fields: {
      ...Object.fromEntries(
        Object.entries(fields).filter(
          ([, value]) => value !== null && value !== undefined && value !== '',
        ),
      ),
      ...productSpecification,
      productImage: imageUrl,
      // 官方收件地址明确不含地址二时清除旧房号，避免风险匹配沿用过期地址。
      ...(order.shippingInfo?.postalAddress ? { address2: address.address2 || null } : {}),
    },
    walmart: {
      commercialMappingVersion: 1,
      marketplace: walmartMarket(store),
      currency: marketCurrency(store),
      incentive: line.incentive ?? null,
      storeId: store.id,
      purchaseOrderId: order.purchaseOrderId,
      lineNumber: line.lineNumber,
      statuses: lineStatuses(line),
      // 取消意向独立于实际状态，不能将 Acknowledged 擅自改为 Cancelled。
      intentToCancel: hasCancellationIntent(line.intentToCancel),
      orderDate: order.orderDate,
      estimatedShipDate: order.shippingInfo?.estimatedShipDate,
      estimatedDeliveryDate: order.shippingInfo?.estimatedDeliveryDate,
      imageUrl,
      catalogImageVersion: catalog?.item?.sku === line.item.sku ? 1 : null,
      catalogImageUrl,
      variantGroupId: catalog?.item?.variantGroupId ?? null,
      attributes: catalog?.item?.variantGroupInfo?.groupingAttributes ?? [],
      variantFetchedAt: catalog?.fetchedAt ?? null,
      variantError: catalog?.error ?? null,
    },
  };
}
