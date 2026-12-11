import { assert } from '../errors.js';

// 与商品库保持一致：同一官方域名，按店铺的 WM_MARKET 路由。
export function walmartMarket(store = {}) {
  const market = store.marketplace ?? 'US';
  assert(['US', 'CA'].includes(market), '请选择美国 US 或加拿大 CA 站点');
  return market;
}
export const marketCurrency = (store) => (walmartMarket(store) === 'CA' ? 'CAD' : 'USD');
export const itemCurrency = (row) => row.currency || row.walmart?.currency || 'USD';
