<script setup>
import { useTrackingLabels } from '../../stores/tracking-labels';
const display = useTrackingLabels();
</script>

<template>
  <el-radio-group
    :model-value="display.mode"
    size="small"
    aria-label="物流单号显示方式"
    @change="display.setMode"
  >
    <el-radio-button value="company">公司使用</el-radio-button>
    <el-radio-button value="screenshot">截图使用</el-radio-button>
  </el-radio-group>
</template>
