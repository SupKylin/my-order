<script setup>
import { onMounted, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { storeApi } from '../../api/stores';

const props = defineProps({ store: { type: Object, required: true } });
const emit = defineEmits(['close', 'saved']);
const settings = ref(null);
const selected = ref([]);
const loading = ref(false);
const saving = ref(false);
async function load() {
  loading.value = true;
  try {
    const result = await storeApi.operators(props.store.id);
    settings.value = result;
    selected.value = [...result.operatorIds];
  } finally {
    loading.value = false;
  }
}
async function save() {
  if (!settings.value || saving.value) return;
  saving.value = true;
  try {
    await storeApi.saveOperators(props.store.id, {
      operatorIds: selected.value,
      previousIds: settings.value.operatorIds,
    });
    ElMessage.success('店铺可视运营已保存');
    emit('saved');
  } catch (error) {
    if (error.response?.status === 409) await load();
  } finally {
    saving.value = false;
  }
}
onMounted(load);
</script>

<template>
  <el-dialog
    :model-value="true"
    title="分配运营"
    width="min(520px, 94vw)"
    :close-on-click-modal="false"
    :close-on-press-escape="!saving"
    :show-close="!saving"
    @close="emit('close')"
  >
    <div v-loading="loading">
      <p>{{ store.systemStoreName }} · 原负责人：{{ store.owner?.displayName || '未绑定' }}</p>
      <el-form label-position="top" @submit.prevent="save">
        <el-form-item label="附加运营">
          <el-select
            v-model="selected"
            multiple
            filterable
            clearable
            style="width: 100%"
            :disabled="!settings || saving"
            placeholder="选择或移除运营账号"
          >
            <el-option
              v-for="user in settings?.accounts || []"
              :key="user.id"
              :value="user.id"
              :label="`${user.displayName} · ${user.username}${user.active ? '' : '（已停用）'}`"
              :disabled="
                (!user.active || user.id === settings.ownerId) && !selected.includes(user.id)
              "
            />
          </el-select>
        </el-form-item>
      </el-form>
      <p class="muted">
        所选账号可按运营权限查看财务数据并处理本店业务。删除账号标签后保存，即可撤销该项授权。
      </p>
    </div>
    <template #footer>
      <el-button :disabled="saving" @click="emit('close')">取消</el-button>
      <el-button v-if="!settings && !loading" @click="load">重试</el-button>
      <el-button type="primary" :disabled="!settings || loading" :loading="saving" @click="save"
        >保存</el-button
      >
    </template>
  </el-dialog>
</template>
