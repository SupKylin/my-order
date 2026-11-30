<script setup>
import { ref, computed, watch, onBeforeUnmount } from 'vue';
import { api } from '../../api/http';
import { useMeta } from '../../stores/meta';
import OrderCell from './OrderCell.vue';
import WalmartDetails from './WalmartDetails.vue';
import ReturnDetails from './ReturnDetails.vue';
import ProfitDetails from './ProfitDetails.vue';
import { orderColumns } from './orderColumns';
const props = defineProps({ itemId: Number, revision: Object });
const meta = useMeta();
const displayFields = computed(() => {
  const columns = orderColumns(meta.fields);
  const keys = new Set(columns.map((field) => field.key));
  return [...columns, ...meta.fields.filter((field) => !field.retired && !keys.has(field.key))];
});
const expanded = ref(false),
  row = ref(null),
  busy = ref(false),
  failed = ref(false);
let request = 0;
async function load() {
  const current = ++request;
  busy.value = true;
  failed.value = false;
  row.value = null;
  try {
    const data = await api.get(`/orders/${props.itemId}`);
    if (current === request) row.value = data;
  } catch {
    if (current === request) failed.value = true;
  } finally {
    if (current === request) busy.value = false;
  }
}
watch([expanded, () => props.revision], () => {
  if (expanded.value) load();
});
onBeforeUnmount(() => request++);
</script>
<template>
  <details class="order-details" @toggle="expanded = $event.target.open">
    <summary>订单全部信息（点击展开）</summary>
    <div v-if="expanded" v-loading="busy" class="order-content">
      <el-alert v-if="failed" title="订单信息加载失败，请重试" type="warning" :closable="false">
        <el-button link type="primary" @click="load">重新加载</el-button>
      </el-alert>
      <template v-if="row">
        <el-descriptions :column="2" border>
          <el-descriptions-item
            v-for="field in displayFields"
            :key="field.key"
            :label="field.label"
          >
            <OrderCell :row="row" :field="field" :warning-now="Date.now()" />
          </el-descriptions-item>
        </el-descriptions>
        <WalmartDetails v-if="row.walmart" :value="row.walmart" />
        <ReturnDetails v-if="row.returnInfo?.lines?.length" :value="row.returnInfo" />
        <ProfitDetails :row="row" />
      </template>
    </div>
  </details>
</template>
<style scoped>
.order-details {
  margin-bottom: 12px;
}
summary {
  cursor: pointer;
  color: var(--el-color-primary);
}
.order-content {
  min-height: 50px;
  margin-top: 12px;
  overflow-wrap: anywhere;
}
.order-content :deep(.el-descriptions__table) {
  table-layout: fixed;
}
</style>
