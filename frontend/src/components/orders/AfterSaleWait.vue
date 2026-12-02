<script setup>
import { computed } from 'vue';
import { afterSaleWait } from '../../utils/waitingTime';
const props = defineProps({ ticket: Object, now: Number });
const waiting = computed(() => afterSaleWait(props.ticket, props.now));
</script>

<template>
  <el-tag v-if="waiting" :type="waiting.type" size="small" style="margin: 4px">{{
    waiting.text
  }}</el-tag>
</template>
