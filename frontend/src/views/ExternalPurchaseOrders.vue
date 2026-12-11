<script setup>
import { useTrackingLabels } from '../stores/tracking-labels';
import { ref, reactive, computed, onMounted } from 'vue';
import { ElMessage } from 'element-plus';
import { externalOrderApi } from '../api/external-purchase-orders';
import { useAuth } from '../stores/auth';
import { canManageProcurement, canEditPurchaseNotes } from '../utils/permissions';
import FieldInput from '../components/FieldInput.vue';
import ExternalOrderValue from '../components/ExternalOrderValue.vue';
import ProcurementConversationDrawer from '../components/orders/ProcurementConversationDrawer.vue';
const display = useTrackingLabels();

const auth = useAuth();
const rawFields = ref([]),
  shops = ref([]),
  rows = ref([]),
  total = ref(0);
const loading = ref(false),
  exporting = ref(false),
  saving = ref(false),
  opening = ref(false);
const draft = reactive({ q: '', shopNames: [], purchaseStatus: [], hasConversation: '' });
const conversationItem = ref(null);
function conversationChanged(ticket) {
  if (!conversationItem.value) return;
  const existed = Boolean(conversationItem.value.conversation);
  conversationItem.value.conversation = ticket ? { id: ticket.id, status: ticket.status } : null;
  if (applied.value.hasConversation && existed !== Boolean(ticket)) load();
}
const applied = ref({ ...draft }),
  page = ref(1),
  pageSize = ref(20);
const drawer = ref(false),
  current = ref(null),
  form = reactive({}),
  original = ref({});
const uploads = reactive({});
const uploading = computed(() => Object.values(uploads).some(Boolean));
const groups = [
  ['order', '订单信息'],
  ['product', '商品信息'],
  ['purchase', '采购与交付'],
];
const fields = computed(() => rawFields.value.map(display.displayField));
const statuses = computed(
  () => fields.value.find((field) => field.key === 'purchaseStatus')?.options || [],
);
const columns = computed(() =>
  [
    'shopName',
    'orderNumber',
    'orderDate',
    'platformShipDate',
    'productImage',
    'walmartSku',
    'productName',
    'quantity',
    'purchaseQuantity',
    'purchaseChannel',
    'purchaseStatus',
    'purchaseAmount',
    'trackingNumber',
  ]
    .map((key) => fields.value.find((field) => field.key === key))
    .filter(Boolean),
);
const byGroup = (group) => fields.value.filter((field) => field.group === group);
const editable = (field) => {
  if (!current.value?.manualEditable || field.readOnly) return false;
  if (auth.user?.role === 'externalPurchasing') return true;
  if (field.key === 'purchaseStatus') return canManageProcurement(auth.user?.role);
  if (field.key === 'purchaseNote') return canEditPurchaseNotes(auth.user?.role);
  return true;
};
async function load() {
  if (loading.value) return;
  loading.value = true;
  try {
    const result = await externalOrderApi.list({
      ...applied.value,
      page: page.value,
      pageSize: pageSize.value,
    });
    rows.value = result.rows;
    total.value = result.total;
  } finally {
    loading.value = false;
  }
}
async function query() {
  if (loading.value) return;
  applied.value = JSON.parse(JSON.stringify(draft));
  page.value = 1;
  await load();
}
async function reset() {
  Object.assign(draft, { q: '', shopNames: [], purchaseStatus: [], hasConversation: '' });
  await query();
}
async function refresh() {
  if (loading.value) return;
  loading.value = true;
  try {
    const [metadata, result] = await Promise.all([
      externalOrderApi.meta(),
      externalOrderApi.list({ ...applied.value, page: page.value, pageSize: pageSize.value }),
    ]);
    rawFields.value = metadata.fields;
    shops.value = metadata.shops;
    rows.value = result.rows;
    total.value = result.total;
  } finally {
    loading.value = false;
  }
}
function dateInput(value) {
  if (!value) return null;
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(new Date(value));
}
async function open(row) {
  if (opening.value) return;
  opening.value = true;
  try {
    const item = await externalOrderApi.get(row.id);
    current.value = item;
    for (const key of Object.keys(form)) delete form[key];
    for (const field of fields.value) {
      const value = item[field.key] ?? null;
      form[field.key] = field.type === 'datetime' ? dateInput(value) : value;
    }
    original.value = JSON.parse(JSON.stringify(form));
    drawer.value = true;
  } finally {
    opening.value = false;
  }
}
async function save() {
  if (saving.value || uploading.value) return;
  const patch = {};
  for (const field of fields.value) {
    if (
      editable(field) &&
      JSON.stringify(form[field.key]) !== JSON.stringify(original.value[field.key])
    )
      patch[field.key] = form[field.key];
  }
  if (!Object.keys(patch).length) return ElMessage.info('没有需要保存的修改');
  saving.value = true;
  try {
    await externalOrderApi.update(current.value.id, patch, current.value.version);
    ElMessage.success('采购信息已保存');
    drawer.value = false;
    await load();
  } finally {
    saving.value = false;
  }
}
async function download() {
  if (exporting.value) return;
  exporting.value = true;
  try {
    const blob = await externalOrderApi.export(applied.value);
    const url = URL.createObjectURL(blob),
      link = document.createElement('a');
    link.href = url;
    link.download = '外部人员待采购订单.xlsx';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } finally {
    exporting.value = false;
  }
}
onMounted(refresh);
</script>
<template>
  <section class="external-orders panel">
    <div class="external-header">
      <div>
        <h2>
          外部人员待采购订单 <el-tag type="info">{{ total }} 条</el-tag>
        </h2>
        <p class="muted">展示当前有权限的全部采购状态，订单信息只读。</p>
      </div>
      <div>
        <el-button :loading="loading" @click="refresh">刷新</el-button
        ><el-button :loading="exporting" @click="download">导出订单</el-button>
      </div>
    </div>
    <div class="external-filters">
      <el-input
        v-model="draft.q"
        clearable
        :placeholder="`订单号、Walmart SKU、采购SKU、商品或${display.labels.trackingNumber}`"
        @keyup.enter="query"
      />
      <el-select
        v-model="draft.shopNames"
        multiple
        clearable
        filterable
        collapse-tags
        collapse-tags-tooltip
        placeholder="全部店铺"
        ><el-option v-for="shop in shops" :key="shop" :label="shop" :value="shop"
      /></el-select>
      <el-select
        v-model="draft.purchaseStatus"
        multiple
        clearable
        filterable
        collapse-tags
        collapse-tags-tooltip
        placeholder="全部采购状态"
        ><el-option :value="true" label="未填写（空值）" /><el-option
          v-for="status in statuses"
          :key="status"
          :label="status"
          :value="status"
      /></el-select>
      <el-select v-model="draft.hasConversation" clearable placeholder="是否催单/售后"
        ><el-option label="是" value="yes" /><el-option label="否" value="no"
      /></el-select>
      <el-button type="primary" :loading="loading" @click="query">查询</el-button
      ><el-button :disabled="loading" @click="reset">重置</el-button>
    </div>
    <el-table v-loading="loading" :data="rows" row-key="id" height="100%" class="external-table">
      <el-table-column type="expand"
        ><template #default="{ row }">
          <div class="external-expanded">
            <section v-for="[group, label] in groups" :key="group">
              <h3>{{ label }}</h3>
              <div class="external-grid">
                <div v-for="field in byGroup(group)" :key="field.key" class="external-detail">
                  <span class="muted">{{ field.label }}</span
                  ><ExternalOrderValue :field="field" :value="row[field.key]" />
                </div>
              </div>
            </section>
          </div> </template
      ></el-table-column>
      <el-table-column
        v-for="field in columns"
        :key="field.key"
        :label="field.label"
        :min-width="field.key === 'productName' ? 240 : 170"
        :show-overflow-tooltip="['productName', 'walmartSku'].includes(field.key)"
      >
        <template #default="{ row }"
          ><span v-if="['productName', 'walmartSku'].includes(field.key)" class="single-line">{{
            row[field.key] || '—'
          }}</span
          ><ExternalOrderValue v-else :field="field" :value="row[field.key]" /><el-tag
            v-if="field.key === 'shopName' && row.storeIsThirdParty"
            type="warning"
            size="small"
            >三方</el-tag
          ><el-tag
            v-if="field.key === 'orderNumber' && row.isManuallyClosed"
            type="info"
            size="small"
            >已关闭</el-tag
          ><el-button
            v-if="field.key === 'orderNumber' && row.conversation"
            link
            type="warning"
            @click="conversationItem = row"
            >催单/售后{{ row.conversation.status === 'open' ? '处理中' : '已关闭' }}</el-button
          ></template
        >
      </el-table-column>
      <el-table-column label="操作" width="180" fixed="right"
        ><template #default="{ row }"
          ><el-button link type="primary" :disabled="opening" @click="open(row)">{{
            row.manualEditable ? '编辑采购' : '查看详情'
          }}</el-button>
          <el-button
            v-if="row.manualEditable || row.conversation"
            link
            type="primary"
            @click="conversationItem = row"
            >催单/售后</el-button
          >
          <div v-if="!row.manualEditable" class="muted">
            {{ row.isManuallyClosed ? '已关闭，只读' : 'WFS 只读' }}
          </div></template
        ></el-table-column
      >
    </el-table>
    <div class="external-footer">
      <span class="muted">导出包含详情中的可见字段，按已查询条件跨分页导出。</span
      ><el-pagination
        v-model:current-page="page"
        v-model:page-size="pageSize"
        :total="total"
        :page-sizes="[20, 50, 100]"
        layout="total, sizes, prev, pager, next"
        :disabled="loading"
        @current-change="load"
        @size-change="
          page = 1;
          load();
        "
      />
    </div>
  </section>
  <ProcurementConversationDrawer
    v-if="conversationItem"
    :key="conversationItem.id"
    :item="conversationItem"
    @close="conversationItem = null"
    @changed="conversationChanged"
  />
  <el-drawer
    v-model="drawer"
    title="采购订单详情"
    size="min(900px, 96vw)"
    :close-on-click-modal="false"
    :close-on-press-escape="!saving && !uploading"
    :show-close="!saving && !uploading"
    destroy-on-close
  >
    <el-alert
      v-if="!current?.manualEditable"
      :title="current?.isManuallyClosed ? '订单已关闭，只能查看' : 'WFS订单只读'"
      type="info"
      :closable="false"
    />
    <el-form label-position="top" :disabled="saving">
      <section v-for="[group, label] in groups" :key="group" class="external-form-section">
        <h3>{{ label }}</h3>
        <div class="external-grid">
          <el-form-item v-for="field in byGroup(group)" :key="field.key" :label="field.label">
            <FieldInput
              v-if="editable(field)"
              v-model="form[field.key]"
              :field="field"
              @uploading="(value) => (uploads[field.key] = value)"
            />
            <ExternalOrderValue v-else :field="field" :value="current?.[field.key]" />
          </el-form-item>
        </div>
      </section>
    </el-form>
    <template #footer
      ><el-button :disabled="saving || uploading" @click="drawer = false">关闭</el-button
      ><el-button
        v-if="current?.manualEditable"
        type="primary"
        :loading="saving"
        :disabled="uploading"
        @click="save"
        >保存采购信息</el-button
      ></template
    >
  </el-drawer>
</template>
<style scoped>
.single-line {
  white-space: nowrap;
}
.external-orders {
  height: 100%;
  min-height: 0;
  display: flex;
  flex-direction: column;
  padding: 18px;
  overflow: hidden;
}
.external-header,
.external-footer {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 14px;
  flex-wrap: wrap;
  flex-shrink: 0;
}
h2 {
  font-size: 18px;
  margin: 0;
}
h3 {
  font-size: 15px;
}
.external-header p {
  margin: 8px 0 0;
  font-size: 12px;
}
.external-filters {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  margin: 18px 0;
  flex-shrink: 0;
}
.external-filters .el-input {
  width: 360px;
  max-width: 100%;
}
.external-filters .el-select {
  width: 210px;
}
.external-filters .el-button + .el-button {
  margin-left: 0;
}
.external-table {
  flex: 1;
  min-height: 180px;
}
.external-footer {
  padding-top: 16px;
  font-size: 12px;
}
.external-expanded {
  padding: 12px 28px;
}
.external-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px 24px;
}
.external-detail {
  display: flex;
  flex-direction: column;
  gap: 6px;
  text-align: left;
}
.external-form-section {
  border-bottom: 1px solid var(--el-border-color-lighter);
  margin-bottom: 20px;
}
@media (max-width: 600px) {
  .external-grid {
    grid-template-columns: 1fr;
  }
  .external-orders {
    overflow: auto;
  }
  .external-table {
    flex: none;
    height: 450px !important;
  }
  .external-footer {
    overflow: auto;
  }
}
</style>
