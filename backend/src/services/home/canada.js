// 加拿大 Pro Seller 计划与美国 Seller Performance 的指标、周期不同，独立保存。
export const CANADA_PERFORMANCE_PATH = '/v3/insights/sellerIncentives';
const fields = {
  onTimeDeliveryRate: { min: 0, max: 100 },
  promiseAccuracy: {},
  cancellationRate: { min: 0, max: 100 },
  sellerResponseRate: { min: 0, max: 100 },
  contentScore: { min: 0, max: 100 },
  priceMbScore: { min: 0, max: 100 },
  orders: { min: 0, integer: true },
  activeDays: { min: 0, integer: true },
};
const text = (value) =>
  typeof value === 'string' && value.trim() ? value.trim().slice(0, 200) : null;
const date = (value) => (text(value) && Number.isFinite(Date.parse(value)) ? value : null);

export function parseCanadaPerformance(body) {
  const payload = body?.payload;
  if (body?.status !== 'OK' || !payload || typeof payload !== 'object' || Array.isArray(payload))
    throw new Error('Walmart 未返回有效的加拿大 Pro Seller 数据');
  const criteria = {};
  for (const [field, { min = -Infinity, max = Infinity, integer = false }] of Object.entries(
    fields,
  )) {
    const raw = payload.criteriaMetadata?.[field];
    const number =
      typeof raw === 'number' || (typeof raw === 'string' && /^-?\d+(\.\d+)?$/.test(raw))
        ? Number(raw)
        : NaN;
    const valid =
      Number.isFinite(number) &&
      number >= min &&
      number <= max &&
      (!integer || Number.isSafeInteger(number));
    criteria[field] = {
      status: valid ? 'ok' : 'unavailable',
      ...(valid
        ? { value: number }
        : { error: '加拿大接口未返回有效的此项数值', statusText: '未返回有效数值' }),
      criteriaTier: text(payload.criteriaTier?.[field]),
    };
  }
  const currentTier = text(payload.currentTier);
  const missing = Object.values(criteria).filter((metric) => metric.status !== 'ok').length;
  if (!currentTier && missing === Object.keys(fields).length)
    throw new Error('Walmart 未返回加拿大 Pro Seller 等级或指标');
  return {
    source: 'canadaSellerIncentives',
    status: missing ? 'partial' : 'ok',
    ...(missing ? { error: `${missing} 项加拿大 Pro Seller 指标未返回有效数值` } : {}),
    value: currentTier,
    eligibleTier: text(payload.eligibleTier),
    nextRefreshDate: date(payload.nextRefreshDate),
    criteria,
    rewards: (Array.isArray(payload.rewards) ? payload.rewards : [])
      .filter((reward) => text(reward?.reward) && typeof reward.isRewardActive === 'boolean')
      .map((reward) => ({ reward: text(reward.reward), isRewardActive: reward.isRewardActive })),
  };
}

export async function fetchCanadaPerformance(client, previous, now = new Date()) {
  try {
    return {
      ...parseCanadaPerformance(await client.request(CANADA_PERFORMANCE_PATH)),
      fetchedAt: now.toISOString(),
    };
  } catch (error) {
    return {
      ...(previous?.source === 'canadaSellerIncentives' ? previous : {}),
      source: 'canadaSellerIncentives',
      status: 'error',
      attemptedAt: now.toISOString(),
      error: [401, 403].includes(error.apiStatus)
        ? '加拿大 Pro Seller 接口未授权，请检查店铺 API 权限'
        : String(error.message).slice(0, 300),
    };
  }
}
