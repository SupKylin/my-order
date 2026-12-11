import { assert, AppError } from '../errors.js';

const endpoint = 'https://www.bankofcanada.ca/valet/observations/FXCADUSD/json?recent=1';
const DAY = 86400000;
export function parseCadUsdRate(body, now = Date.now()) {
  const rows = body?.observations;
  assert(Array.isArray(rows) && rows.length === 1, '加拿大央行未返回唯一汇率', 502);
  const row = rows[0];
  const date = row.d;
  const time = Date.parse(`${date}T00:00:00Z`);
  const rate = row.FXCADUSD?.v;
  assert(
    /^\d{4}-\d{2}-\d{2}$/.test(date) &&
      Number.isFinite(time) &&
      new Date(time).toISOString().slice(0, 10) === date &&
      time <= Number(now) &&
      Number(now) - time < 8 * DAY,
    '加拿大央行汇率日期无效或已过期',
    502,
  );
  assert(
    typeof rate === 'string' &&
      /^0*\d{1,3}(?:\.\d{1,12})?$/.test(rate) &&
      Number(rate) > 0 &&
      Number(rate) < 100,
    '加拿大央行 CAD→USD 汇率无效',
    502,
  );
  return {
    base: 'CAD',
    quote: 'USD',
    rate,
    rateDate: date,
    source: 'Bank of Canada / FXCADUSD',
    fetchedAt: new Date(now).toISOString(),
  };
}

// 只缓存当天成功获取的报价；失败不缓存、不使用假定的 1:1 汇率。
export function createCadUsdRateLoader(fetchImpl = fetch) {
  let cached, pending;
  return async (now = Date.now()) => {
    const today = new Date(now).toISOString().slice(0, 10);
    if (cached?.fetchedAt.slice(0, 10) === today) return { ...cached };
    if (!pending)
      pending = (async () => {
        try {
          const response = await fetchImpl(endpoint, {
            redirect: 'error',
            signal: AbortSignal.timeout(8000),
            headers: { Accept: 'application/json' },
          });
          assert(response.ok, '自动获取 CAD→USD 汇率失败，请稍后重试结算', 502);
          cached = parseCadUsdRate(await response.json(), now);
          return cached;
        } catch (error) {
          if (error instanceof AppError) throw error;
          throw new AppError(502, '自动获取 CAD→USD 汇率失败，请稍后重试结算');
        } finally {
          pending = null;
        }
      })();
    return { ...(await pending) };
  };
}
export const getCadUsdRate = createCadUsdRateLoader();
