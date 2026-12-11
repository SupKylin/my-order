<script setup>
import StoreOperatorsDialog from '../components/stores/StoreOperatorsDialog.vue';
import ManagementList from '../components/ManagementList.vue';
import { defineAsyncComponent, reactive, ref } from 'vue';
import { Plus } from '@element-plus/icons-vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { storeApi } from '../api/stores';
import { api } from '../api/http';
import { fmtDate } from '../utils/format';

const list = ref(null);
const WalmartSyncDialog = defineAsyncComponent(
  () => import('../components/stores/WalmartSyncDialog.vue'),
);
const syncingStore = ref(null);
const operatorsStore = ref(null);
const saving = ref(false);
const opening = ref(false);
const dialog = ref(false);
const editing = ref(null);
const users = ref([]);
const form = reactive({
  marketplace: 'US',
  walmartStoreName: '',
  systemStoreName: '',
  ownerId: null,
  isThirdParty: false,
  commissionRate: undefined,
  clientId: '',
  clientSecret: '',
});

async function load() {
  await list.value?.refresh();
}

async function edit(row = null) {
  if (opening.value) return;
  opening.value = true;
  try {
    users.value = await api.get('/order-owners');
    editing.value = row;
    Object.assign(
      form,
      row
        ? {
            marketplace: row.marketplace || 'US',
            walmartStoreName: row.walmartStoreName,
            systemStoreName: row.systemStoreName,
            ownerId: row.ownerId ?? null,
            isThirdParty: Boolean(row.isThirdParty),
            commissionRate: row.commissionRate == null ? undefined : Number(row.commissionRate),
            clientId: row.clientId,
            clientSecret: row.clientSecret,
          }
        : {
            marketplace: 'US',
            walmartStoreName: '',
            systemStoreName: '',
            ownerId: null,
            isThirdParty: false,
            commissionRate: undefined,
            clientId: '',
            clientSecret: '',
          },
    );
    dialog.value = true;
  } finally {
    opening.value = false;
  }
}

async function save() {
  if (saving.value) return;
  if (!form.walmartStoreName.trim() || !form.systemStoreName.trim())
    return ElMessage.warning('请填写 Walmart 店铺名和系统店铺名');
  if (!editing.value && (!form.clientId.trim() || !form.clientSecret.trim()))
    return ElMessage.warning('请填写 Client ID 和 Client Secret');
  saving.value = true;
  try {
    const payload = {
      ...form,
      commissionRate: form.commissionRate ?? null,
      ownerId: form.ownerId || null,
      version: editing.value?.version,
    };
    if (editing.value) await storeApi.update(editing.value.id, payload);
    else await storeApi.create(payload);
    dialog.value = false;
    ElMessage.success('店铺信息已保存');
    await load();
  } finally {
    saving.value = false;
  }
}

async function unbind(row) {
  try {
    await ElMessageBox.confirm(
      `解绑后会关闭“${row.systemStoreName}”的自动同步并清除 API 凭据，已有订单、同步记录和站点设置会保留。要重新绑定其他站点，请新增独立店铺并使用不同的系统店铺名。`,
      '解绑 Walmart API',
      { type: 'warning', confirmButtonText: '确认解绑', cancelButtonText: '取消' },
    );
  } catch {
    return;
  }
  await storeApi.unbind(row.id, row.version);
  ElMessage.success('API 已解绑，历史订单和同步记录已保留');
  await load();
}
</script>

<template>
  <ManagementList
    ref="list"
    resource="stores"
    title="店铺管理"
    placeholder="搜索 Walmart 店铺名、系统店铺名"
    description="维护店铺名称对应关系与 API 认证信息。"
  >
    <template #actions
      ><el-button type="primary" :icon="Plus" :loading="opening" @click="edit()"
        >新增店铺</el-button
      ></template
    >

    <el-table-column label="站点 / 币种" min-width="160">
      <template #default="{ row }">{{
        row.marketplace === 'CA' ? '加拿大站 · CAD' : '美国站 · USD'
      }}</template>
    </el-table-column>
    <el-table-column label="Walmart 店铺名" prop="walmartStoreName" min-width="220">
      <template #default="{ row }"
        >{{ row.walmartStoreName }}
        <el-tag v-if="row.isThirdParty" size="small" type="warning">三方</el-tag></template
      >
    </el-table-column>
    <el-table-column label="系统店铺名" prop="systemStoreName" min-width="220">
      <template #default="{ row }"
        >{{ row.systemStoreName }}
        <el-tag v-if="row.isThirdParty" size="small" type="warning">三方</el-tag></template
      >
    </el-table-column>
    <el-table-column label="店铺所属账号" min-width="160">
      <template #default="{ row }">{{ row.owner?.displayName || '未绑定' }}</template>
    </el-table-column>
    <el-table-column label="附加运营" min-width="180" show-overflow-tooltip>
      <template #default="{ row }">{{
        row.operators?.map((user) => user.displayName).join('、') || '—'
      }}</template>
    </el-table-column>
    <el-table-column label="佣金（%）" min-width="135">
      <template #default="{ row }">{{
        row.commissionRate == null ? '未设置' : `${row.commissionRate}%`
      }}</template>
    </el-table-column>
    <el-table-column label="Client ID" prop="clientId" min-width="260" show-overflow-tooltip />
    <el-table-column
      label="Client Secret"
      prop="clientSecret"
      min-width="300"
      show-overflow-tooltip
    />
    <el-table-column label="自动同步" width="120"
      ><template #default="{ row }"
        ><el-tag :type="row.syncEnabled ? 'success' : 'info'">{{
          row.syncEnabled ? '已开启' : '未开启'
        }}</el-tag></template
      ></el-table-column
    >
    <el-table-column label="更新时间" min-width="180">
      <template #default="{ row }">{{ fmtDate(row.updatedAt, true) }}</template>
    </el-table-column>
    <el-table-column label="操作" width="290" fixed="right">
      <template #default="{ row }">
        <el-button link type="primary" :loading="opening" @click="edit(row)">编辑</el-button>
        <el-button link type="primary" @click="operatorsStore = row">分配运营</el-button>
        <el-button link type="primary" @click="syncingStore = row">订单同步</el-button>
        <el-button
          v-if="row.clientId || row.clientSecret"
          link
          type="danger"
          @click="unbind(row)"
          >解绑 API</el-button
        >
      </template>
    </el-table-column>
  </ManagementList>
  <StoreOperatorsDialog
    v-if="operatorsStore"
    :store="operatorsStore"
    @close="operatorsStore = null"
    @saved="
      operatorsStore = null;
      load();
    "
  />
  <WalmartSyncDialog
    v-if="syncingStore"
    :store="syncingStore"
    @close="
      syncingStore = null;
      load();
    "
  />

  <el-dialog
    v-model="dialog"
    :title="editing ? '编辑店铺' : '新增店铺'"
    width="560px"
    :close-on-click-modal="false"
    :close-on-press-escape="!saving"
    :show-close="!saving"
  >
    <el-form :disabled="saving" label-position="top">
      <el-form-item label="Walmart 站点" required>
        <el-select
          v-model="form.marketplace"
          :disabled="Boolean(editing)"
          aria-label="Walmart 站点"
        >
          <el-option label="美国站（USD）" value="US" />
          <el-option label="加拿大站（CAD）" value="CA" />
        </el-select>
        <div class="muted" style="margin-top: 8px; width: 100%">
          {{
            form.marketplace === 'CA'
              ? '订单保留 CAD 原币；结算自动获取 CAD→USD 汇率并固定保存。'
              : '订单及结算使用 USD。'
          }}
          已保存店铺的站点不可更改。
        </div>
      </el-form-item>
      <el-form-item label="Walmart 店铺名" required>
        <el-input v-model="form.walmartStoreName" maxlength="191" />
      </el-form-item>
      <el-form-item label="系统店铺名" required>
        <el-input v-model="form.systemStoreName" maxlength="191" />
      </el-form-item>
      <el-form-item label="店铺所属账号">
        <el-select v-model="form.ownerId" placeholder="选择所属账号，可留空" clearable filterable>
          <el-option
            v-for="user in users.filter((entry) => entry.active || entry.id === editing?.ownerId)"
            :key="user.id"
            :value="user.id"
            :label="`${user.displayName} · ${user.username}${user.active ? '' : '（已停用）'}`"
            :disabled="!user.active"
          />
        </el-select>
      </el-form-item>
      <el-form-item label="店铺类型">
        <el-switch v-model="form.isThirdParty" active-text="三方店铺" inactive-text="自有店铺" />
      </el-form-item>
      <el-form-item label="佣金（%）">
        <el-input-number
          v-model="form.commissionRate"
          :min="0"
          :max="100"
          :precision="2"
          :step="0.01"
          controls-position="right"
          placeholder="例如15代表15%"
        />
        <div class="muted" style="margin-top: 8px; width: 100%">
          输入15代表15%，可留空。订单结算时保存费率；修改只影响以后结算的订单。
        </div>
      </el-form-item>
      <el-form-item :label="editing ? 'Client ID（留空保留原值）' : 'Client ID'" required>
        <el-input v-model="form.clientId" maxlength="255" />
      </el-form-item>
      <el-form-item :label="editing ? 'Client Secret（留空保留原值）' : 'Client Secret'" required>
        <el-input v-model="form.clientSecret" type="textarea" :rows="5" maxlength="10000" />
      </el-form-item>
    </el-form>
    <template #footer>
      <el-button :disabled="saving" @click="dialog = false">取消</el-button>
      <el-button type="primary" :loading="saving" @click="save">保存店铺</el-button>
    </template>
  </el-dialog>
</template>
