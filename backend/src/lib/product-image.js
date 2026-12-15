/** 只接受 Walmart 官方图片域名，避免把任意外部地址作为商品图片。 */
export function walmartImage(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      !url.port &&
      (url.hostname === 'walmartimages.com' || url.hostname.endsWith('.walmartimages.com'))
      ? url.href
      : null;
  } catch {
    return null;
  }
}

/** 兼容订单与商品接口的主图字段；每个候选仍须通过官方域名校验。 */
export function walmartItemImage(item) {
  if (!item || typeof item !== 'object') return null;
  const candidates = [
    item.imageUrl,
    item.mainImageUrl,
    item.mainImageURL,
    item.primaryImageUrl,
    item.thumbnailUrl,
    ...(Array.isArray(item.images)
      ? item.images.map((image) => (typeof image === 'string' ? image : image?.url))
      : []),
  ];
  return candidates.map(walmartImage).find(Boolean) ?? null;
}
