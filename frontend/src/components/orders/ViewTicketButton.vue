<script setup>
defineProps({ unreadCount: { type: Number, required: true } });
</script>

<template>
  <el-button
    link
    type="primary"
    :aria-label="unreadCount ? `查看工单，${unreadCount} 条未读消息` : '查看工单'"
  >
    <span class="ticket-label">
      查看工单<sup v-if="unreadCount > 0" class="unread-count" aria-hidden="true">{{
        unreadCount > 99 ? '99+' : unreadCount
      }}</sup>
    </span>
  </el-button>
</template>

<style scoped>
.ticket-label {
  display: inline-flex;
  align-items: center;
  padding-top: 5px;
  white-space: nowrap;
}
.unread-count {
  align-self: flex-start;
  margin: -5px 0 0 1px;
  box-sizing: border-box;
  min-width: 16px;
  height: 16px;
  padding: 0 4px;
  border-radius: 999px;
  background: #d93630;
  color: white;
  font-size: 11px;
  font-weight: 600;
  line-height: 16px;
  text-align: center;
  font-variant-numeric: tabular-nums;
}
</style>
