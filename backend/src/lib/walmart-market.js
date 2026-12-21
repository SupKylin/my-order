import { assert } from '../errors.js';

// 与商品库保持一致：同一官方域名，按店铺的 WM_MARKET 路由。
export function walmartMarket(store = {}) {
  const market = store.marketplace ?? 'US';
  assert(['US', 'CA'].includes(market), '请选择美国 US 或加拿大 CA 站点');
  return market;
}
export const marketCurrency = (store) => (walmartMarket(store) === 'CA' ? 'CAD' : 'USD');
// 官方币种用于接口校验/退款解析；加拿大原值按 1:1 作为 USD 进入内部核算。
export const itemCurrency = (row) =>
  row.walmart?.currency ||
  (row.walmart?.marketplace === 'CA' || row.store?.marketplace === 'CA' ? 'CAD' : row.currency) ||
  'USD';
export const accountingCurrency = (currency) => (currency === 'CAD' ? 'USD' : currency);
