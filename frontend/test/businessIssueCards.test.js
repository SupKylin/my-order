import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import vue from '@vitejs/plugin-vue';
import { createRenderer, reactive, ssrContextKey, nextTick } from 'vue';

let server, component;
const renderer = createRenderer({
  createComment: () => ({}),
  insert() {},
  remove() {},
  parentNode: () => null,
  nextSibling: () => null,
});
before(async () => {
  server = await createServer({
    configFile: false,
    root: fileURLToPath(new URL('..', import.meta.url)),
    plugins: [vue()],
    server: { middlewareMode: true, watch: null },
    appType: 'custom',
    logLevel: 'error',
  });
  component = (await server.ssrLoadModule('/src/components/home/StoreOverview.vue')).default;
});
after(async () => {
  await server?.close();
});
const store = (id, isThirdParty = false) => ({
  id,
  isThirdParty,
  snapshotDate: '2026-12-22',
  metrics: {
    totalOrders: 10,
    periodOrderAmount: '100.00',
    periodMissingAmounts: 0,
    ...Object.fromEntries(
      ['purchaseFailed', 'platformCancelled', 'lossMarked'].flatMap((key) => [
        [`${key}Amount`, '0.00'],
        [`${key}Orders`, 0],
        [`${key}Items`, 0],
        [`${key}MissingAmounts`, 0],
      ]),
    ),
    unallocatableAmount: '10.00',
    unallocatableOrders: 1,
    unallocatableItems: 2,
    unallocatableMissingAmounts: 0,
    missingOrderTime: 0,
  },
  remote: { monthlyRefund: { value: '3.00', status: 'ok' } },
});
async function mount(t, stores) {
  const props = reactive({
    thirdParty: false,
    report: {
      stores,
      today: '2026-12-22',
      startDate: '2026-11-22',
      endDate: '2026-12-21',
      currency: 'USD',
    },
  });
  let state;
  const app = renderer.createApp({
    setup(_, context) {
      state = component.setup(props, context);
      return () => null;
    },
  });
  app.provide(ssrContextKey, {});
  app.mount({});
  t.after(() => app.unmount());
  await nextTick();
  return { props, state };
}

test('实际概况组件分开显示两类金额，分组/筛选变化重算，翻页不会只统计当前页', async (t) => {
  const { props, state } = await mount(t, [
    ...Array.from({ length: 26 }, (_, i) => store(i)),
    store(27, true),
  ]);
  assert.equal(state.issueCards.value.length, 5);
  assert.match(state.issueCards.value[0].label, /不可分配订单金额/);
  assert.equal(state.issueCards.value[0].value, '260.00');
  assert.match(state.issueCards.value[0].ratio, /订单占比 10.00% · 金额占比 10.00%/);
  assert.equal(state.issueCards.value[4].value, '78.00');
  assert.match(state.issueCards.value[0].period, /2026-11-22 至 2026-12-21/);
  assert.match(state.issueCards.value[4].period, /2026-12-01 至最近采集/);
  state.page.value = 2;
  assert.equal(state.visible.value.length, 6);
  assert.equal(state.issueCards.value[0].value, '260.00');
  props.thirdParty = true;
  await nextTick();
  assert.equal(state.issueCards.value[0].value, '10.00');
  assert.equal(state.issueCards.value[4].value, '3.00');
  props.thirdParty = false;
  props.report = {
    ...props.report,
    stores: [store(2)],
    startDate: '2026-12-10',
    endDate: '2026-12-10',
  };
  await nextTick();
  assert.equal(state.page.value, 1);
  assert.equal(state.issueCards.value[0].value, '10.00');
  assert.match(state.issueCards.value[0].period, /2026-12-10 至 2026-12-10/);
  assert.match(state.issueCards.value[4].period, /2026-12-01/);
});

test('缺失金额、下单时间和历史退款在组件中明确提示，不显示伪零', async (t) => {
  const unknown = store(1);
  Object.assign(unknown.metrics, {
    unallocatableAmount: null,
    unallocatableItems: 1,
    unallocatableMissingAmounts: 1,
    missingOrderTime: 2,
  });
  unknown.remote.monthlyRefund.status = 'partial';
  const { props, state } = await mount(t, [unknown]);
  assert.equal(state.issueCards.value[0].value, '—');
  assert.match(state.issueCards.value[0].warning, /1 条缺少金额/);
  assert.match(state.issueCards.value[0].warning, /2 条订单明细缺少下单时间/);
  assert.match(state.issueCards.value[4].warning, /非完整/);
  props.report = null;
  await nextTick();
  assert.equal(state.issueCards.value[0].value, '—');
});

test('保留原有七张概况卡、退款总额、订单统计列和八项绩效定义', async (t) => {
  const own = store(1),
    third = store(2, true);
  Object.assign(own.metrics, {
    totalOrders: 10,
    totalSales: '123.45',
    yesterdayOrders: 2,
    yesterdaySales: '20.10',
  });
  own.remote.settlement = { value: '50.00', status: 'ok' };
  own.remote.previousPayment = { value: '40.00', status: 'ok' };
  const { state } = await mount(t, [own, third]);
  assert.deepEqual(
    state.cards.value.map(({ label, value }) => [label, value]),
    [
      ['店铺', 1],
      ['期间订单', 10],
      ['期间销售额（USD）', '123.45'],
      ['昨日订单', 2],
      ['昨日销售额（USD）', '20.10'],
      ['待结算金额汇总（USD）', '50.00'],
      ['上期平台已支付金额汇总（USD）', '40.00'],
    ],
  );
  assert.equal(state.issueCards.value.find((card) => card.platformRefund).value, '3.00');
  assert.deepEqual(
    state.columns.map(([key]) => key),
    [
      'unshippedOrders',
      'totalOrders',
      'totalSales',
      'yesterdayOrders',
      'yesterdaySales',
      'pendingConfirmation',
      'pendingPurchase',
      'cancelledOrders',
      'purchaseSuccess',
    ],
  );
  assert.equal(state.performance.length, 8);
  assert.equal(state.canadaPerformance.length, 8);
});
