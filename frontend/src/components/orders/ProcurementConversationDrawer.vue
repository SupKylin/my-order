<script setup>
import { ref, computed, onMounted, onBeforeUnmount, nextTick } from 'vue';
import { ElMessageBox } from 'element-plus';
import { externalOrderApi } from '../../api/external-purchase-orders';
import { useAuth } from '../../stores/auth';
import { useMeta } from '../../stores/meta';
import { fmtDate, fmtBeijingDate } from '../../utils/format';
import AfterSaleComposer from './AfterSaleComposer.vue';
const props = defineProps({ item: { type: Object, required: true } });
const emit = defineEmits(['close', 'changed']);
const auth = useAuth(),
  meta = useMeta();
const detail = ref(null),
  loading = ref(false),
  statusBusy = ref(false),
  composerBusy = ref(false),
  failed = ref(false);
const busy = computed(() => loading.value || statusBusy.value || composerBusy.value);
const recordsBox = ref(null);
let alive = true;
onBeforeUnmount(() => {
  alive = false;
});
async function load(older = false) {
  if (loading.value) return;
  loading.value = true;
  const oldHeight = recordsBox.value?.scrollHeight || 0;
  try {
    const data = await externalOrderApi.conversation(
      props.item.id,
      older ? detail.value?.before : undefined,
    );
    if (!alive) return;
    if (older && detail.value)
      data.records = [
        ...new Map([...data.records, ...detail.value.records].map((row) => [row.id, row])).values(),
      ].sort((a, b) => a.id - b.id);
    detail.value = data;
    failed.value = false;
    emit('changed', data.ticket);
    await nextTick();
    if (recordsBox.value)
      recordsBox.value.scrollTop = older
        ? recordsBox.value.scrollHeight - oldHeight
        : recordsBox.value.scrollHeight;
  } catch (error) {
    if (!alive) return;
    failed.value = true;
    if ([401, 403, 404].includes(error.response?.status)) detail.value = null;
  } finally {
    if (alive) loading.value = false;
  }
}
async function send(data) {
  try {
    return await externalOrderApi.send(props.item.id, { ...data, create: !detail.value?.ticket });
  } catch (error) {
    if ([401, 403, 404, 409].includes(error.response?.status)) await load();
    throw error;
  }
}
async function changeStatus() {
  if (busy.value || !detail.value?.ticket) return;
  const next = detail.value.ticket.status === 'open' ? 'completed' : 'open';
  try {
    await ElMessageBox.confirm(
      next === 'completed'
        ? '确认关闭此催单/售后工单？全部沟通记录将保留。'
        : '确认重新打开此工单？',
      '提示',
    );
  } catch {
    return;
  }
  statusBusy.value = true;
  try {
    await externalOrderApi.conversationStatus(props.item.id, {
      status: next,
      version: detail.value.ticket.version,
    });
  } catch {
    /* 请求拦截器展示错误，重新读取状态及权限，不丢弃输入草稿。 */
  } finally {
    statusBusy.value = false;
    await load();
  }
}
const imageUrls = (record) => record.images.map((path) => meta.imageUrl(path));
const day = (record) => fmtBeijingDate(record.createdAt);
onMounted(() => load());
</script>
<template>
  <el-drawer
    :model-value="true"
    title="催单/售后工单"
    size="min(850px, 96vw)"
    :close-on-click-modal="false"
    :close-on-press-escape="!busy"
    :show-close="!busy"
    :before-close="
      (done) => {
        if (!busy) {
          done();
          emit('close');
        }
      }
    "
  >
    <div class="conversation-heading">
      <strong>{{ item.shopName }} · {{ item.orderNumber }}</strong>
      <p>{{ item.walmartSku }} · {{ item.productName }}</p>
    </div>
    <div class="conversation-actions">
      <el-tag
        v-if="detail?.ticket"
        :type="detail.ticket.status === 'open' ? 'warning' : 'success'"
        >{{ detail.ticket.status === 'open' ? '处理中' : '已关闭' }}</el-tag
      >
      <el-button :disabled="busy" @click="load()">刷新记录</el-button>
      <el-button
        v-if="detail?.ticket && detail.manualEditable"
        type="primary"
        :disabled="busy || failed"
        :loading="statusBusy"
        @click="changeStatus"
        >{{ detail.ticket.status === 'open' ? '关闭工单' : '重新打开' }}</el-button
      >
    </div>
    <el-alert v-if="failed" title="记录获取失败，请刷新后重试" type="error" :closable="false" />
    <div ref="recordsBox" v-loading="loading" class="conversation-records">
      <el-button v-if="detail?.hasMore" link type="primary" :disabled="busy" @click="load(true)"
        >加载更早记录</el-button
      >
      <template v-for="(record, index) in detail?.records || []" :key="record.id">
        <div
          v-if="!index || day(record) !== day(detail.records[index - 1])"
          class="conversation-day"
        >
          {{ day(record) }}（北京时间）
        </div>
        <div class="conversation-record" :class="{ mine: record.actorId === auth.user?.id }">
          <small
            >{{ record.actorName }} · {{ meta.roles[record.actorRole] || record.actorRole }} ·
            {{ fmtDate(record.createdAt, true) }}</small
          >
          <div class="conversation-bubble" :class="{ event: record.kind !== 'message' }">
            <div class="conversation-content">{{ record.content }}</div>
            <div v-if="record.images.length" class="conversation-images">
              <el-image
                v-for="(url, i) in imageUrls(record)"
                :key="url"
                :src="url"
                :preview-src-list="imageUrls(record)"
                :initial-index="i"
                preview-teleported
                fit="cover"
              />
            </div>
          </div>
        </div>
      </template>
      <el-empty
        v-if="detail && !detail.ticket"
        description="填写内容后创建催单/售后工单"
        :image-size="70"
      />
    </div>
    <AfterSaleComposer
      v-if="detail?.manualEditable && (!detail.ticket || detail.ticket.status === 'open')"
      subject="催单/售后"
      :label="detail.ticket ? '发送记录' : '创建工单'"
      :submit="send"
      :disabled="loading || statusBusy || failed"
      @busy="(value) => (composerBusy = value)"
      @sent="load()"
    />
    <el-alert
      v-else-if="detail"
      :title="!detail.manualEditable ? 'WFS或已关闭订单只读' : '工单已关闭，重新打开后可继续沟通'"
      type="info"
      :closable="false"
    />
  </el-drawer>
</template>
<style scoped>
.conversation-heading p {
  color: var(--el-text-color-secondary);
  overflow-wrap: anywhere;
}
.conversation-actions {
  display: flex;
  gap: 8px;
  align-items: center;
  flex-wrap: wrap;
  margin: 16px 0;
}
.conversation-records {
  min-height: 180px;
  max-height: 48vh;
  overflow: auto;
  background: #f8fafc;
  border-radius: 6px;
  padding: 16px;
  margin-bottom: 20px;
}
.conversation-day {
  text-align: center;
  color: #909399;
  font-size: 12px;
  margin: 12px 0;
}
.conversation-record {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  margin: 16px 0;
  gap: 6px;
}
.conversation-record.mine {
  align-items: flex-end;
}
.conversation-record small {
  color: #909399;
}
.conversation-bubble {
  max-width: 90%;
  background: white;
  border-radius: 8px;
  padding: 12px;
}
.mine .conversation-bubble {
  background: #ecf5ff;
}
.conversation-bubble.event {
  background: #f0f2f5;
  color: #606266;
}
.conversation-content {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.conversation-images {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 8px;
}
.conversation-images .el-image {
  width: 90px;
  height: 90px;
  border-radius: 4px;
}
</style>
