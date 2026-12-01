<script setup>
import { computed } from 'vue';
const props = defineProps({ estimate: Object });
const range = computed(() => {
  const { from, to } = props.estimate || {};
  if (from && to) return from === to ? from : `${from} 至 ${to}`;
  if (from) return `最早 ${from}`;
  if (to) return `最晚 ${to}`;
  return '暂无预计';
});
const sources = {
  carrier: '承运商预报',
  '17track': '17TRACK 预测',
  api: '17TRACK 返回（来源未注明）',
  default: '系统预测 · 默认 10～15 天',
};
</script>

<template>
  <div>{{ range }}</div>
  <small v-if="estimate" class="muted">{{
    estimate.source === 'history'
      ? `系统预测 · 同承运商 ${estimate.samples} 票历史签收`
      : sources[estimate.source]
  }}</small>
</template>
