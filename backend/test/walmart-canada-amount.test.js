import test from 'node:test';
import assert from 'node:assert/strict';
import { mapOrderLine, orderLineAmount } from '../src/services/walmart/mapping.js';
import { derivePurchaseFields } from '../src/lib/purchase-derived.js';
import { itemProfit } from '../src/lib/order-profit.js';

const charge = (name, amount, type = 'PRODUCT', currency = 'CAD') => ({
  chargeName: name,
  chargeType: type,
  chargeAmount: { amount, currency },
  tax: { taxAmount: { amount: 0, currency } },
});
const line = (original = 119.99, discounted = 119.99) => ({
  lineNumber: '1',
  item: { sku: 'MY12YKBNY3' },
  orderLineQuantity: { amount: '1', unitOfMeasurement: 'EACH' },
  charges: {
    charge: [
      charge('ItemPrice', original),
      charge('HST', 0, 'TAX'),
      charge('ITEM_PRICE_AFTER_DISCOUNT', discounted),
      charge('TAX', 0, 'TAX'),
    ],
  },
});

test('用户实测加拿大费用结构：119.99只计一次，不受汇率和数量重复影响', () => {
  const input = line();
  const before = structuredClone(input);
  const mapped = mapOrderLine(
    { id: 38, marketplace: 'CA', systemStoreName: 'MYZ-12-CA' },
    { purchaseOrderId: 'ca-po', customerOrderId: '600000142089375' },
    input,
  );
  assert.equal(mapped.fields.orderAmount, '119.99000000000000000000');
  assert.equal(mapped.fields.tax, '0.00000000000000000000');
  assert.equal(mapped.fields.currency, 'USD');
  assert.equal(mapped.walmart.currency, 'CAD');
  assert.deepEqual(input, before);
  input.orderLineQuantity.amount = '2';
  assert.equal(orderLineAmount(input, 'CAD'), mapped.fields.orderAmount);
});

test('加拿大折后价优先，保留零价，运费另外计入，字段顺序不影响结果', () => {
  for (const [price, expected] of [
    [99.99, '105.99000000000000000000'],
    [0, '6.00000000000000000000'],
  ]) {
    const input = line(119.99, price);
    input.charges.charge.push(charge('Shipping', 6, 'SHIPPING'));
    assert.equal(orderLineAmount(input, 'CAD'), expected);
    input.charges.charge.reverse();
    assert.equal(orderLineAmount(input, 'CAD'), expected);
  }
});

test('仅折后价和旧版单PRODUCT都正常，美国仍按原规则，不按金额相同随意去重', () => {
  const input = line();
  input.charges.charge = [charge('ITEM_PRICE_AFTER_DISCOUNT', '0.1')];
  assert.equal(orderLineAmount(input, 'CAD'), '0.10000000000000000000');
  input.charges.charge = [charge('ItemPrice', '0.1'), charge('Shipping', '0.2', 'SHIPPING')];
  assert.equal(orderLineAmount(input, 'CAD'), '0.30000000000000000000');
  input.charges.charge = [
    charge('ItemPrice', 10, 'PRODUCT', 'USD'),
    charge('ITEM_PRICE_AFTER_DISCOUNT', 10, 'PRODUCT', 'USD'),
  ];
  assert.equal(orderLineAmount(input, 'USD'), '20.00000000000000000000');
});

test('加拿大折后价缺失、重复、异常、混币种或混未知费用时拒绝静默写错金额', () => {
  for (const value of [null, undefined, '-1', 'NaN']) {
    const input = line();
    input.charges.charge[2].chargeAmount.amount = value;
    assert.throws(() => orderLineAmount(input, 'CAD'));
  }
  const duplicate = line();
  duplicate.charges.charge.push(charge('ITEM_PRICE_AFTER_DISCOUNT', 119.99));
  assert.throws(() => orderLineAmount(duplicate, 'CAD'), /不唯一/);
  const unknown = line();
  unknown.charges.charge.push(charge('OtherProductFee', 5));
  assert.throws(() => orderLineAmount(unknown, 'CAD'), /结构不明确/);
  const mixed = line();
  mixed.charges.charge[0].chargeAmount.currency = 'USD';
  assert.throws(() => orderLineAmount(mixed, 'CAD'), /CAD/);
});

test('保留Walmart出资原价规则，折后字段不会再叠加一遍', () => {
  const input = line(119.99, 99.99);
  input.orderLineQuantity.amount = '2';
  input.incentive = { type: 'Walmart funded', originalPrice: { amount: 130, currency: 'CAD' } };
  input.charges.charge.push(charge('Shipping', 5, 'SHIPPING'));
  assert.equal(orderLineAmount(input, 'CAD'), '265.00000000000000000000');
});

test('修正后价格系数、佣金、利润按119.99计算，历史汇率不影响结果', () => {
  const amount = orderLineAmount(line(), 'CAD');
  assert.equal(
    derivePurchaseFields({ orderAmount: amount, tax: 0, purchaseLinkAmount: 50 }).priceFactor,
    '2.0398',
  );
  const profit = itemProfit({
    orderAmount: amount,
    walmart: { currency: 'CAD', marketplace: 'CA' },
    purchase: {
      settlement: '已结算',
      commissionRate: 10,
      purchaseCost: 50,
      settlementFx: { rate: '2' },
    },
  });
  assert.equal(profit.settlementOrderAmount, '119.99');
  assert.equal(profit.commissionAmount, '12.00');
  assert.equal(profit.orderProfit, '57.99');
});
