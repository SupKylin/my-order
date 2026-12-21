// 与商品库加拿大店铺列表保持一致；不依赖 count 端点的店铺可用性。
export async function fetchCanadaPublishedSku(client) {
  const items = new Map();
  let cursor = '*',
    expected = null;
  for (let page = 0; page < 2000; page++) {
    const body = await client.request(
      `/v3/items?${new URLSearchParams({ nextCursor: cursor, limit: '50' })}`,
    );
    if (!Array.isArray(body?.ItemResponse)) throw new Error('加拿大商品列表响应不完整');
    if (body.totalItems != null) {
      if (!/^\d+$/.test(String(body.totalItems)) || !Number.isSafeInteger(Number(body.totalItems)))
        throw new Error('加拿大商品总数无效');
      const total = Number(body.totalItems);
      if (expected != null && total !== expected)
        throw new Error('加拿大商品总数在分页期间变化，请重试');
      expected = total;
    }
    const before = items.size;
    for (const row of body.ItemResponse) {
      if (
        typeof row?.sku !== 'string' ||
        !row.sku.trim() ||
        typeof row.publishedStatus !== 'string' ||
        !row.publishedStatus.trim()
      )
        throw new Error('加拿大商品缺少 SKU 或发布状态');
      if (items.has(row.sku) && items.get(row.sku) !== row.publishedStatus)
        throw new Error('加拿大商品发布状态在分页期间变化，请重试');
      items.set(row.sku, row.publishedStatus);
    }
    if (expected != null && items.size > expected)
      throw new Error('加拿大商品分页数量超过平台总数');
    const next = body.nextCursor;
    if (next != null && typeof next !== 'string') throw new Error('加拿大商品分页游标无效');
    if ((expected != null && items.size === expected) || !next) {
      if (expected != null && items.size !== expected)
        throw new Error('加拿大商品分页提前结束，未完整统计');
      if (expected == null && !next && body.ItemResponse.length >= 50)
        throw new Error('加拿大商品满页响应缺少总数和后续游标');
      return {
        value: [...items.values()].filter((status) => status === 'PUBLISHED').length,
        source: 'canadaItems',
        totalItems: items.size,
      };
    }
    // 商品库实际发现：同一个滚动游标可返回不同页，按新 SKU 判断进展。
    if (items.size === before) throw new Error('加拿大商品分页未返回新 SKU，已停止统计');
    cursor = next;
  }
  throw new Error('加拿大商品分页超出安全上限，未完整统计');
}
