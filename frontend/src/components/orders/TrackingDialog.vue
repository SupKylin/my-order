<script setup>
import { useTrackingLabels } from '../../stores/tracking-labels';
import LogisticsStatus from './LogisticsStatus.vue';
import { computed, onMounted, ref, shallowRef } from 'vue';
import { Refresh, Van } from '@element-plus/icons-vue';
import { ElMessage } from 'element-plus';
import { orderApi } from '../../api/orders';

import DeliveryEstimate from './DeliveryEstimate.vue';
const display = useTrackingLabels();

const props = defineProps({ item: { type: Object, required: true } });
const emit = defineEmits(['close', 'carrier', 'delivery']);
const loading = ref(false);
const registering = ref(false);
const result = ref(null);
const error = ref('');
const lookupFailed = ref(false);
const registrationError = ref('');
const carrier = ref(null);
const carriers = shallowRef([]);
const loadingCarriers = ref(false);
const carrierRequired = ref(false);

async function loadCarriers() {
  if (carriers.value.length || loadingCarriers.value) return;
  loadingCarriers.value = true;
  try {
    carriers.value = await orderApi.trackingCarriers();
  } catch {
    // 请求错误由 API 层提示，重新打开下拉框时可重试。
  } finally {
    loadingCarriers.value = false;
  }
}
const carrierName = ref(props.item.carrierName || '');
function showCarrier(result) {
  if (!result.carrierName) return;
  carrierName.value = result.carrierName;
  emit('carrier', result);
}
const shipments = computed(() => result.value?.shipments || []);
const statusLabels = {
  NotFound: '暂无物流信息',
  InfoReceived: '已收到物流信息',
  InTransit: '运输中',
  Expired: '查询过期',
  AvailableForPickup: '待取件',
  OutForDelivery: '派送中',
  DeliveryFailure: '派送失败',
  Delivered: '已签收',
  Exception: '物流异常',
};
const statusText = (status) => statusLabels[status] || status || '暂无状态';

async function load() {
  loading.value = true;
  error.value = '';
  lookupFailed.value = false;
  try {
    result.value = await orderApi.tracking(props.item.id);
    registrationError.value = '';
    carrierRequired.value = result.value.needsCarrier;
    carrier.value = carrierRequired.value ? null : result.value.suggestedCarrier;
    if (result.value.canRegister) loadCarriers();
    showCarrier(result.value);
    emit('delivery');
  } catch (cause) {
    result.value = null;
    lookupFailed.value = cause.response?.status === 502;
    if (lookupFailed.value) emit('delivery');
    error.value = cause.response?.data?.message || '物流信息查询失败';
  } finally {
    loading.value = false;
  }
}

async function register() {
  registrationError.value = '';
  registering.value = true;
  try {
    const registration = await orderApi.registerTracking(
      props.item.id,
      carrier.value ? { carrier: carrier.value } : {},
    );
    showCarrier(registration);
    if (registration.accepted) {
      ElMessage.success(
        registration.alreadyRegistered
          ? '运单已注册，正在查询'
          : '运单已提交，轨迹可能需要数分钟更新',
      );
      await load();
    } else {
      if (registration.needsCarrier) {
        carrierRequired.value = true;
        carrier.value = null;
      }
      registrationError.value = registration.rejection?.message || '17TRACK 未接受该运单';
    }
  } catch (cause) {
    registrationError.value = cause.response?.data?.message || '注册追踪失败，请稍后重试';
  } finally {
    registering.value = false;
  }
}

onMounted(load);
</script>

<template>
  <el-dialog
    :model-value="true"
    title="物流追踪"
    width="min(620px, 96vw)"
    destroy-on-close
    @close="emit('close')"
  >
    <div class="tracking-dialog-header">
      <div>
        <div class="muted">{{ display.labels.trackingNumber }}</div>
        <strong class="mono">{{ result?.trackNo || item.trackingNumber }}</strong>
        <div>物流公司：{{ carrierName || '待识别' }}</div>
      </div>
      <el-button :icon="Refresh" :loading="loading" :disabled="registering" @click="load"
        >刷新</el-button
      >
    </div>
    <dl class="tracking-delivery">
      <dt>物流状态</dt>
      <dd>
        <LogisticsStatus
          :status="lookupFailed ? '物流异常' : (result || item).logisticsStatus || '待查询'"
          :reasons="lookupFailed ? [error] : (result || item).logisticsExceptionReasons"
        />
      </dd>
      <dt>预计送达时间</dt>
      <dd><DeliveryEstimate :estimate="(result || item).estimatedDelivery" /></dd>
      <dt>实际送达时间</dt>
      <dd>
        {{
          (result || item).actualDelivery ||
          ((result || item).delivered ? '已签收，时间未提供' : '暂无签收时间')
        }}
      </dd>
      <dt>实际送达地址</dt>
      <dd>
        {{
          (result || item).actualDeliveryAddress ||
          (shipments.length > 1
            ? '见各承运商轨迹'
            : (result || item).delivered
              ? '已签收，地址未提供'
              : '暂无签收地址')
        }}
      </dd>
    </dl>
    <el-alert v-if="error" :title="error" type="error" :closable="false" show-icon />
    <div v-else-if="loading && !result" v-loading="true" class="tracking-loading" />
    <template v-else-if="result">
      <template v-if="shipments.length">
        <section
          v-for="shipment in shipments"
          :key="shipment.trackNo + shipment.localLogisticsInfo?.courierCode"
          class="tracking-shipment"
        >
          <div class="tracking-status">
            <el-tag type="primary">{{ statusText(shipment.transitStatus) }}</el-tag>
            <span v-if="shipments.length > 1">{{
              shipment.localLogisticsInfo?.courierNameEN ||
              (shipment.localLogisticsInfo?.courierCode
                ? '承运商编码 ' + shipment.localLogisticsInfo.courierCode
                : '待识别')
            }}</span>
          </div>
          <div
            v-if="shipments.length > 1 && shipment.actualDeliveryAddress"
            class="shipment-address"
          >
            实际送达地址：{{ shipment.actualDeliveryAddress }}
          </div>
          <div v-if="shipment.lastTrackingTime" class="muted">
            最近更新：{{ shipment.lastTrackingTime }}
          </div>
          <el-timeline
            v-if="shipment.localLogisticsInfo?.trackingDetails?.length"
            class="tracking-events"
          >
            <el-timeline-item
              v-for="(event, index) in shipment.localLogisticsInfo.trackingDetails"
              :key="`${event.eventTime}-${index}`"
              :timestamp="event.eventTime"
            >
              <div>{{ event.eventDetail || statusText(event.transitSubStatus) }}</div>
              <div v-if="event.courierName" class="muted">{{ event.courierName }}</div>
              <div v-if="event.address" class="muted">{{ event.address }}</div>
            </el-timeline-item>
          </el-timeline>
          <div v-else class="muted tracking-empty">暂无物流轨迹</div>
        </section>
      </template>
      <el-empty v-else description="17TRACK 暂无该运单的追踪记录" :image-size="80" />
      <div v-if="result.canRegister" class="tracking-unregistered">
        <el-select-v2
          v-model="carrier"
          :options="carriers"
          :loading="loadingCarriers"
          :disabled="loading || registering"
          filterable
          :clearable="!result.suggestedCarrier"
          aria-label="选择物流公司"
          :placeholder="carrierRequired ? '搜索并选择物流公司' : '自动识别，也可搜索物流公司'"
          no-match-text="没有匹配的物流公司"
          @visible-change="(open) => open && loadCarriers()"
        />
        <el-button
          type="primary"
          :icon="Van"
          :loading="registering"
          :disabled="loading || (carrierRequired && !carrier)"
          @click="register"
          >{{ carrier || carrierRequired ? '配对并查询' : '注册追踪' }}</el-button
        >
      </div>
      <el-alert
        v-if="registrationError"
        :title="registrationError"
        type="warning"
        :closable="false"
        show-icon
      />
      <div v-else-if="result.rejected?.length" class="muted">
        {{ result.rejected[0].error?.msg }}
      </div>
    </template>
  </el-dialog>
</template>

<style scoped>
.tracking-delivery {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: 8px 16px;
}
.tracking-delivery dt {
  color: var(--el-text-color-secondary);
}
.shipment-address {
  overflow-wrap: anywhere;
}
.tracking-delivery dd {
  margin: 0;
  overflow-wrap: anywhere;
}
.tracking-dialog-header,
.tracking-status {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
}
.tracking-dialog-header {
  margin-bottom: 18px;
}
.tracking-dialog-header .mono {
  overflow-wrap: anywhere;
}
.tracking-shipment {
  border-top: 1px solid var(--el-border-color-lighter);
  padding-top: 16px;
}
.tracking-shipment + .tracking-shipment {
  margin-top: 18px;
}
.tracking-status {
  justify-content: flex-start;
  margin-bottom: 8px;
}
.tracking-events {
  margin-top: 18px;
  padding-left: 4px;
}
.tracking-loading {
  min-height: 140px;
}
.tracking-unregistered {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 12px;
}
.tracking-unregistered :deep(.el-select-v2) {
  min-width: 0;
  flex: 1;
}
.tracking-empty {
  margin: 18px 0;
}
</style>
