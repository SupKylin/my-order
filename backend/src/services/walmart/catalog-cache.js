import { OrderItem } from '../../models.js';

export const CATALOG_TTL_MS = 24 * 60 * 60 * 1000;

/** 复用同店铺同 SKU 的商品规格与图片；旧的仅规格缓存需重新查询一次。 */
export async function readCatalogCache(store, sku, now = Date.now()) {
  const rows = await OrderItem.findAll({
    where: { shopName: store.systemStoreName, walmartSku: sku },
    attributes: ['walmart'],
  });
  const snapshots = rows
    .map((row) => row.walmart)
    .filter((snapshot) => {
      const fetchedAt = Date.parse(snapshot?.variantFetchedAt);
      return (
        snapshot?.storeId === store.id &&
        snapshot.catalogImageVersion === 1 &&
        !snapshot.variantError &&
        Array.isArray(snapshot.attributes) &&
        fetchedAt <= now &&
        now - fetchedAt < CATALOG_TTL_MS
      );
    })
    .sort((a, b) => Date.parse(b.variantFetchedAt) - Date.parse(a.variantFetchedAt));
  const snapshot = snapshots[0];
  if (!snapshot) return null;
  return {
    item: {
      sku,
      imageUrl: snapshot.catalogImageUrl,
      variantGroupId: snapshot.variantGroupId,
      variantGroupInfo: { groupingAttributes: snapshot.attributes },
    },
    fetchedAt: snapshot.variantFetchedAt,
  };
}
