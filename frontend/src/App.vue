<script setup>
import { computed, defineAsyncComponent, onMounted, onBeforeUnmount, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import {
  Box,
  House,
  Document,
  Upload,
  Clock,
  User,
  SwitchButton,
  Key,
  ArrowRight,
  Setting,
  Expand,
  Fold,
  Van,
} from '@element-plus/icons-vue';
import { useUnreadNavigation } from './composables/useUnreadNavigation';
import { useTicketUnread } from './stores/ticket-unread';
import { useAuth } from './stores/auth';
import { useMeta } from './stores/meta';
import { ElMessageBox } from 'element-plus';
import zhCn from 'element-plus/es/locale/lang/zh-cn';
import { useMetadataSync } from './composables/useMetadataSync';
import BusinessClocks from './components/BusinessClocks.vue';
import { canVisit, landingPath } from './utils/permissions';
useMetadataSync();
const ChangePasswordDialog = defineAsyncComponent(
  () => import('./components/account/ChangePasswordDialog.vue'),
);
const auth = useAuth(),
  meta = useMeta(),
  route = useRoute(),
  router = useRouter();
const unread = useTicketUnread();
const openNext = useUnreadNavigation();
function onMenuClick(event, path) {
  // 跨页面点击交给 RouterLink，只在当前工单页再次点击时定位未读消息。
  if (
    route.path !== path ||
    !unread.total(path) ||
    event.button !== 0 ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey
  )
    return;
  event.preventDefault();
  void openNext(path);
}
let unreadTimer;
const resumeUnread = () => unread.connect(true);
watch(
  () => [auth.user?.id, auth.user?.role],
  () => {
    unread.reset();
    unread.connect();
  },
  { immediate: true },
);
onMounted(() => {
  unreadTimer = window.setInterval(unread.connect, 30000);
  document.addEventListener('visibilitychange', resumeUnread);
});
onBeforeUnmount(() => {
  unread.closeStream();
  window.clearInterval(unreadTimer);
  document.removeEventListener('visibilitychange', resumeUnread);
});
const menus = [
  { path: '/home', label: '首页', icon: House },
  { path: '/store-summary', label: '店铺汇总', icon: House },
  { path: '/sku-sales', label: '商品销售排行', icon: Box },
  { path: '/purchase-statistics', label: '采购统计汇总', icon: Document },
  { path: '/orders', label: '订单管理', icon: Box },
  { path: '/tracking', label: '物流追踪', icon: Van },
  { path: '/external-purchase-orders', label: '外部人员待采购订单', icon: Box },
  { path: '/purchase-after-sales', label: '采购售后', icon: Document },
  { path: '/channel-change-tickets', label: '渠道变更工单', icon: Document },
  // 订单统一由 Walmart API 接入，保留 Excel 导入入口代码。
  // { path: '/imports/new', label: '导入订单', icon: Upload },
  { path: '/imports/purchases/new', label: '导入采购', icon: Upload },
  { path: '/templates', label: '导入模板', icon: Document },
  { path: '/imports', label: '操作日志', icon: Clock },
  { path: '/users', label: '账号管理', icon: User },
  { path: '/stores', label: '店铺管理', icon: Setting },
  { path: '/settings/channels', label: '采购渠道维护', icon: Setting },
  { path: '/settings/purchase-platforms', label: '采购平台维护', icon: Setting },
  { path: '/settings/risk-addresses', label: '风险地址维护', icon: Setting },
  { path: '/settings/order-statuses', label: '运营订单状态维护', icon: Setting },
  { path: '/settings/purchase-statuses', label: '采购状态维护', icon: Setting },
];
const visibleMenus = computed(() =>
  menus.filter((item) => canVisit(auth.user?.role, item.path, auth.user?.username)),
);
watch(
  () => [auth.user?.role, auth.user?.username],
  ([role, username], previous) => {
    // 首次恢复登录交给路由守卫，避免抢占用户直接打开的合法页面。
    if (previous?.[0] && role && !route.meta.public && !canVisit(role, route.path, username))
      router.replace(landingPath(role));
  },
);
const showPassword = ref(false);
const signingOut = ref(false);
const sidebarOpen = ref(true);
watch(
  () => route.path,
  (path) => {
    if (path === '/tracking' && window.matchMedia('(max-width: 640px)').matches)
      sidebarOpen.value = false;
  },
  { immediate: true },
);
const managementPage = computed(
  () =>
    [
      '/home',
      '/external-purchase-orders',
      '/store-summary',
      '/purchase-statistics',
      '/sku-sales',
      '/templates',
      '/imports',
      '/users',
      '/stores',
      '/purchase-after-sales',
      '/channel-change-tickets',
      '/tracking',
    ].includes(route.path) || route.path.startsWith('/settings/'),
);
async function signOut() {
  if (signingOut.value) return;
  signingOut.value = true;
  try {
    await ElMessageBox.confirm('确认退出当前账号？', '退出登录', { type: 'info' });
    await auth.logout();
    router.replace('/login');
  } catch {
    // 用户取消或请求失败后允许再次操作；请求错误由统一拦截器提示。
  } finally {
    signingOut.value = false;
  }
}
</script>
<template>
  <el-config-provider :locale="zhCn">
    <router-view v-if="route.meta.public" />
    <div v-else class="app-shell">
      <div class="sidebar-container" :class="{ 'is-open': sidebarOpen }">
        <aside
          id="sidebar-navigation"
          class="sidebar"
          :inert="!sidebarOpen"
          :aria-hidden="!sidebarOpen"
        >
          <router-link :to="landingPath(auth.user?.role)" class="brand">
            <div class="brand-mark">
              <el-icon :size="24">
                <Box />
              </el-icon>
            </div>
            <div>订单协作台<small>ORDER WORKSPACE</small></div>
          </router-link>
          <div class="nav-caption">业务工作台</div>
          <nav>
            <router-link
              v-for="item in visibleMenus"
              :key="item.path"
              :to="item.path"
              @click.capture="onMenuClick($event, item.path)"
              :class="{ active: route.path === item.path }"
              ><el-icon :size="19"> <component :is="item.icon" /> </el-icon
              ><span>{{ item.label }}</span
              ><b
                v-if="unread.total(item.path)"
                class="ticket-unread-badge"
                :aria-label="unread.total(item.path) + '条未读消息'"
                >{{ unread.total(item.path) > 99 ? '99+' : unread.total(item.path) }}</b
              ><span v-else-if="route.path === item.path" class="nav-dot"
            /></router-link>
          </nav>
          <div class="sidebar-note">
            <span class="live-dot" />本地工作空间
            <p>订单 · 采购 · 协作</p>
          </div>
          <div class="sidebar-user">
            <div class="avatar">{{ auth.user?.displayName?.slice(0, 1) }}</div>
            <div class="user-info">
              <strong>{{ auth.user?.displayName }}</strong
              ><small>{{ meta.roles[auth.user?.role] || '团队成员' }}</small>
            </div>
            <el-button text circle aria-label="退出登录" :loading="signingOut" @click="signOut"
              ><el-icon> <SwitchButton /> </el-icon
            ></el-button>
          </div>
        </aside>
      </div>
      <div
        class="workspace"
        :class="{
          'workspace-orders': route.path === '/orders',
          'workspace-management': managementPage,
          'workspace-sidebar-open': sidebarOpen,
        }"
      >
        <header class="topbar">
          <div class="topbar-left">
            <el-button
              class="sidebar-toggle"
              text
              circle
              :icon="sidebarOpen ? Fold : Expand"
              :aria-label="sidebarOpen ? '收起导航' : '展开导航'"
              :aria-expanded="sidebarOpen"
              aria-controls="sidebar-navigation"
              @click="sidebarOpen = !sidebarOpen"
            />
            <span class="breadcrumb"
              >工作空间
              <el-icon>
                <ArrowRight />
              </el-icon>
              <strong>{{ route.meta.title }}</strong></span
            >
          </div>
          <div id="orders-topbar-warnings" v-show="route.path === '/orders'"></div>
          <div class="topbar-right">
            <el-tag v-if="meta.environment === 'staging'" type="warning" effect="dark"
              >测试环境 · 独立数据副本</el-tag
            >
            <BusinessClocks />
            <el-button text :icon="Key" @click="showPassword = true">修改密码</el-button>
          </div>
        </header>
        <main>
          <div v-if="route.path !== '/orders' && !managementPage" class="page-title">
            <div>
              <div class="eyebrow">OPERATIONS / WORKSPACE</div>
              <h1>{{ route.meta.title }}</h1>
              <p>{{ route.meta.subtitle }}</p>
            </div>
            <div class="workspace-badge"><span class="live-dot" />协作工作台</div>
          </div>
          <router-view />
        </main>
        <footer v-if="route.path !== '/orders' && !managementPage">
          订单协作台 <span>按商品分配 · 非空字段更新 · 7 天登录有效期</span>
        </footer>
      </div>
      <ChangePasswordDialog v-if="showPassword" v-model="showPassword" />
    </div>
  </el-config-provider>
</template>
