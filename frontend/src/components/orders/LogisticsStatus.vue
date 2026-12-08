<script setup>
defineProps({ status: String, reasons: Array, badge: Boolean });
const tagTypes = { 待发货: 'warning', 在途中: 'primary', 已送达: 'success', 物流异常: 'danger' };
</script>

<template>
  <el-tooltip
    v-if="status === '物流异常' && reasons?.length"
    :content="reasons.join('；')"
    placement="top"
  >
    <el-tag v-if="badge" type="danger" size="small" tabindex="0">{{ status }}</el-tag>
    <span v-else tabindex="0">{{ status }}</span>
  </el-tooltip>
  <el-tag v-else-if="badge" :type="tagTypes[status] || 'info'" size="small">{{ status }}</el-tag>
  <span v-else>{{ status || '—' }}</span>
</template>
