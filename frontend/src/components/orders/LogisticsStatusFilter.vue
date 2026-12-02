<script setup>
const model = defineModel();
const statuses = ['待注册', '待发货', '在途中', '已送达', '物流异常'];
</script>

<template>
  <el-select v-model="model" aria-label="物流状态" placeholder="物流状态" clearable>
    <el-option label="全部" value="" />
    <el-option v-for="status in statuses" :key="status" :label="status" :value="status" />
  </el-select>
</template>
