import test from 'node:test';
import assert from 'node:assert/strict';
import { derivePurchaseFields } from '../src/lib/purchase-derived.js';

test('采购限价和价格系数按精度计算并四舍五入', () => {
  assert.deepEqual(
    derivePurchaseFields({ orderAmount: '100', tax: '0', purchaseLinkAmount: '60' }),
    { purchaseLimit: '66.00', priceFactor: '1.4167' },
  );
  assert.equal(
    derivePurchaseFields({ orderAmount: '1', tax: '0', purchaseLinkAmount: '10.005' })
      .purchaseLimit,
    '11.01',
  );
});

test('采购限价只依赖链接金额，价格系数来源无效或分母非正时留空', () => {
  assert.deepEqual(
    derivePurchaseFields({ orderAmount: '100', tax: '', purchaseLinkAmount: '50' }),
    { purchaseLimit: '55.00', priceFactor: '1.7000' },
  );
  for (const values of [
    { orderAmount: '待定', tax: '0', purchaseLinkAmount: '50' },
    { orderAmount: '100', tax: '-1', purchaseLinkAmount: '50' },
  ]) {
    assert.deepEqual(derivePurchaseFields(values), { purchaseLimit: '55.00', priceFactor: null });
  }
  assert.deepEqual(
    derivePurchaseFields({ orderAmount: '100', tax: '0', purchaseLinkAmount: '0' }),
    { purchaseLimit: null, priceFactor: null },
  );
});

test('加拿大订单和税费按 1:1 计算价格系数，不依赖旧汇率快照', () => {
  for (const settlementFx of [null, { base: 'CAD', quote: 'USD', rate: '0.6955' }]) {
    assert.deepEqual(
      derivePurchaseFields({
        currency: 'CAD',
        orderAmount: '100',
        tax: '10',
        purchaseLinkAmount: '40',
        settlementFx,
      }),
      { purchaseLimit: '44.00', priceFactor: '1.7000' },
    );
  }
});
