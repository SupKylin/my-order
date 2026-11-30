<script setup>
import { computed } from 'vue';
import { useMeta } from '../stores/meta';
import { imageValues } from '../utils/image-values';
import { money, fmtDate } from '../utils/format';
const props = defineProps({ field: Object, value: [String, Number, Boolean, Array, Date] });
const meta = useMeta();
const images = computed(() =>
  props.field.type === 'image' ? imageValues(props.value).map((path) => meta.imageUrl(path)) : [],
);
const display = computed(() => {
  if (props.value == null || props.value === '') return '—';
  if (Array.isArray(props.value)) return props.value.join(' / ') || '—';
  if (props.field.type === 'money') return money(props.value);
  if (props.field.type === 'date') return fmtDate(props.value);
  if (props.field.type === 'datetime') return fmtDate(props.value, true);
  return props.value;
});
</script>
<template>
  <div v-if="images.length" class="external-images">
    <el-image
      v-for="(url, index) in images"
      :key="url"
      :src="url"
      :preview-src-list="images"
      :initial-index="index"
      preview-teleported
      fit="contain"
    />
  </div>
  <a
    v-else-if="field.type === 'url' && /^https?:\/\//i.test(value || '')"
    :href="value"
    target="_blank"
    rel="noopener noreferrer"
    >{{ value }}</a
  >
  <span v-else class="external-value">{{ display }}</span>
</template>
<style scoped>
.external-images {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
  justify-content: center;
}
.external-images .el-image {
  width: 64px;
  height: 64px;
  border-radius: 5px;
}
.external-value,
a {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
</style>
