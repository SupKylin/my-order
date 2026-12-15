import { test } from 'node:test';
import assert from 'node:assert/strict';
import { WalmartClient } from '../src/services/walmart/client.js';
import { mapOrderLine } from '../src/services/walmart/mapping.js';
import { itemProfit } from '../src/lib/order-profit.js';
import { serializeItem, Store } from '../src/models.js';
import { settlementCommissionPatch } from '../src/services/purchase-cost.js';
import { createProfitStatistics } from '../src/services/home/profit.js';
import { exportRow } from '../src/services/order-export.js';
import {
  monthlyReturnsMetric,
  refundMonth,
  RETURNS_VERSION,
} from '../src/services/home/returns.js';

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

test('加拿大订单按 USD 1:1 入库，官方快照保留 CAD 并严格校验币种', () => {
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
  assert.equal(mapped.fields.currency, 'USD');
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

test('加拿大新旧订单、历史汇率、退款和利润汇总均按 USD 1:1 核算', () => {
  const now = Date.parse('2026-12-11T12:00:00Z');
  for (const currency of ['CAD', 'USD']) {
    for (const settlementFx of [null, { base: 'CAD', quote: 'USD', rate: '0.6955' }]) {
      const row = {
        currency,
        orderAmount: '100',
        tax: '10',
        walmart: { currency: 'CAD', marketplace: 'CA', orderDate: now - 86400000 },
        purchase: {
          settlement: '已结算',
          commissionRate: '10',
          purchaseCost: '50',
          purchaseLinkAmount: '40',
          settlementFx,
        },
      };
      const before = structuredClone(row);
      const profit = itemProfit(row);
      assert.equal(profit.currency, 'USD');
      assert.equal(profit.settlementOrderAmount, '100.00');
      assert.equal(profit.commissionAmount, '10.00');
      assert.equal(profit.orderProfit, '40.00');
      assert.equal(profit.settlementExchangeRate, undefined);
      const serialized = serializeItem(row);
      assert.equal(serialized.currency, 'USD');
      assert.equal(serialized.priceFactor, '1.7000');
      assert.equal(serialized.purchaseLimit, '44.00');
      assert.equal(serialized.settlementFx, undefined);
      assert.deepEqual(
        exportRow(
          row,
          [
            'currency',
            'orderAmount',
            'tax',
            'settlementOrderAmount',
            'commissionAmount',
            'orderProfit',
          ].map((key) => ({ key })),
        ),
        ['USD', '100.00', '10.00', '100.00', '10.00', '40.00'],
      );
      assert.deepEqual(row, before);
      const refunded = {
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
      };
      const withRefund = itemProfit(refunded);
      assert.equal(withRefund.walmartRefundUsdAmount, '10.00');
      assert.equal(withRefund.orderProfit, '30.00');
      const stats = createProfitStatistics(now);
      stats.add(refunded);
      const month = stats.result().month.find((entry) => entry.calculatedItems === 1);
      assert.equal(month.salesAmount, '100.00');
      assert.equal(month.walmartRefundAmount, '10.00');
      assert.equal(month.orderProfit, '30.00');
    }
  }
});

test('加拿大结算不请求汇率，保留佣金锁定和取消结算规则', async (t) => {
  t.mock.method(Store, 'findOne', async () => ({ commissionRate: '10', marketplace: 'CA' }));
  t.mock.method(globalThis, 'fetch', async () => {
    assert.fail('结算不得请求外部汇率');
  });
  assert.deepEqual(await settlementCommissionPatch({}, { settlement: '已结算' }, 'CA'), {
    commissionRate: '10',
    settlementFx: null,
  });
  const old = { settlement: '已结算', commissionRate: '8', settlementFx: { rate: '0.7' } };
  assert.deepEqual(await settlementCommissionPatch(old, { purchaseAmount: '100' }, 'CA'), {});
  assert.deepEqual(await settlementCommissionPatch(old, { settlement: '未结算' }, 'CA'), {
    commissionRate: null,
    settlementFx: null,
  });
});

test('加拿大订单对齐商品库秒级时间及各类游标，保留渠道与范围', async () => {
  for (const cursor of ['?cursor=next', 'cursor=next&offset=25', 'next']) {
    const paths = [];
    const client = new WalmartClient({ marketplace: 'CA', clientId: 'id', clientSecret: 'secret' });
    client.request = async (path) => {
      const url = new URL(path, 'https://marketplace.walmartapis.com');
      paths.push(url);
      assert.equal(url.searchParams.get('limit'), '25');
      assert.equal(url.searchParams.get('createdStartDate'), '2026-12-01T00:00:00Z');
      assert.equal(url.searchParams.get('createdEndDate'), '2026-12-02T00:00:00Z');
      assert.equal(url.searchParams.get('sortBy'), 'orderDate');
      assert.equal(url.searchParams.get('sortOrder'), 'desc');
      assert.equal(url.searchParams.get('productInfo'), 'true');
      if (url.searchParams.get('shipNodeType') === 'WFSFulfilled')
        return { list: { meta: { totalCount: 0 } } };
      const second = url.searchParams.has('cursor');
      if (second) assert.equal(url.searchParams.get('cursor'), 'next');
      return {
        list: {
          meta: { totalCount: 2, nextCursor: second ? null : cursor },
          elements: { order: [{ purchaseOrderId: second ? 'B' : 'A' }] },
        },
      };
    };
    const rows = [];
    for await (const row of client.orders('2026-12-01T00:00:00.123Z', '2026-12-02T00:00:00.456Z'))
      rows.push(row.purchaseOrderId);
    assert.deepEqual(rows, ['A', 'B']);
    assert.equal(paths.length, 3);
  }
});

test('400 错误保留官方错误码与已知字段，不泄露响应描述或凭据', async () => {
  const client = new WalmartClient(
    { marketplace: 'CA', clientId: 'private-client', clientSecret: 'private-secret' },
    {
      fetchImpl: async (url) =>
        url.pathname === '/v3/token'
          ? new Response(JSON.stringify({ access_token: 'private-token' }))
          : new Response(
              JSON.stringify({
                error: [
                  {
                    code: 'MISSING_REQUEST_PARAM.GMP_ITEM_QUERY_API',
                    field: 'status',
                    description: 'private-secret private-token private-client customer address',
                  },
                  { code: 'private-token' },
                  { code: 'private-secret' },
                ],
              }),
              { status: 400 },
            ),
    },
  );
  await assert.rejects(client.request('/v3/items/count?status=PUBLISHED'), (error) => {
    assert.equal(error.apiStatus, 400);
    assert.match(error.message, /MISSING_REQUEST_PARAM.GMP_ITEM_QUERY_API \[status\]/);
    assert.doesNotMatch(error.message, /private-|customer address/);
    return true;
  });
});

test('加拿大 Basic 只编码一次；Authorization 被拒绝时提示核对凭据并停止资源请求', async () => {
  const paths = [];
  const client = new WalmartClient(
    { marketplace: 'CA', clientId: 'original-client', clientSecret: 'original-secret' },
    {
      fetchImpl: async (url, options) => {
        paths.push(url.pathname);
        assert.equal(
          options.headers.Authorization,
          'Basic ' + Buffer.from('original-client:original-secret').toString('base64'),
        );
        assert.equal(options.body, 'grant_type=client_credentials');
        return new Response(
          JSON.stringify({
            error: [
              {
                code: 'INVALID_REQUEST_HEADER.GMP_GATEWAY_API',
                field: 'Authorization',
                description: 'Incorrect Authorization header',
              },
            ],
          }),
          { status: 400 },
        );
      },
    },
  );
  await assert.rejects(client.request('/v3/items?nextCursor=*&limit=50'), (error) => {
    assert.equal(error.apiStatus, 400);
    assert.match(error.message, /店铺令牌认证被拒绝/);
    assert.match(error.message, /\[Authorization\]/);
    assert.doesNotMatch(error.message, /original-client|original-secret/);
    return true;
  });
  assert.deepEqual(paths, ['/v3/token']);
});

test('加拿大月退款缓存仍校验 CAD，展示金额和单位按 USD 1:1', () => {
  const now = Date.parse('2026-12-11T12:00:00Z');
  const cache = {
    version: RETURNS_VERSION,
    periodStart: refundMonth(now).periodStart,
    currency: 'CAD',
    value: '123.45',
    status: 'ok',
  };
  const metric = monthlyReturnsMetric(cache, now);
  assert.equal(metric.currency, 'USD');
  assert.equal(metric.value, '123.45');
  assert.equal(cache.currency, 'CAD');
});
