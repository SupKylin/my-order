import { test } from 'node:test';
import assert from 'node:assert/strict';
import { WalmartClient } from '../src/services/walmart/client.js';
import { mapOrderLine } from '../src/services/walmart/mapping.js';
import { itemProfit } from '../src/lib/order-profit.js';
import { parseCadUsdRate, createCadUsdRateLoader } from '../src/services/settlement-fx.js';

test('加拿大 Walmart client 为 token 与数据请求添加加拿大市场头', async () => {
  const calls = [];
  const client = new WalmartClient(
    { marketplace: 'CA', clientId: 'id', clientSecret: 'secret' },
    {
      fetchImpl: async (url, options) => {
        calls.push({ path: url.pathname, headers: options.headers });
        return new Response(
          JSON.stringify(
            url.pathname === '/v3/token'
              ? { access_token: 'token', expires_in: 900 }
              : { list: { meta: { totalCount: 0 }, elements: { order: [] } } },
          ),
        );
      },
    },
  );
  assert.deepEqual(
    [
      ...(await (async () => {
        const values = [];
        for await (const row of client.orders(Date.now() - 1000, Date.now())) values.push(row);
        return values;
      })()),
    ],
    [],
  );
  assert.equal(calls.length, 3);
  for (const call of calls) {
    assert.equal(call.headers.WM_MARKET, 'ca');
    assert.equal(call.headers.WM_GLOBAL_VERSION, '3.1');
  }
});

test('加拿大订单保留 CAD 并严格校验订单和税费币种', () => {
  const order = {
    purchaseOrderId: 'po',
    customerOrderId: 'customer',
    orderLines: { orderLine: [] },
  };
  const line = {
    lineNumber: '1',
    item: { sku: 'sku' },
    orderLineQuantity: { amount: '1' },
    charges: {
      charge: [
        {
          chargeType: 'PRODUCT',
          chargeAmount: { amount: '10.25', currency: 'CAD' },
          tax: { taxAmount: { amount: '1.50', currency: 'CAD' } },
        },
        { chargeType: 'SHIPPING', chargeAmount: { amount: '2', currency: 'CAD' } },
      ],
    },
  };
  const mapped = mapOrderLine({ id: 1, marketplace: 'CA', systemStoreName: 'CA' }, order, line);
  assert.equal(mapped.fields.currency, 'CAD');
  assert.equal(mapped.fields.orderAmount, '12.25000000000000000000');
  assert.equal(mapped.fields.tax, '1.50000000000000000000');
  assert.equal(mapped.walmart.currency, 'CAD');
  assert.throws(
    () =>
      mapOrderLine({ id: 1, marketplace: 'CA', systemStoreName: 'CA' }, order, {
        ...line,
        charges: {
          charge: [{ chargeType: 'PRODUCT', chargeAmount: { amount: '10', currency: 'USD' } }],
        },
      }),
    /CAD/,
  );
});

test('加拿大央行汇率解析校验并在 USD 利润中使用保存快照', async () => {
  const now = Date.parse('2026-12-11T12:00:00Z');
  const response = { observations: [{ d: '2026-12-10', FXCADUSD: { v: '0.6955' } }] };
  const rate = parseCadUsdRate(response, now);
  assert.equal(rate.rate, '0.6955');
  assert.equal(rate.rateDate, '2026-12-10');
  assert.throws(
    () => parseCadUsdRate({ observations: [{ d: '2026-10-01', FXCADUSD: { v: '0.7' } }] }, now),
    /过期/,
  );
  let calls = 0;
  const load = createCadUsdRateLoader(async () => {
    calls++;
    return new Response(JSON.stringify(response));
  });
  await load(now);
  await load(now);
  assert.equal(calls, 1);
  const row = {
    currency: 'CAD',
    orderAmount: '100',
    purchase: {
      settlement: '已结算',
      commissionRate: '10',
      purchaseCost: '50',
      settlementFx: rate,
    },
  };
  const profit = itemProfit(row);
  assert.equal(profit.settlementOrderAmount, '69.55');
  assert.equal(profit.commissionAmount, '6.96');
  assert.equal(profit.orderProfit, '12.59');
  assert.equal(profit.settlementExchangeRate, '0.6955');
  const withRefund = itemProfit({
    ...row,
    returnInfo: {
      lines: [
        {
          status: '已退款',
          currency: 'CAD',
          amount: '10',
          completedAt: '2026-12-10T10:00:00.000Z',
        },
      ],
    },
  });
  assert.equal(withRefund.walmartRefundUsdAmount, '6.96');
  assert.equal(withRefund.orderProfit, '5.63');
});
