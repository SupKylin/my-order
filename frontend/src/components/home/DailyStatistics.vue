<script setup>
import { computed, onMounted, ref, watch } from 'vue';
import { Refresh, Search } from '@element-plus/icons-vue';
import { loadHomeReport } from '../../api/home';
import StoreOwnerSelect from './StoreOwnerSelect.vue';
import BusinessDatePicker from '../BusinessDatePicker.vue';

const props = defineProps({ byStore: Boolean, managed: Boolean, sharedReport: Object });
const marketplace = ref('US');
const loading = ref(false),
  localReport = ref(null);
const report = computed(() => (props.managed ? props.sharedReport : localReport.value));
watch(
  () => props.sharedReport,
  () => {
    page.value = 1;
  },
);
const storeIds = ref([]),
  ownerId = ref(null),
  dates = ref([]);
const applied = ref({ storeIds: [], ownerId: null, dates: [] });
const datePicker = ref(null);
const page = ref(1),
  pageSize = ref(50);
const columns = [
  ['totalSales', '总销售额（USD）', 155],
  ['totalOrders', '总订单数', 110],
  ['wfsOrders', 'WFS订单数', 115],
  ['reviewed', '已审核', 100],
  ['unallocatable', '不可分配', 110],
  ['purchasing', '采购中', 100],
  ['purchaseFailed', '采购失败', 110],
  ['virtualShipped', '虚拟单号发货', 145],
];
const filtered = computed(() => {
  const source = (props.byStore ? report.value?.dailyStores : report.value?.daily) || [];
  const ownerStores = new Set(
    (report.value?.stores || [])
      .filter((store) => store.ownerId === applied.value.ownerId)
      .map((store) => store.id),
  );
  return source.filter(
    (row) =>
      (!props.byStore ||
        !applied.value.storeIds.length ||
        applied.value.storeIds.includes(row.storeId)) &&
      (!props.byStore || !applied.value.ownerId || ownerStores.has(row.storeId)) &&
      (!applied.value.dates?.length ||
        (row.date >= applied.value.dates[0] && row.date <= applied.value.dates[1])),
  );
});
const visible = computed(() =>
  filtered.value.slice((page.value - 1) * pageSize.value, page.value * pageSize.value),
);
const incomplete = computed(() => filtered.value.some((row) => !row.ready));
function query() {
  if (datePicker.value && !datePicker.value.validate(dates.value)) return;
  applied.value = {
    storeIds: [...(storeIds.value || [])],
    ownerId: ownerId.value,
    dates: [...(dates.value || [])],
  };
  page.value = 1;
}
function reset() {
  storeIds.value = [];
  ownerId.value = null;
  dates.value = [];
  query();
}
async function load() {
  if (loading.value) return;
  loading.value = true;
  try {
    localReport.value = await loadHomeReport({ marketplace: marketplace.value });
    page.value = Math.min(
      page.value,
      Math.max(1, Math.ceil(filtered.value.length / pageSize.value)),
    );
  } catch {
    // 请求拦截器显示错误，保留上次成功加载的统计。
  } finally {
    loading.value = false;
  }
}
onMounted(() => {
  if (!props.managed) load();
});
</script>

<template>
  <section v-loading="loading" class="panel management-panel daily-statistics">
    <div class="panel-heading">
      <div>
        <h2>{{ byStore ? '每日店铺订单统计' : '每日订单汇总' }}</h2>
        <p class="daily-description">
          <template v-if="managed">{{ report?.startDate }} 至 {{ report?.endDate }}</template
          ><template v-else>最近 30 天（含今天）</template> · 按美西标准时间 PST（UTC−8）统计 ·
          进入页面或刷新时实时计算
          <span v-if="byStore"> · 同日按销售额从高到低排列</span>
        </p>
      </div>
      <el-button v-if="!managed" :icon="Refresh" :loading="loading" @click="load"
        >刷新统计</el-button
      >
    </div>
    <div v-if="!managed" class="management-filters">
      <el-select
        v-model="marketplace"
        aria-label="统计站点"
        style="width: 180px"
        :disabled="loading"
        @change="load"
      >
        <el-option label="美国站（USD）" value="US" /><el-option
          label="加拿大站（按 USD 1:1 核算）"
          value="CA"
        />
      </el-select>
      <StoreOwnerSelect v-if="byStore" v-model="ownerId" :stores="report?.stores || []" />
      <el-select
        v-if="byStore"
        v-model="storeIds"
        class="daily-store-filter"
        multiple
        collapse-tags
        collapse-tags-tooltip
        clearable
        filterable
        placeholder="全部店铺"
        aria-label="店铺筛选"
      >
        <el-option
          v-for="store in report?.stores || []"
          :key="store.id"
          :value="store.id"
          :label="`${store.name}${store.isThirdParty ? '（三方）' : ''}`"
        />
      </el-select>
      <BusinessDatePicker
        ref="datePicker"
        policy="storeSummary"
        :min-date="report?.startDate"
        :max-date="report?.endDate"
        v-model="dates"
        type="daterange"
        value-format="YYYY-MM-DD"
        range-separator="至"
        start-placeholder="统计开始日期"
        end-placeholder="统计结束日期"
        class="daily-date-filter"
      />
      <el-button type="primary" plain :icon="Search" @click="query">查询</el-button>
      <el-button @click="reset">重置</el-button>
      <span v-if="report" class="muted"
        >统计范围：{{ report.startDate }} 至 {{ report.endDate }}</span
      >
    </div>
    <el-alert
      v-if="incomplete"
      class="daily-alert"
      type="info"
      :closable="false"
      show-icon
      title="部分店铺订单统计暂不可用，请点击刷新重试。"
    />
    <div class="management-table-region">
      <el-table
        :data="visible"
        height="100%"
        :row-key="(row) => (byStore ? `${row.date}:${row.storeId}` : row.date)"
        stripe
        empty-text="当前条件下暂无统计数据"
      >
        <el-table-column prop="date" label="统计日期" width="125" fixed="left" />
        <el-table-column
          v-if="byStore"
          prop="name"
          label="店铺名"
          width="190"
          fixed="left"
          show-overflow-tooltip
          ><template #default="{ row }"
            >{{ row.name }}
            <el-tag v-if="row.isThirdParty" size="small" type="warning">三方</el-tag></template
          ></el-table-column
        >
        <el-table-column label="按订单日期统计" align="center">
          <el-table-column
            v-for="[key, label, width] in columns"
            :key="key"
            :label="label.replace('USD', report?.currency || 'USD')"
            :min-width="width"
            align="right"
          >
            <template #default="{ row }">
              <el-tooltip
                v-if="row[key] == null"
                :content="
                  !row.ready
                    ? '当前店铺订单统计暂不可用，请刷新重试'
                    : row.refundMessage || '未取得完整的官方财务对账记录'
                "
                placement="top"
              >
                <span class="muted">{{
                  !row.ready ? '等待更新' : row.refundStatus === 'pending' ? '待出报表' : '暂不可用'
                }}</span>
              </el-tooltip>
              <el-tooltip
                v-else-if="key === 'refundAmount'"
                :content="row.refundMessage"
                placement="top"
              >
                <span class="refund-value">
                  {{ row[key] }}
                  <small v-if="row.refundStatus === 'partial'">已出报表 · 非最终</small>
                  <small v-if="row.refundAsOf">账期截至 {{ row.refundAsOf }}</small>
                </span>
              </el-tooltip>
              <span v-else>{{ row[key] }}</span>
            </template>
          </el-table-column>
        </el-table-column>
      </el-table>
    </div>
    <div class="management-footer daily-footer">
      <span class="muted"
        >订单 / WFS
        按店铺＋客户订单号去重；状态按商品明细计数。销售额排除取消行；当月退款见店铺概况与绩效。数据自
        2026-10-01 接入起。</span
      >
      <el-pagination
        v-model:current-page="page"
        v-model:page-size="pageSize"
        :total="filtered.length"
        :page-sizes="[20, 50, 100]"
        layout="total, sizes, prev, pager, next"
        @size-change="page = 1"
      />
    </div>
  </section>
</template>

<style scoped>
.refund-value {
  display: inline-flex;
  flex-direction: column;
  line-height: 1.6;
}
.refund-value small {
  color: var(--el-text-color-secondary);
  font-size: 11px;
}
.daily-statistics {
  height: 100%;
  min-height: 0;
}
.daily-description {
  margin: 6px 0 0;
  font-size: 12px;
  color: var(--el-text-color-secondary);
}
.daily-store-filter {
  width: 180px;
}
.daily-date-filter {
  max-width: 310px;
}
.daily-alert {
  flex-shrink: 0;
  margin-bottom: 12px;
}
.daily-footer {
  gap: 16px;
}
.daily-footer > .muted {
  line-height: 1.6;
}
</style>
