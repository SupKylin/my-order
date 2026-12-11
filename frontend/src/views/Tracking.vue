<script setup>
import { useTrackingLabels } from '../stores/tracking-labels';
import LogisticsStatus from '../components/orders/LogisticsStatus.vue';
import { computed, onMounted, ref } from 'vue';
import { Search, Refresh, View } from '@element-plus/icons-vue';
import LogisticsStatusFilter from '../components/orders/LogisticsStatusFilter.vue';
import { orderApi } from '../api/orders';
import { useAuth } from '../stores/auth';
import TrackingDialog from '../components/orders/TrackingDialog.vue';

import DeliveryEstimate from '../components/orders/DeliveryEstimate.vue';
const display = useTrackingLabels();

const auth = useAuth();
const isAdmin = computed(() => auth.user?.role === 'admin');
const tab = ref('shipments');
const pageContainer = ref(null);
const draft = ref('');
const query = ref('');
const logisticsStatus = ref('');
const needsCustom = ref('');
const appliedNeedsCustom = ref('');
const rows = ref([]);
const total = ref(0);
const page = ref(1);
const pageSize = ref(20);
const loading = ref(false);
const selected = ref(null);
let listVersion = 0;

async function loadShipments() {
  const version = ++listVersion;
  loading.value = true;
  try {
    const result = await orderApi.trackingItems({
      q: query.value,
      needsCustom: appliedNeedsCustom.value,
      logisticsStatus: logisticsStatus.value,
      page: page.value,
      pageSize: pageSize.value,
    });
    if (version !== listVersion) return;
    rows.value = result.rows;
    total.value = result.total;
  } finally {
    if (version === listVersion) loading.value = false;
  }
}

function changePage() {
  pageContainer.value?.scrollTo({ top: 0 });
  loadShipments();
}

function searchShipments() {
  appliedNeedsCustom.value = needsCustom.value;
  query.value = draft.value.trim();
  page.value = 1;
  loadShipments();
}

function resetShipments() {
  draft.value = '';
  query.value = '';
  page.value = 1;
  loadShipments();
}

function updateCarrier({ trackNo, carrierName }) {
  for (const row of rows.value)
    if (row.trackingNumber.trim() === trackNo) row.carrierName = carrierName;
}

onMounted(loadShipments);
</script>

<template>
  <div ref="pageContainer" class="tracking-page">
    <div class="tracking-page-head">
      <div>
        <h1>物流追踪</h1>
        <p>{{ display.labels.trackingNumber }}</p>
      </div>
      <span class="tracking-source">17TRACK</span>
    </div>

    <el-tabs v-model="tab">
      <el-tab-pane label="运单查询" name="shipments">
        <div class="tracking-toolbar">
          <el-input
            v-model="draft"
            clearable
            :placeholder="`搜索${display.labels.trackingNumber}、订单号、店铺或 Walmart SKU`"
            :prefix-icon="Search"
            class="tracking-search"
            @keyup.enter="searchShipments"
            @clear="resetShipments"
          />
          <el-select
            v-model="needsCustom"
            aria-label="需要定制"
            placeholder="需要定制"
            clearable
            style="width: 155px"
            @change="searchShipments"
          >
            <el-option label="全部" value="" /><el-option label="需要定制" value="true" /><el-option
              label="未标记定制"
              value="false"
            />
          </el-select>
          <LogisticsStatusFilter
            v-model="logisticsStatus"
            style="width: 155px"
            @change="searchShipments"
          />
          <el-button type="primary" :icon="Search" :loading="loading" @click="searchShipments"
            >查询</el-button
          >
          <el-button :icon="Refresh" :loading="loading" @click="loadShipments">刷新</el-button>
        </div>
        <el-table :data="rows" v-loading="loading" row-key="id" class="tracking-table">
          <el-table-column :label="display.labels.trackingNumber" prop="trackingNumber" min-width="210">
            <template #default="{ row }">
              <span class="tracking-number">{{ row.trackingNumber }}</span>
            </template>
          </el-table-column>
          <el-table-column label="物流状态" prop="logisticsStatus" width="100">
            <template #default="{ row }"
              ><LogisticsStatus
                :status="row.logisticsStatus"
                :reasons="row.logisticsExceptionReasons"
            /></template>
          </el-table-column>
          <el-table-column label="物流公司" min-width="155" show-overflow-tooltip>
            <template #default="{ row }">{{ row.carrierName || '待识别' }}</template>
          </el-table-column>
          <el-table-column label="预计送达时间" min-width="230">
            <template #default="{ row }"
              ><DeliveryEstimate :estimate="row.estimatedDelivery"
            /></template>
          </el-table-column>
          <el-table-column label="实际送达时间" min-width="205">
            <template #default="{ row }">{{
              row.actualDelivery || (row.delivered ? '已签收，时间未提供' : '暂无签收时间')
            }}</template>
          </el-table-column>
          <el-table-column label="实际送达地址" min-width="235" show-overflow-tooltip>
            <template #default="{ row }">{{
              row.actualDeliveryAddress || (row.delivered ? '已签收，地址未提供' : '暂无签收地址')
            }}</template>
          </el-table-column>
          <el-table-column label="订单号" prop="orderNumber" min-width="170" />
          <el-table-column label="店铺" prop="shopName" min-width="130" />
          <el-table-column label="商品" prop="productName" min-width="210" show-overflow-tooltip />
          <el-table-column label="Walmart SKU" prop="walmartSku" min-width="150" />
          <el-table-column label="操作" width="105" fixed="right">
            <template #default="{ row }">
              <el-button link type="primary" :icon="View" @click="selected = row"
                >查看轨迹</el-button
              >
            </template>
          </el-table-column>
          <template #empty>
            <el-empty :description="`没有找到已填写${display.labels.trackingNumber}的订单`" />
          </template>
        </el-table>
        <div class="tracking-pagination">
          <span>共 {{ total }} 条</span>
          <el-pagination
            v-model:current-page="page"
            v-model:page-size="pageSize"
            :total="total"
            :page-sizes="[20, 50]"
            :pager-count="5"
            layout="sizes, prev, pager, next"
            @current-change="changePage"
            @size-change="
              page = 1;
              changePage();
            "
          />
        </div>
      </el-tab-pane>

      <el-tab-pane v-if="isAdmin" label="接口文档" name="docs">
        <div class="tracking-doc-detail">
          <h2>17TRACK Tracking API v2.4</h2>
          <p>注册成功后会自动查询轨迹，承运商可能需要数分钟才会返回结果。</p>
          <p>密钥由管理员配置在服务器，测试环境使用独立密钥。注册会消耗 17TRACK 账号额度。</p>
          <p>
            12
            位纯数字内部单号默认使用联邦快递（FedEx）。其他单号自动识别；识别失败时，搜索物流公司的中文或英文名称，选中后点击“配对并查询”。需要邮编等附加资料时，请到
            17TRACK 控制台补充。
          </p>
          <p>
            <a href="https://api.17track.net/en/doc" target="_blank" rel="noopener noreferrer"
              >查看 17TRACK 官方接口文档</a
            >
          </p>
          <p>
            <a
              href="https://res.17track.net/asset/carrier/info/apicarrier.all.json"
              target="_blank"
              rel="noopener noreferrer"
              >查看官方承运商编码</a
            >
          </p>
          <h3>注册运单</h3>
          <div class="tracking-doc-path">POST /track/v2.4/register</div>
          <h3>查询物流详情</h3>
          <div class="tracking-doc-path">POST /track/v2.4/gettrackinfo</div>
          <p>
            两个接口均由服务器通过 17token 请求头认证，请求体使用 number 字段传递当前{{ display.labels.trackingNumber }}。
          </p>
        </div>
      </el-tab-pane>
    </el-tabs>
    <TrackingDialog
      v-if="selected"
      :item="selected"
      @carrier="updateCarrier"
      @delivery="loadShipments"
      @close="selected = null"
    />
  </div>
</template>

<style scoped>
.tracking-page {
  height: 100%;
  overflow-y: auto;
  scrollbar-gutter: stable;
  padding: 22px 28px 32px;
}
.tracking-page-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 16px;
}
.tracking-page-head h1 {
  margin: 0;
  font-size: 23px;
}
.tracking-page-head p {
  margin: 5px 0 0;
  color: var(--el-text-color-secondary);
  font-size: 13px;
}
.tracking-source {
  color: var(--el-text-color-secondary);
  font-size: 13px;
}
.tracking-toolbar {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 14px 0;
}
.tracking-search {
  width: min(480px, 100%);
}
.tracking-table {
  width: 100%;
}
.tracking-number,
.tracking-doc-path {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  overflow-wrap: anywhere;
}
.tracking-pagination {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 18px;
  margin-top: 16px;
  color: var(--el-text-color-secondary);
  font-size: 13px;
}
.tracking-doc-detail {
  min-height: 120px;
}
.tracking-doc-detail h2 {
  margin: 0 0 12px;
  font-size: 18px;
}
.tracking-doc-detail h3 {
  margin: 24px 0 10px;
  font-size: 15px;
}
.tracking-doc-detail p {
  line-height: 1.6;
}
.tracking-doc-path {
  padding: 10px 12px;
  background: var(--el-fill-color-light);
  font-size: 13px;
}
.tracking-schema {
  max-height: 50vh;
  overflow: auto;
  padding: 12px;
  background: var(--el-fill-color-light);
  font-size: 12px;
  line-height: 1.5;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
@media (max-width: 640px) {
  .tracking-page {
    padding: 16px;
  }
  .tracking-toolbar {
    flex-wrap: wrap;
  }
  .tracking-search {
    flex-basis: 100%;
  }
  .tracking-pagination {
    align-items: flex-start;
    flex-direction: column;
    gap: 8px;
  }
  .tracking-pagination :deep(.el-pagination) {
    max-width: 100%;
    flex-wrap: wrap;
    row-gap: 8px;
  }
}
</style>
