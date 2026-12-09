import { createRouter, createWebHistory } from 'vue-router';
import { useAuth } from './stores/auth';
import { useMeta } from './stores/meta';
import { canVisit, landingPath } from './utils/permissions';
const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/login', component: () => import('./views/Login.vue'), meta: { public: true } },
    { path: '/', redirect: '/home' },
    {
      path: '/external-purchase-orders',
      component: () => import('./views/ExternalPurchaseOrders.vue'),
      meta: { title: '外部人员待采购订单' },
    },
    { path: '/home', component: () => import('./views/Home.vue'), meta: { title: '首页' } },
    {
      path: '/sku-sales',
      component: () => import('./views/SkuSales.vue'),
      meta: { title: '商品销售排行' },
    },
    {
      path: '/purchase-statistics',
      component: () => import('./views/PurchaseStatistics.vue'),
      meta: { title: '采购统计汇总' },
    },
    {
      path: '/purchase-after-sales',
      component: () => import('./views/PurchaseAfterSales.vue'),
      meta: { title: '采购售后' },
    },
    {
      path: '/channel-change-tickets',
      component: () => import('./views/ChannelChangeTickets.vue'),
      meta: { title: '渠道变更工单' },
    },
    {
      path: '/store-summary',
      component: () => import('./views/StoreSummary.vue'),
      meta: { title: '店铺汇总' },
    },
    {
      path: '/orders',
      component: () => import('./views/Orders.vue'),
      meta: { title: '订单管理', subtitle: '同步 Walmart 官方订单，管理采购与交付进度。' },
    },
    {
      path: '/tracking',
      component: () => import('./views/Tracking.vue'),
      meta: { title: '物流追踪' },
    },
    {
      path: '/allocation',
      redirect: { path: '/orders', query: { assignedTo: 'unassigned' } },
    },
    // 订单统一从 Walmart API 接入；保留原页面与路由代码。
    // {
    //   path: '/imports/new',
    //   component: () => import('./views/Import.vue'),
    //   meta: { title: '导入订单', subtitle: '映射表头、检查预览，将每日订单有序同步到系统。' },
    // },
    {
      path: '/imports/purchases/new',
      component: () => import('./views/PurchaseImport.vue'),
      meta: {
        title: '采购导入',
        subtitle: '选择导入模板与 Excel 文件，预览匹配结果后更新采购信息。',
      },
    },
    {
      path: '/templates',
      component: () => import('./views/Templates.vue'),
      meta: { title: '导入模板', subtitle: '不同店铺、不同表头，维护一次映射即可反复使用。' },
    },
    {
      path: '/imports',
      component: () => import('./views/AuditLogs.vue'),
      meta: { title: '操作日志', subtitle: '自动记录操作与字段变化，仅保留最近两个月。' },
    },
    {
      path: '/users',
      component: () => import('./views/Users.vue'),
      meta: { title: '账号管理', subtitle: '维护团队账号及角色权限。' },
    },
    {
      path: '/stores',
      component: () => import('./views/Stores.vue'),
      meta: {
        title: '店铺管理',
        subtitle: '维护 Walmart 店铺与系统店铺名称，并保存 Client ID 和 Client Secret。',
      },
    },
    ...[
      ['purchase-platforms', '采购平台维护', 'purchasePlatform'],
      ['channels', '采购渠道维护', 'purchaseChannel'],
      ['order-statuses', '运营订单状态维护', 'orderStatus'],
      ['purchase-statuses', '采购状态维护', 'purchaseStatus'],
    ].map(([path, title, dictionaryKind]) => ({
      path: `/settings/${path}`,
      component: () => import('./views/Dictionaries.vue'),
      meta: { title, dictionaryKind, subtitle: '集中维护下拉选项，修改后同步到订单与导入表单。' },
    })),
    {
      path: '/settings/risk-addresses',
      component: () => import('./views/RiskAddresses.vue'),
      meta: { title: '风险地址维护', subtitle: '维护风险收件地址，完整地址匹配后自动标记订单。' },
    },
    { path: '/:pathMatch(.*)*', redirect: '/home' },
  ],
});
router.beforeEach(async (to) => {
  const auth = useAuth();
  if (!auth.ready) await auth.restore();
  if (!to.meta.public && !auth.user) return { path: '/login', query: { redirect: to.fullPath } };
  if (to.path === '/login' && auth.user) return landingPath(auth.user.role);
  if (!to.meta.public && auth.user) await useMeta().load(true);
  if (!to.meta.public && auth.user && !canVisit(auth.user.role, to.path, auth.user.username))
    return landingPath(auth.user.role);
});
window.addEventListener('auth-expired', () => {
  const auth = useAuth();
  auth.user = null;
  if (router.currentRoute.value.path !== '/login') router.replace('/login');
});
export default router;
