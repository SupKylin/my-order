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
  component = (await server.ssrLoadModule('/src/components/home/RefundReportChart.vue')).default;
});
after(async () => server?.close());
const months = Array.from({ length: 12 }, (_, i) =>
  new Date(Date.UTC(2026, 10 + i, 1)).toISOString().slice(0, 7),
);
const report = (date, value) => ({
  date,
  month: date.slice(0, 7),
  value,
  status: 'ok',
  start: '2026-10-20',
  end: '2026-11-02',
});
async function mount(t, entries) {
  const props = reactive({
    stores: [{ id: 1, name: '测试店铺', refundReports: { status: 'ok', reports: entries } }],
    period: { startMonth: '2026-11', endMonth: '2027-10', months },
    today: '2026-12-22',
    marketplace: 'US',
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

test('图表显示12个月、两期堆叠、第三期和负值，点击月份可查看账期', async (t) => {
  const { state } = await mount(t, [
    report('2026-11-03', '100.00'),
    report('2026-11-17', '60.00'),
    report('2026-11-30', '-10.00'),
    report('2026-12-01', '0.00'),
  ]);
  assert.equal(state.bars.value.length, 12);
  const first = state.bars.value[0];
  assert.equal(first.value, '150.00');
  assert.equal(first.segments.length, 3);
  const positive = first.segments.filter((s) => s.value > 0),
    negative = first.segments.find((s) => s.value < 0);
  assert.equal(positive[0].y + positive[0].height, state.scale.value.zero);
  assert.equal(negative.y, state.scale.value.zero);
  assert.equal(state.bars.value[1].value, '0.00');
  assert.equal(state.bars.value[2].value, null);
  state.open('2026-11');
  assert.equal(state.detailOpen.value, true);
  assert.equal(state.selected.value.details.length, 3);
  assert.match(state.description(first), /150.00 USD/);
});

test('改变报表起始月关闭旧详情并重算，空/负值图不出现NaN，不按图形绝对值改金额', async (t) => {
  const { props, state } = await mount(t, [report('2026-11-03', '-10.00')]);
  assert.equal(state.data.value.value, '-10.00');
  assert.ok(Number.isFinite(state.scale.value.factor));
  state.open('2026-11');
  props.period = {
    startMonth: '2026-12',
    endMonth: '2027-11',
    months: months.slice(1).concat('2027-11'),
  };
  await nextTick();
  assert.equal(state.detailOpen.value, false);
  assert.equal(state.data.value.value, null);
  props.stores = [];
  await nextTick();
  assert.ok(state.bars.value.every((bar) => Number.isFinite(bar.labelY)));
  assert.equal(state.data.value.reportCount, 0);
});

test('加拿大用采购成功且已退款月数据单独画柱，不使用美国财报或虚构两期', async (t) => {
  const { props, state } = await mount(t, [report('2026-11-03', '99999.00')]);
  props.marketplace = 'CA';
  props.stores[0].canadaRefunds = {
    source: 'canadaPurchaseReturns',
    unknownMonthLines: 0,
    months: [{ month: '2026-11', value: '12.34', orders: 1, refundedLines: 2, excludedLines: 0 }],
  };
  await nextTick();
  assert.equal(state.isCanada.value, true);
  assert.equal(state.data.value.value, '12.34');
  assert.deepEqual([...state.legend.value], ['采购成功且已退款']);
  assert.equal(state.bars.value[0].segments.length, 1);
  assert.equal(state.data.value.reportCount, 0);
  assert.equal(state.data.value.recordCount, 2);
  state.open('2026-11');
  assert.equal(state.selected.value.details[0].orders, 1);
  assert.equal(state.selected.value.details[0].refundedLines, 2);
});
