<script setup>
import { ref, computed, watch, onMounted } from 'vue';
import { api } from '../api/http';
import { imageValues } from '../utils/image-values';
import { useMeta } from '../stores/meta';
const meta = useMeta();
const rows = ref([]);
const search = ref('');
const sort = ref('sold');
const page = ref(1);
const loading = ref(false);
const failed = ref(false);
const ranked = computed(() => {
  const keyword = search.value.trim().toLowerCase();
  return rows.value
    .filter((r) => [r.sku, r.name].some((v) => v?.toLowerCase().includes(keyword)))
    .sort((a, b) => b[sort.value] - a[sort.value] || b.sold - a.sold || a.sku.localeCompare(b.sku));
});
const pageSize = 30;
const visible = computed(() =>
  ranked.value.slice((page.value - 1) * pageSize, page.value * pageSize),
);
watch([search, sort], () => (page.value = 1));
async function load() {
  loading.value = true;
  failed.value = false;
  try {
    const data = await api.get('/purchase-statistics/sku-sales');
    rows.value = data.map((row) => ({ ...row, image: imageValues(row.image)[0] }));
    page.value = 1;
  } catch {
    failed.value = true;
  } finally {
    loading.value = false;
  }
}
onMounted(load);
</script>
<template>
  <section class="sku-sales" v-loading="loading">
    <header>
      <h2>商品销售排行</h2>
      <el-button @click="load" :loading="loading">刷新</el-button>
    </header>
    <p>
      按采购 SKU
      汇总全部历史销量，排除含取消状态的商品行。退货按已关联且未取消的退货申请件数统计，退货申请率为申请件数除以销量。
    </p>
    <div class="filters">
      <el-input
        v-model="search"
        clearable
        placeholder="搜索采购 SKU 或商品名"
        aria-label="搜索商品"
      />
      <el-select v-model="sort" aria-label="排行方式">
        <el-option value="sold" label="销量从高到低" />
        <el-option value="returns" label="退货申请件数从高到低" />
        <el-option value="returnRate" label="退货申请率从高到低" />
      </el-select>
    </div>
    <el-alert
      v-if="failed"
      title="销售排行加载失败，请点击刷新重试"
      type="error"
      :closable="false"
    />
    <template v-else>
      <el-table :data="visible" row-key="sku" stripe empty-text="暂无匹配的商品">
        <el-table-column label="排名" width="70"
          ><template #default="{ $index }">{{
            (page - 1) * pageSize + $index + 1
          }}</template></el-table-column
        >
        <el-table-column label="商品图片" width="95">
          <template #default="{ row }"
            ><el-image
              v-if="row.image"
              :src="meta.imageUrl(row.image, true)"
              :alt="row.name || row.sku"
              :preview-src-list="[meta.imageUrl(row.image)]"
              fit="contain"
              preview-teleported
              ><template #error>无图</template></el-image
            ><span v-else>—</span></template
          >
        </el-table-column>
        <el-table-column prop="sku" label="采购 SKU" min-width="155" />
        <el-table-column prop="name" label="商品名称" min-width="220" show-overflow-tooltip />
        <el-table-column prop="sold" label="销量（件）" width="110" />
        <el-table-column prop="returns" label="退货申请（件）" width="135" />
        <el-table-column label="退货申请率" width="115"
          ><template #default="{ row }"
            >{{ (row.returnRate * 100).toFixed(2) }}%</template
          ></el-table-column
        >
      </el-table>
      <el-pagination
        v-if="ranked.length"
        v-model:current-page="page"
        :page-size="pageSize"
        :total="ranked.length"
        layout="total, prev, pager, next"
      />
    </template>
  </section>
</template>
<style scoped>
.sku-sales {
  height: 100%;
  overflow: auto;
  padding: 20px;
  box-sizing: border-box;
}
header,
.filters {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}
header {
  justify-content: space-between;
}
h2 {
  margin: 0;
  font-size: 20px;
}
p {
  color: var(--el-text-color-secondary);
  font-size: 13px;
}
.filters {
  margin: 16px 0;
}
.filters .el-input {
  width: min(300px, 100%);
}
.filters .el-select {
  width: 220px;
}
.el-image {
  width: 54px;
  height: 54px;
  vertical-align: middle;
}
.el-pagination {
  margin-top: 14px;
}
</style>
