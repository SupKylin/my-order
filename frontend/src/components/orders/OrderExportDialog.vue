<script setup>
import { ref, toRef } from 'vue';
import { useTrackingLabels } from '../../stores/tracking-labels';
import { Rank } from '@element-plus/icons-vue';
import { ElMessage } from 'element-plus';
import { useColumnDragSort } from '../../composables/useColumnDragSort';

const display = useTrackingLabels();
const columnLabel = (column) => display.labels[column.key] ?? column.header;
const props = defineProps({
  columns: { type: Array, required: true },
  selected: { type: Array, required: true },
  saving: Boolean,
});
const emit = defineEmits(['close', 'export']);
const rows = ref([...props.columns]);
const checked = ref([...props.selected]);
const { dragging, target, start, over, leave, drop, stop, moveByKey } = useColumnDragSort(
  rows,
  toRef(props, 'saving'),
);

function submit() {
  if (!checked.value.length) return ElMessage.warning('至少选择一个导出字段');
  emit('export', {
    exportOrder: rows.value.map(({ key }) => key),
    exportFields: rows.value.filter(({ key }) => checked.value.includes(key)).map(({ key }) => key),
  });
}
</script>

<template>
  <el-dialog
    :model-value="true"
    title="选择导出字段"
    width="600px"
    class="column-settings-dialog order-export-dialog"
    :close-on-click-modal="!saving"
    :close-on-press-escape="!saving"
    :show-close="!saving"
    @close="emit('close')"
  >
    <div class="column-settings-toolbar">
      <span class="muted">已选择 {{ checked.length }} / {{ rows.length }} 个字段</span>
      <div>
        <el-button text :disabled="saving" @click="checked = rows.map(({ key }) => key)"
          >全选</el-button
        >
        <el-button
          text
          :disabled="saving"
          @click="checked = rows.filter(({ key }) => !checked.includes(key)).map(({ key }) => key)"
          >反选</el-button
        >
      </div>
    </div>
    <p class="column-order-hint muted">
      拖动左侧手柄调整 Excel 字段顺序；勾选状态和排序会记住到当前账号。
    </p>
    <el-checkbox-group
      v-model="checked"
      class="column-settings-list"
      :disabled="saving"
      @dragover="over"
      @dragleave="leave"
      @drop="drop"
    >
      <div
        v-for="(column, index) in rows"
        :key="column.key"
        class="column-order-row"
        :data-column="column.key"
        :class="{
          'is-dragging': dragging === column.key,
          'drop-before': target?.key === column.key && !target.after,
          'drop-after': target?.key === column.key && target.after,
        }"
      >
        <button
          type="button"
          class="column-drag-handle"
          :draggable="!saving"
          :disabled="saving"
          :aria-label="`拖动排序：${columnLabel(column)}`"
          title="拖动调整顺序，也可聚焦后按上下方向键"
          @dragstart="start($event, column)"
          @dragend="stop"
          @keydown.up.prevent="moveByKey(index, -1)"
          @keydown.down.prevent="moveByKey(index, 1)"
        >
          <el-icon><Rank /></el-icon>
        </button>
        <el-checkbox :value="column.key">{{ columnLabel(column) }}</el-checkbox>
      </div>
    </el-checkbox-group>
    <template #footer>
      <el-button :disabled="saving" @click="emit('close')">取消</el-button>
      <el-button type="primary" :loading="saving" @click="submit">导出</el-button>
    </template>
  </el-dialog>
</template>

<style scoped>
.column-order-hint {
  margin: 0 0 12px;
  line-height: 1.6;
}
.column-order-row {
  position: relative;
  display: flex;
  align-items: center;
  gap: 12px;
  min-height: 40px;
  border-bottom: 1px solid var(--el-border-color-lighter);
}
.column-order-row .el-checkbox {
  flex: 1;
  min-width: 0;
  margin-right: 0;
}
.column-drag-handle {
  display: inline-flex;
  width: 28px;
  height: 28px;
  flex: 0 0 28px;
  align-items: center;
  justify-content: center;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--el-text-color-secondary);
  font-size: 16px;
  cursor: grab;
}
.column-drag-handle:hover,
.column-drag-handle:focus-visible {
  color: var(--el-color-primary);
  background: var(--el-color-primary-light-9);
}
.column-drag-handle:active {
  cursor: grabbing;
}
.column-drag-handle:disabled {
  cursor: not-allowed;
}
.is-dragging {
  opacity: 0.45;
}
.drop-before::before,
.drop-after::after {
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  height: 2px;
  background: var(--el-color-primary);
  pointer-events: none;
}
.drop-before::before {
  top: 0;
}
.drop-after::after {
  bottom: 0;
}
</style>
