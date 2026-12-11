import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseCanadaPerformance,
  fetchCanadaPerformance,
  CANADA_PERFORMANCE_PATH,
} from '../src/services/home/canada.js';

const response = () => ({
  status: 'OK',
  payload: {
    partnerId: 'not-for-client',
    currentTier: 'Pro Seller',
    eligibleTier: 'Advanced',
    nextRefreshDate: '2026-12-20T00:00:00-08:00',
    criteriaMetadata: {
      onTimeDeliveryRate: 93,
      promiseAccuracy: -0.5,
      cancellationRate: 0.8,
      sellerResponseRate: 92,
      contentScore: 70,
      priceMbScore: 80,
      orders: 25,
      activeDays: 95,
      shippingScore: 100,
    },
    criteriaTier: { onTimeDeliveryRate: 'Pro Seller' },
    rewards: [{ reward: 'Pro Seller Badge', isRewardActive: true, privateData: 'omit' }],
  },
});

test('加拿大独立八项指标保留官方百分数、配送差天数及等级，不带美国字段或账号身份', () => {
  const parsed = parseCanadaPerformance(response());
  assert.equal(parsed.status, 'ok');
  assert.equal(parsed.value, 'Pro Seller');
  assert.equal(Object.keys(parsed.criteria).length, 8);
  assert.equal(parsed.criteria.cancellationRate.value, 0.8);
  assert.equal(parsed.criteria.promiseAccuracy.value, -0.5);
  assert.equal(parsed.criteria.orders.value, 25);
  assert.equal(parsed.criteria.onTimeDeliveryRate.criteriaTier, 'Pro Seller');
  assert.equal(parsed.criteria.onTimeDeliveryRate.sellerAccountableRate, undefined);
  assert.equal(parsed.criteria.shippingScore, undefined);
  assert.equal(parsed.partnerId, undefined);
  assert.deepEqual(parsed.rewards, [{ reward: 'Pro Seller Badge', isRewardActive: true }]);
});

test('加拿大有效零值保留；缺失或非法值不转成零，也不丢弃其他有效指标', () => {
  for (const invalid of [null, '', true, [], {}, 101, -1, 'NaN']) {
    const body = response();
    body.payload.criteriaMetadata.onTimeDeliveryRate = invalid;
    body.payload.criteriaMetadata.cancellationRate = 0;
    const parsed = parseCanadaPerformance(body);
    assert.equal(parsed.status, 'partial');
    assert.equal(parsed.criteria.onTimeDeliveryRate.value, undefined);
    assert.equal(parsed.criteria.cancellationRate.value, 0);
  }
  const body = response();
  body.payload.criteriaMetadata.orders = 1.5;
  assert.equal(parseCanadaPerformance(body).criteria.orders.status, 'unavailable');
  delete body.payload.criteriaMetadata;
  assert.equal(parseCanadaPerformance(body).status, 'partial');
  assert.throws(() => parseCanadaPerformance({ status: 'OK', payload: {} }), /未返回/);
  assert.throws(
    () => parseCanadaPerformance({ status: 'ERROR', payload: response().payload }),
    /未返回/,
  );
});

test('加拿大采集失败保留同来源历史值与原时间；恢复时替换为新值，不能误用美站缓存', async () => {
  let fail = false;
  const client = {
    async request(path) {
      assert.equal(path, CANADA_PERFORMANCE_PATH);
      if (fail) throw Object.assign(new Error('denied'), { apiStatus: 403 });
      return response();
    },
  };
  const first = await fetchCanadaPerformance(client, undefined, new Date('2026-12-11T08:00:00Z'));
  fail = true;
  const failed = await fetchCanadaPerformance(client, first, new Date('2026-12-12T08:00:00Z'));
  assert.equal(failed.status, 'error');
  assert.equal(failed.fetchedAt, first.fetchedAt);
  assert.equal(failed.criteria.orders.value, 25);
  assert.match(failed.error, /未授权/);
  const wrongSource = await fetchCanadaPerformance(client, { source: 'US', value: 999 });
  assert.equal(wrongSource.value, undefined);
  fail = false;
  const restored = await fetchCanadaPerformance(client, failed, new Date('2026-12-12T08:15:00Z'));
  assert.equal(restored.status, 'ok');
  assert.equal(restored.error, undefined);
  assert.equal(restored.fetchedAt, '2026-12-12T08:15:00.000Z');
});
