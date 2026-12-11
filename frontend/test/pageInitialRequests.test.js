import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import vue from '@vitejs/plugin-vue';
import { createRenderer, nextTick, ssrContextKey } from 'vue';
import { createPinia, setActivePinia, disposePinia } from 'pinia';
import { createRouter, createMemoryHistory } from 'vue-router';

let server, api, useAuth, useMeta;
const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
const flush = async () => {
  for (let i = 0; i < 10; i++) {
    await new Promise((resolve) => setImmediate(resolve));
    await nextTick();
  }
};
// 真实组件 setup/生命周期与 HTTP 适配器；不渲染表格，不连接业务数据库。
const renderer = createRenderer({
  createComment: () => ({}),
  insert() {},
  remove() {},
  parentNode: () => null,
  nextSibling: () => null,
});
before(async () => {
  globalThis.document = Object.assign(new EventTarget(), { hidden: true });
  server = await createServer({
    configFile: false,
    root: fileURLToPath(new URL('..', import.meta.url)),
    plugins: [vue()],
    server: { middlewareMode: true, watch: null },
    appType: 'custom',
    logLevel: 'error',
  });
  ({ api } = await server.ssrLoadModule('/src/api/http.js'));
  ({ useAuth } = await server.ssrLoadModule('/src/stores/auth.js'));
  ({ useMeta } = await server.ssrLoadModule('/src/stores/meta.js'));
  globalThis.window = new EventTarget();
});
after(async () => {
  await server?.close();
  if (originalDocument) Object.defineProperty(globalThis, 'document', originalDocument);
  else delete globalThis.document;
  if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
  else delete globalThis.window;
});

for (const [path, modulePath, endpoints, manualRefresh = true, props = {}] of [
  ['/orders', '/src/composables/useOrders.js', ['/order-owners', '/orders', '/dashboard']],
  [
    '/purchase-after-sales',
    '/src/views/PurchaseAfterSales.vue',
    ['/purchase-after-sales', '/purchase-after-sales/options'],
  ],
  [
    '/channel-change-tickets',
    '/src/views/ChannelChangeTickets.vue',
    [
      '/channel-change-tickets',
      '/channel-change-tickets/options',
      '/orders/purchase-assignment-summary',
      '/auth/order-table-preferences',
    ],
  ],
  ['/home', '/src/components/home/DailyStatistics.vue', ['/home'], false],
  ['/store-summary', '/src/views/StoreSummary.vue', ['/home'], false],
  ['/tracking', '/src/views/Tracking.vue', ['/orders/tracking-items'], false],
  ['/purchase-statistics', '/src/views/PurchaseStatistics.vue', ['/purchase-statistics'], false],
  ['/sku-sales', '/src/views/SkuSales.vue', ['/purchase-statistics/sku-sales'], false],
  [
    '/external-purchase-orders',
    '/src/views/ExternalPurchaseOrders.vue',
    ['/external-purchase-orders', '/external-purchase-orders/meta'],
    false,
  ],
  [
    '/users',
    '/src/components/ManagementList.vue',
    ['/management/users'],
    false,
    { resource: 'users', title: '账号管理', extraFilters: [] },
  ],
]) {
  test(`${path} 初始化接口各请求一次${manualRefresh ? '，手动刷新仍读取最新配置' : ''}`, async () => {
    const calls = [];
    let option = '采购中';
    api.defaults.adapter = async (config) => {
      calls.push(config.url);
      let data = {
        rows: [],
        total: 0,
        stores: [],
        shops: [],
        fields: [],
        replyActors: [],
        preferences: null,
      };
      if (config.url === '/meta')
        data = { fields: [{ key: 'purchaseStatus', options: [option] }], currentRole: 'admin' };
      if (config.url === '/order-owners') data = [];
      return { data, status: 200, statusText: 'OK', headers: {}, config };
    };
    const pinia = createPinia();
    setActivePinia(pinia);
    useAuth().user = { id: 1, role: 'admin', username: 'admin' };
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path, component: { render: () => null } }],
    });
    // 与实际路由守卫相同：挂载页面前强制获取配置。
    router.beforeEach(() => useMeta().load(true));
    await router.push(path);
    await router.isReady();
    const loaded = await server.ssrLoadModule(modulePath);
    let state;
    const app = renderer.createApp({
      setup(_, context) {
        state = loaded.useOrders ? loaded.useOrders() : loaded.default.setup(props, context);
        return () => null;
      },
    });
    app.use(pinia);
    app.use(router);
    app.provide(ssrContextKey, {});
    try {
      app.mount({});
      await flush();
      assert.equal(calls.filter((url) => url === '/meta').length, 1);
      for (const endpoint of endpoints)
        assert.equal(calls.filter((url) => url === endpoint).length, 1, endpoint);
      if (manualRefresh) {
        option = '采购失败';
        await state.refresh();
        await flush();
        assert.equal(calls.filter((url) => url === '/meta').length, 2);
        assert.deepEqual([...useMeta().fieldMap.purchaseStatus.options], ['采购失败']);
      }
    } finally {
      app.unmount();
      disposePinia(pinia);
    }
  });
}
