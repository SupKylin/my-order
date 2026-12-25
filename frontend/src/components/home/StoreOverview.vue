<script setup>
import { computed, ref, watch } from 'vue';
import { Download } from '@element-plus/icons-vue';
import { ElMessage } from 'element-plus';
import RemoteMetric from './RemoteMetric.vue';
import RefundReportChart from './RefundReportChart.vue';
import { settlementSummary } from '../../utils/settlement-summary';
import { businessIssueSummary } from '../../utils/business-issue-summary';
import { PLATFORM_TIME_ZONE } from '../../utils/businessTime';
import { downloadBusinessIssueReport } from '../../api/home';
const props = defineProps({ report: Object, thirdParty: Boolean });
const today = computed(() => props.report?.today || '');
const isCanada = computed(() => props.report?.marketplace === 'CA');
const canadaPerformance = [
  ['onTimeDeliveryRate', '准时送达率 · 90天', '%'],
  ['promiseAccuracy', '实际与承诺配送差 · 90天', '天'],
  ['cancellationRate', '取消率 · 90天', '%'],
  ['sellerResponseRate', '回复率 · 30天', '%'],
  ['contentScore', '内容评分', '分'],
  ['priceMbScore', '价格竞争力 · 30天', '%'],
  ['orders', '完成订单数 · 90天', ''],
  ['activeDays', '活跃天数', '天'],
];
function canadaMetric(summary, key) {
  if (!summary) return undefined;
  const metric = summary.criteria?.[key];
  return {
    ...metric,
    source: 'canadaSellerIncentives',
    status: summary.status === 'error' ? 'error' : metric?.status || 'unavailable',
    statusText: summary.status === 'error' ? undefined : metric?.statusText,
    error: summary.status === 'error' ? summary.error : metric?.error,
    fetchedAt: summary.fetchedAt,
    nextRefreshDate: summary.nextRefreshDate,
  };
}
const page = ref(1),
  pageSize = ref(20);
const reportLoading = ref(false);
const filtered = computed(() =>
  (props.report?.stores || []).filter((row) => Boolean(row.isThirdParty) === props.thirdParty),
);
watch(
  () => props.report,
  () => {
    page.value = 1;
  },
);
const visible = computed(() =>
  filtered.value.slice((page.value - 1) * pageSize.value, page.value * pageSize.value),
);
const ready = computed(() => filtered.value.filter((row) => row.metrics));
const incomplete = computed(
  () => filtered.value.filter((row) => row.snapshotDate !== today.value).length,
);
const settlement = computed(() => settlementSummary(filtered.value, today.value));
const paid = computed(() => settlementSummary(filtered.value, today.value, 'previousPayment'));
const refunds = computed(() =>
  settlementSummary(
    isCanada.value
      ? filtered.value.map((store) => ({ ...store, snapshotDate: today.value }))
      : filtered.value,
    today.value,
    'monthlyRefund',
  ),
);
const issueDefinitions = [
  { key: 'unallocatable', label: '不可分配订单金额', rule: '是否可分配＝否' },
  { key: 'purchaseFailed', label: '采购失败订单金额', rule: '采购状态＝采购失败' },
  { key: 'platformCancelled', label: '平台取消订单金额', rule: '商品行全部为平台已取消状态' },
  {
    key: 'lossMarked',
    label: '人工标记亏损订单金额',
    rule: '已人工标记亏损，金额为订单面额，非实际亏损额',
  },
];
const issueSummary = (key, stores = filtered.value) => businessIssueSummary(stores, key);
const missingOrderTimes = computed(() =>
  filtered.value.reduce((sum, store) => sum + (store.metrics?.missingOrderTime || 0), 0),
);
const issueCards = computed(() => [
  ...issueDefinitions.map(({ key, label, rule }) => {
    const summary = issueSummary(key);
    return {
      label: `${label}（${props.report?.currency || 'USD'}）`,
      value: props.report ? summary.value : '—',
      period: `订单日期：${props.report?.startDate || '—'} 至 ${props.report?.endDate || '—'}（PST）`,
      note: `${summary.orders} 单 / ${summary.items} 条商品明细 · ${rule}；保留已取消、已关闭记录。`,
      ratio: `订单占比 ${summary.orderShare} · 金额占比 ${summary.amountShare}`,
      warning: [
        summary.missingAmounts
          ? `${summary.missingAmounts} 条缺少金额，仅汇总已知金额，金额占比不可用`
          : '',
        summary.missingStores ? `${summary.missingStores} 家未取得统计` : '',
        summary.denominatorMissing ? '期间订单金额不完整，金额占比不可用' : '',
        missingOrderTimes.value
          ? `${missingOrderTimes.value} 条订单明细缺少下单时间，未参与期间统计`
          : '',
      ]
        .filter(Boolean)
        .join('；'),
    };
  }),
  {
    platformRefund: true,
    label: `${isCanada.value ? '加拿大当月退款金额' : '当月已出报表退款金额'}（${props.report?.currency || 'USD'}）`,
    value: refunds.value.value,
    ratio: isCanada.value
      ? '采购成功且已退款 · 按退款完成月统计，不计算下单占比'
      : '按财务报表金额统计；与订单日期口径不同，不计算订单占比',
    period: `${isCanada.value ? '退款完成月份' : '报表月份'}：${today.value ? today.value.slice(0, 7) : '—'} · ${isCanada.value ? '已同步退款明细' : '仅已取得账期'}`,
    note: isCanada.value
      ? `已统计 ${refunds.value.available} 家 · 待核实或历史数据 ${refunds.value.historical} 家；仅限三种采购成功状态和官方已退款同时满足，实际CAD退款按USD 1:1。`
      : `已获取 ${refunds.value.available} 家 · 未获取 ${refunds.value.missing} 家 · 非完整或历史数据 ${refunds.value.historical} 家。财务报表退款净额（含税、冲正抵减），不含采购售后退款。`,
    warning:
      refunds.value.missing || refunds.value.historical
        ? '含缺失、非完整或历史数据，请查看店铺明细提示。'
        : '',
  },
]);
const cards = computed(() => [
  { label: '店铺', value: filtered.value.length, note: `已统计 ${ready.value.length} 家` },
  { label: '期间订单', value: sum('totalOrders'), note: '客户订单号去重' },
  {
    label: `期间销售额（${props.report?.currency || 'USD'}）`,
    value: moneySum('totalSales'),
    note: '商品金额 + 运费，排除取消商品行',
  },
  { label: '昨日订单', value: sum('yesterdayOrders'), note: '所选期间内的 PST 昨日' },
  {
    label: `昨日销售额（${props.report?.currency || 'USD'}）`,
    value: moneySum('yesterdaySales'),
    note: '所选期间内的 PST 昨日',
  },
  {
    label: `待结算金额汇总（${props.report?.currency || 'USD'}）`,
    value: settlement.value.value,
    note: `已获取 ${settlement.value.available} 家 · 未获取 ${settlement.value.missing} 家 · 历史金额 ${settlement.value.historical} 家`,
    persistentNote: true,
  },
  {
    label: `上期平台已支付金额汇总（${props.report?.currency || 'USD'}）`,
    value: paid.value.value,
    note: `已获取 ${paid.value.available} 家 · 未获取 ${paid.value.missing} 家 · 历史金额 ${paid.value.historical} 家；以各店铺报表账期为准，非银行到账`,
    persistentNote: true,
  },
]);
const columns = [
  ['unshippedOrders', '未发货订单', '订单'],
  ['totalOrders', '期间订单量', '订单'],
  ['totalSales', '期间销售额（USD）', '金额'],
  ['yesterdayOrders', '期间内昨日订单量', '订单'],
  ['yesterdaySales', '期间内昨日销售额（USD）', '金额'],
  ['pendingConfirmation', '待确认数', '订单'],
  ['pendingPurchase', '待采购数', '商品明细'],
  ['cancelledOrders', '取消订单数', '订单'],
  ['purchaseSuccess', '采购成功数', '商品明细'],
];
const performance = [
  ['otd', '准时送达率 · 30天'],
  ['vtr', '有效追踪率 · 30天'],
  ['cancellations', '取消率 · 30天'],
  ['srr', '回复率 · 30天'],
  ['negativeFeedback', '差评率 · 60天'],
  ['returns', '退货率 · 60天'],
  ['itemNotReceived', '未收到商品率 · 60天'],
  ['lateShipment', '货运延误率 · 30天'],
];
function sum(key) {
  return ready.value.length ? ready.value.reduce((sum, row) => sum + row.metrics[key], 0) : '—';
}
function moneySum(key) {
  if (!ready.value.length) return '—';
  const cents = ready.value.reduce(
    (sum, row) => sum + BigInt(row.metrics[key].replace('.', '')),
    0n,
  );
  return `${cents / 100n}.${String(cents % 100n).padStart(2, '0')}`;
}
function time(value) {
  return value
    ? new Date(value).toLocaleString('zh-CN', { timeZone: PLATFORM_TIME_ZONE, hour12: false })
    : '等待更新';
}
async function downloadReport() {
  if (!props.report || !filtered.value.length) return;
  reportLoading.value = true;
  try {
    const blob = await downloadBusinessIssueReport({
      marketplace: props.report.marketplace,
      startDate: props.report.startDate,
      endDate: props.report.endDate,
      ownerId: props.report.ownerId || null,
      storeIds: filtered.value.map((store) => store.id),
    });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `业务问题分析报告_${props.report.startDate}_${props.report.endDate}_${props.thirdParty ? '三方店铺' : '自有店铺'}.xlsx`;
    anchor.click();
    URL.revokeObjectURL(url);
    ElMessage.success('分析报告已下载');
  } catch {
    ElMessage.error('分析报告生成失败，请稍后重试');
  } finally {
    reportLoading.value = false;
  }
}
</script>
<template>
  <section class="home-page">
    <div class="home-intro">
      <div>
        <h2>{{ thirdParty ? '三方店铺' : '自有店铺' }} · 概况与绩效</h2>
        <p>订单统计期间：{{ report?.startDate }} 至 {{ report?.endDate }}（PST）</p>
      </div>
    </div>
    <section class="business-issues" aria-label="业务问题金额分析">
      <<<<<<< HEAD <div class="issue-heading">
        <h3>业务问题金额</h3>
        <el-button :icon="Download" :loading="reportLoading" :disabled="!report || !filtered.length"
          @click="downloadReport">下载数据分析报告</el-button>
        </div>
        =======
        <h3>业务问题金额</h3>
        >>>>>>> master
        <div class="home-cards issue-cards">
          <article v-for="card in issueCards" :key="card.label" :class="{ 'refund-card': card.platformRefund }">
            <span>{{ card.label }}</span>
            <strong>{{ card.value }}</strong>
            <small class="persistent-note issue-ratio">{{ card.ratio }}</small>
            <small class="persistent-note">{{ card.period }}</small>
            <small class="persistent-note">{{ card.note }}</small>
            <small v-if="card.warning" class="persistent-note issue-warning">{{
              card.warning
              }}</small>
          </article>
        </div>
        <p class="issue-explanation">
          订单占比＝该类订单数÷所选期间全部订单数（每店按订单号去重）；金额占比＝该类商品明细金额÷期间全部明细金额（含取消订单，不含税）。分类可重叠，不相加为净损失；当前期间无订单或金额为零时占比显示“—”。{{
            isCanada
              ? '加拿大退款按退款完成月份统计，并要求采购成功且已退款。'
              : '平台退款按报表出具月份统计。'
          }}
        </p>
    </section>
    <RefundReportChart :stores="filtered" :period="report?.refundPeriod" :today="today"
      :marketplace="report?.marketplace" />
    <div class="home-cards">
      <article v-for="card in cards" :key="card.label">
        <span>{{ card.label }}</span><strong>{{ card.value }}</strong><small
          :class="{ 'persistent-note': card.persistentNote }">{{ card.note }}</small>
      </article>
    </div>
    <section class="panel management-panel home-table-panel">
      <div class="panel-heading">
        <h2>
          店铺统计 <span class="pill">{{ filtered.length }} 家</span>
        </h2>
        <span class="muted">{{
          incomplete
            ? `${incomplete} 家平台指标尚无今日快照；订单数据已实时统计`
            : '订单实时统计 · 平台指标为今日快照'
        }}</span>
      </div>
      <p class="platform-period-note">
        在线 SKU、绩效及财务指标保留各自平台周期，每日 PST 00:00
        更新，不按订单筛选日期重算；悬停查看来源时间。
      </p>
      <p v-if="isCanada" class="platform-period-note">
        加拿大站使用 Pro Seller 计划的八项指标，考核口径与美国站不同；计划等级以平台返回为准。
      </p>
      <div class="management-table-region">
        <el-table :data="visible" height="100%" row-key="id" empty-text="暂无可查看的店铺">
          <el-table-column label="店铺 / 所属账号" fixed="left" width="190">
            <template #default="{ row }">
              <div class="home-store">
                <strong>{{ row.name }}
                  <el-tag v-if="row.isThirdParty" type="warning" size="small">三方</el-tag></strong><small>{{
                    row.walmartName }}</small><small>{{ row.owner }}</small>
              </div>
            </template>
          </el-table-column>
          <el-table-column label="在线 SKU" width="130"><template #default="{ row }">
              <RemoteMetric :metric="row.remote.publishedSku" />
            </template></el-table-column>
          <el-table-column :label="'待结算金额（USD）'.replace('USD', report?.currency || 'USD')" width="205"><template
              #default="{ row }">
              <RemoteMetric :metric="row.remote.settlement" />
            </template></el-table-column>
          <el-table-column :label="'上期平台已支付金额（USD）'.replace('USD', report?.currency || 'USD')" width="230"><template
              #default="{ row }">
              <RemoteMetric :metric="row.remote.previousPayment" />
            </template></el-table-column>
          <el-table-column v-for="issue in issueDefinitions" :key="issue.key"
            :label="`${issue.label}（${report?.currency || 'USD'}）`" width="270">
            <template #default="{ row }">
              <div class="home-store">
                <span>{{ row.metrics?.[`${issue.key}Amount`] ?? '—' }}</span>
                <small>{{ row.metrics?.[`${issue.key}Orders`] ?? '—' }} 单 /
                  {{ row.metrics?.[`${issue.key}Items`] ?? '—' }} 条明细</small>
                <small>订单占比 {{ issueSummary(issue.key, [row]).orderShare }} · 金额占比
                  {{ issueSummary(issue.key, [row]).amountShare }}</small>
                <small v-if="row.metrics?.[`${issue.key}MissingAmounts`]">{{ row.metrics[`${issue.key}MissingAmounts`]
                  }} 条金额缺失，仅汇总已知金额</small>
              </div>
            </template>
          </el-table-column>
          <el-table-column :label="`${isCanada ? '加拿大当月退款' : '当月已出报表退款'}（${report?.currency || 'USD'}）`"
            width="235"><template #default="{ row }">
              <RemoteMetric :metric="row.remote.monthlyRefund" />
            </template></el-table-column>
          <el-table-column v-if="isCanada" label="加拿大 Pro Seller 计划">
            <el-table-column label="计划等级" width="200">
              <template #default="{ row }">
                <RemoteMetric :metric="row.remote.canadaPerformance" />
              </template>
            </el-table-column>
            <el-table-column v-for="[key, label, unit] in canadaPerformance" :key="key" :label="label" width="175">
              <template #default="{ row }">
                <RemoteMetric :metric="canadaMetric(row.remote.canadaPerformance, key)" :unit="unit" />
              </template>
            </el-table-column>
          </el-table-column>
          <el-table-column v-else label="店铺绩效 · 卖家责任口径">
            <el-table-column v-for="[key, label] in performance" :key="key"
              :label="label.replace('USD', report?.currency || 'USD')" width="150"><template #default="{ row }">
                <RemoteMetric :metric="row.remote[key]" unit="%" />
              </template></el-table-column>
          </el-table-column>
          <el-table-column v-for="[key, label, unit] in columns" :key="key"
            :label="label.replace('USD', report?.currency || 'USD')" :min-width="unit === '金额' ? 165 : 125"
            align="right">
            <template #header><span>{{ label }}</span><small v-if="unit !== '金额'" class="home-unit">{{ unit
                }}</small></template>
            <template #default="{ row }">{{ row.metrics?.[key] ?? '—' }}</template>
          </el-table-column>
          <el-table-column label="数据时间（PST）" width="260"><template #default="{ row }">
              <div class="home-store">
                <span>订单统计：{{ time(row.measuredAt) }}</span><small>平台采集：{{ time(row.remoteMeasuredAt) }}</small><small
                  v-if="row.snapshotDate !== today">{{
                    row.snapshotDate ? '平台指标为历史快照，等待更新' : '平台指标等待采集'
                  }}</small>
                <small v-if="row.metrics?.missingOrderTime">{{ row.metrics.missingOrderTime }} 条缺少接口下单时间，未计入</small>
              </div>
            </template></el-table-column>
        </el-table>
      </div>
      <div class="management-footer">
        <span class="muted">未发货：待确认或已确认；待采购：未审核明细。绩效按卖家责任口径；{{
          isCanada
            ? '加拿大退款要求采购成功且官方已退款，按完成月统计；'
            : '当月退款按财务报表出具月份统计，含税且冲正抵减；'
        }}付款金额以各店铺报表时间为准，非银行到账。</span>
        <el-pagination v-model:current-page="page" v-model:page-size="pageSize" :total="filtered.length"
          :page-sizes="[20, 50, 100]" layout="total, sizes, prev, pager, next" @size-change="page = 1" />
      </div>
    </section>
  </section>
</template>
<style scoped>
.refund-card {
  grid-column: 1 / -1;
}

.issue-ratio {
  font-weight: 600;
}

.business-issues h3 {
  margin: 0 0 12px;
  font-size: 16px;
}

.home-cards.issue-cards {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}

.issue-explanation {
  margin: 10px 0 0;
  font-size: 12px;
  line-height: 1.6;
  color: var(--el-text-color-secondary);
}

.home-cards .issue-warning {
  color: var(--el-color-warning-dark-2);
}

.issue-cards small {
  line-height: 1.6;
}

@media (max-width: 650px) {
  .home-cards.issue-cards {
    grid-template-columns: 1fr;
  }
}

.platform-period-note {
  margin: 0 0 12px;
  color: var(--el-text-color-secondary);
  font-size: 12px;
  line-height: 1.6;
}

.home-page {
  min-height: max(680px, calc(100vh - 180px));
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.home-intro {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 16px;
}

.home-intro h2 {
  font-size: 20px;
  margin: 0 0 4px;
}

.home-intro p {
  margin: 0;
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.home-cards {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 12px;
}

.home-cards article {
  padding: 16px;
  border-radius: 8px;
  background: white;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.home-cards span,
.home-cards small {
  color: var(--el-text-color-secondary);
  font-size: 12px;
}

.home-cards strong {
  font-size: 24px;
  color: var(--el-text-color-primary);
  overflow-wrap: anywhere;
}

.home-table-panel {
  flex: 1 0 480px;
  height: 480px;
}

.home-store {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.home-store small,
.home-unit {
  color: var(--el-text-color-secondary);
  font-size: 11px;
  font-weight: normal;
}

.home-unit {
  display: block;
}

@media (max-width: 1000px) {
  .home-cards {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}

@media (max-height: 700px) {
  .home-cards article {
    padding: 8px 12px;
    gap: 2px;
  }

  .home-cards small:not(.persistent-note) {
    display: none;
  }

  .home-page {
    gap: 10px;
  }
}

@media (max-width: 650px) {
  .home-cards {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .home-cards strong {
    font-size: 19px;
  }
}
</style>
