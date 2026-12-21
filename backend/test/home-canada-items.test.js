import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchCanadaPublishedSku } from '../src/services/home/canada-items.js';
const item = (sku, publishedStatus = 'PUBLISHED') => ({ sku, publishedStatus });
const page = (rows, total, cursor) => ({
  ItemResponse: rows,
  totalItems: total,
  nextCursor: cursor,
});
function client(pages) {
  let index = 0;
  return {
    request: async (path) => {
      const url = new URL(path, 'https://marketplace.walmartapis.com');
      assert.equal(url.pathname, '/v3/items');
      assert.equal(url.searchParams.get('limit'), '50');
      assert.equal(url.searchParams.get('nextCursor'), index === 0 ? '*' : 'same');
      assert.ok(index < pages.length, '不能请求多余页面');
      return pages[index++];
    },
  };
}
test('加拿大按全部商品分页去重统计已发布 SKU；重复游标有新数据可继续', async () => {
  const result = await fetchCanadaPublishedSku(
    client([
      page([item('A'), item('B', 'UNPUBLISHED')], 4, 'same'),
      page([item('B', 'UNPUBLISHED'), item('C')], 4, 'same'),
      page([item('D', 'STAGE')], 4, 'same'),
    ]),
  );
  assert.equal(result.value, 2);
  assert.equal(result.totalItems, 4);
  assert.equal(result.source, 'canadaItems');
  assert.equal(JSON.stringify(result).includes('PUBLISHED'), false);
});
test('加拿大空列表和有效零在线 SKU 可为零', async () => {
  assert.equal((await fetchCanadaPublishedSku(client([page([], 0)]))).value, 0);
  assert.equal(
    (await fetchCanadaPublishedSku(client([page([item('A', 'UNPUBLISHED')], 1)]))).value,
    0,
  );
});
test('分页提前结束、停滞、总数变化及无状态不能发布不完整统计', async () => {
  for (const pages of [
    [page([item('A')], 2)],
    [page([item('A')], 2, 'same'), page([item('A')], 2, 'same')],
    [page([item('A')], 2, 'same'), page([item('B')], 3)],
    [page([{ sku: 'A' }], 1)],
    [page([item('A')], true)],
    [page([item('A')], 0)],
    [page([item('A')], 2, 'same'), page([item('A', 'UNPUBLISHED')], 2)],
    [page(Array.from({ length: 50 }, (_, i) => item(String(i))))],
    [{ error: 'denied' }],
  ])
    await assert.rejects(fetchCanadaPublishedSku(client(pages)));
});
