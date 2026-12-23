<script setup>
import { computed, ref, watch } from 'vue';
import { refundReportSummary, canadaRefundSummary } from '../../utils/refund-report-summary';
const props = defineProps({
  stores: { type: Array, default: () => [] },
  period: Object,
  today: String,
  marketplace: String,
});
const isCanada = computed(() => props.marketplace === 'CA');
const data = computed(() =>
  (isCanada.value ? canadaRefundSummary : refundReportSummary)(
    props.stores,
    props.period,
    props.today,
  ),
);
const legend = computed(() =>
  isCanada.value ? ['采购成功且已退款'] : ['第1期', '第2期', '其他期'],
);
const selectedMonth = ref('');
const detailOpen = ref(false);
const selected = computed(() =>
  data.value.months.find((entry) => entry.month === selectedMonth.value),
);
watch(
  () => props.period?.startMonth,
  () => {
    detailOpen.value = false;
    selectedMonth.value = '';
  },
);
const colors = ['#377fbb', '#56b2a5', '#d59a42'];
const scale = computed(() => {
  let top = 1,
    bottom = 0;
  for (const month of data.value.months) {
    top = Math.max(
      top,
      month.groups.reduce((sum, group) => sum + Number(group.positive), 0),
    );
    bottom = Math.min(
      bottom,
      month.groups.reduce((sum, group) => sum + Number(group.negative), 0),
    );
  }
  const spread = top - bottom;
  return { top, bottom, zero: 38 + (top / spread) * 240, factor: 240 / spread };
});
const ticks = computed(() =>
  Array.from({ length: 5 }, (_, i) => {
    const value = scale.value.top - ((scale.value.top - scale.value.bottom) * i) / 4;
    return {
      value,
      y: 38 + i * 60,
      label: new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 }).format(value),
    };
  }),
);
const bars = computed(() =>
  data.value.months.map((month, i) => {
    let positive = 0,
      negative = 0;
    const segments = [];
    month.groups.forEach((group, phase) => {
      for (const [direction, amount] of [
        ['positive', Number(group.positive)],
        ['negative', Number(group.negative)],
      ]) {
        if (!amount) continue;
        const height = Math.abs(amount) * scale.value.factor;
        const y =
          direction === 'positive'
            ? scale.value.zero - (positive + amount) * scale.value.factor
            : scale.value.zero + Math.abs(negative) * scale.value.factor;
        if (direction === 'positive') positive += amount;
        else negative += amount;
        segments.push({ phase, y, height, value: amount, label: group.label });
      }
    });
    return {
      ...month,
      x: 96 + i * 80,
      segments,
      labelY: Math.max(18, scale.value.zero - positive * scale.value.factor - 9),
    };
  }),
);
function open(month) {
  selectedMonth.value = month;
  detailOpen.value = true;
}
function description(month) {
  return `${month.month}：${month.value == null ? '暂无可用金额' : month.value + ' USD'}；${month.status}；${isCanada.value ? '退款明细' : '报表'}${month.available}${isCanada.value ? '条' : '份'}；点击查看明细`;
}
</script>
<template>
  <section
    class="refund-report panel"
    :aria-label="isCanada ? '加拿大连续12个月采购成功已退款' : '连续12个月财务报表退款'"
  >
    <div class="report-heading">
      <div>
        <h3>{{ isCanada ? '加拿大退款 · 12个月' : '平台退款 · 12个月财务报表' }}</h3>
        <p>
          {{ period?.startMonth || '—' }} 至 {{ period?.endMonth || '—' }} ·
          {{ isCanada ? '按已保存退款完成月份统计（CAD按USD 1:1）' : '按报表出具月份归档（USD）' }}
        </p>
      </div>
      <div class="report-total">
        <small>{{
          isCanada
            ? `符合条件的退款合计 · ${data.recordCount}条明细`
            : `已取得报表合计 · ${data.reportCount}份`
        }}</small
        ><strong>{{ data.value ?? '—' }}</strong>
      </div>
    </div>
    <p v-if="marketplace === 'CA'" class="report-warning">
      仅计入采购成功（未出跟踪号／已出跟踪号／已发货无单号），并且对应官方退款明细为“已退款”的实际退款金额。采购中、采购失败及其他退款状态均不计入。
    </p>
    <p v-if="!isCanada" class="report-note">
      每月一根柱子，各店报表按日期排列后叠加第1期、第2期；第三期及以后计入“其他期”。退款冲正保留负数，显示在零线下方。点击月份查看各店报表。
    </p>
    <div class="report-legend">
      <span v-for="(label, i) in legend" :key="label"
        ><i :style="{ background: colors[i] }" />{{ label }}</span
      >
    </div>
    <div class="report-scroll">
      <svg
        viewBox="0 0 1080 375"
        role="img"
        :aria-label="
          isCanada ? '按退款完成月份统计的加拿大退款柱状图' : '按报表月份堆叠的退款金额柱状图'
        "
      >
        <text x="12" y="22" class="axis">USD</text>
        <g v-for="tick in ticks" :key="tick.y">
          <line x1="56" x2="1055" :y1="tick.y" :y2="tick.y" stroke="#e7edf2" />
          <text x="50" :y="tick.y + 4" text-anchor="end" class="status">{{ tick.label }}</text>
        </g>
        <line x1="56" x2="1055" :y1="scale.zero" :y2="scale.zero" stroke="#9aabb7" />

        <g
          v-for="bar in bars"
          :key="bar.month"
          tabindex="0"
          role="button"
          :aria-label="description(bar)"
          @click="open(bar.month)"
          @keydown.enter="open(bar.month)"
          @keydown.space.prevent="open(bar.month)"
        >
          <title>{{ description(bar) }}</title>
          <rect
            :x="bar.x - 34"
            y="28"
            width="68"
            height="315"
            fill="transparent"
            class="month-target"
          />
          <rect
            v-for="(segment, i) in bar.segments"
            :key="i"
            :x="bar.x - 23"
            :y="segment.y"
            width="46"
            :height="segment.height"
            :fill="colors[segment.phase]"
          >
            <title>{{ bar.month }} {{ segment.label }}：{{ segment.value }} USD</title>
          </rect>
          <text :x="bar.x" :y="bar.labelY" text-anchor="middle" class="amount">
            {{ bar.value ?? '—' }}
          </text>
          <text :x="bar.x" y="310" text-anchor="middle" class="axis">{{ bar.month }}</text>
          <text :x="bar.x" y="331" text-anchor="middle" class="status">
            {{
              isCanada
                ? bar.month > (today || '').slice(0, 7)
                  ? '未来月份'
                  : `${bar.available}条已退款`
                : bar.available
                  ? `已取${bar.available}份`
                  : bar.month > (today || '').slice(0, 7)
                    ? '待出报表'
                    : '未取得'
            }}
          </text>
          <text
            v-if="
              (bar.missing || bar.staleStores || bar.fewerThanTwo) && (isCanada || bar.available)
            "
            :x="bar.x"
            y="350"
            text-anchor="middle"
            class="status warning"
          >
            待补齐/核对
          </text>
        </g>
      </svg>
    </div>
    <p v-if="isCanada" class="report-note">
      按当前采购状态和已同步关联的退款明细计算，使用实际退款金额，按保存的完成时间归月；不按订单金额估算、不计采购售后退款，不跟随上方下单日期筛选。缺金额、币种异常或缺完成时间的记录会提示并排除。此为加拿大业务统计，不是两期财务报表；旧订单本月退款同样计入。
    </p>
    <p v-else class="report-note">
      退款金额来自财务报表的 Refund
      商品款、运费及税费，退款冲正抵减，不含佣金返还、代扣税等结算调整。未取得的账期不按0处理，单期未出齐不代表整月最终金额；不跟随上方订单日期范围变化。未重新按退货完成时间或下单时间分月。
    </p>
    <el-dialog
      v-model="detailOpen"
      :title="`${selectedMonth} · ${isCanada ? '加拿大退款统计' : '退款报表明细'}`"
      width="min(1000px, 96vw)"
      append-to-body
    >
      <template v-if="selected">
        <p v-if="isCanada">
          {{ selected.status }} · {{ selected.available }}条已退款明细 ·
          {{ selected.missing }}条待核实（含月份不明记录） · {{ selected.staleStores }}家未取得统计
        </p>
        <p v-else>
          {{ selected.status }} · 已取 {{ selected.available }} 份 · 缺失/异常
          {{ selected.missing }} 份 · 少于两期 {{ selected.fewerThanTwo }} 家 · 目录未更新/未获取
          {{ selected.staleStores }} 家
        </p>
        <el-table
          :data="selected.details"
          max-height="440"
          :empty-text="isCanada ? '暂无符合条件的已同步退款' : '尚未取得该月报表，不能视为退款为零'"
        >
          <el-table-column prop="storeName" label="店铺" min-width="150" />
          <el-table-column v-if="!isCanada" prop="phase" label="期次" width="90" />
          <el-table-column v-if="!isCanada" prop="date" label="报表日期" width="120" />
          <el-table-column v-if="!isCanada" label="账期" min-width="210"
            ><template #default="{ row }"
              >{{ row.start || '—' }} 至 {{ row.end || '—' }}</template
            ></el-table-column
          >
          <el-table-column v-if="isCanada" prop="orders" label="订单数" width="100" />
          <el-table-column v-if="isCanada" prop="refundedLines" label="已退款明细" width="120" />
          <el-table-column label="退款（USD）" width="140" align="right"
            ><template #default="{ row }">{{ row.value ?? '—' }}</template></el-table-column
          >
          <el-table-column label="状态" min-width="220"
            ><template #default="{ row }">{{
              row.error ||
              (isCanada ? row.status : row.historical ? '历史报表 · 目录更新失败' : '已取得')
            }}</template></el-table-column
          >
        </el-table>
      </template>
    </el-dialog>
  </section>
</template>
<style scoped>
.refund-report {
  padding: 20px;
}
.report-heading {
  display: flex;
  justify-content: space-between;
  gap: 20px;
  align-items: start;
}
h3 {
  margin: 0 0 8px;
  font-size: 17px;
}
.report-heading p,
.report-note {
  font-size: 12px;
  line-height: 1.7;
  color: var(--el-text-color-secondary);
}
.report-total {
  display: flex;
  flex-direction: column;
  gap: 6px;
  text-align: right;
}
.report-total strong {
  font-size: 26px;
}
.report-total small {
  white-space: nowrap;
  color: var(--el-text-color-secondary);
}
.report-legend {
  display: flex;
  gap: 20px;
  font-size: 12px;
  margin: 18px 0 6px;
}
.report-legend span {
  display: flex;
  align-items: center;
  gap: 6px;
}
.report-legend i {
  width: 12px;
  height: 12px;
  border-radius: 3px;
}
.report-scroll {
  overflow-x: auto;
}
svg {
  width: 100%;
  min-width: 900px;
  display: block;
}
.axis,
.amount {
  font-size: 12px;
  fill: #394c5d;
}
.status {
  font-size: 11px;
  fill: #71808e;
}
.warning {
  fill: #9b681b;
}
.report-warning {
  color: #9b681b;
  font-size: 13px;
}
.month-target {
  cursor: pointer;
}
g:focus .month-target {
  stroke: #377fbb;
  stroke-width: 1;
}
@media (max-width: 650px) {
  .refund-report {
    padding: 14px;
  }
  .report-heading {
    flex-direction: column;
  }
  .report-total {
    text-align: left;
  }
}
</style>
