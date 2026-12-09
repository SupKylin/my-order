const common = [
  '/home',
  '/external-purchase-orders',
  '/store-summary',
  '/purchase-statistics',
  '/orders',
  '/tracking',
  '/purchase-after-sales',
  '/channel-change-tickets',
  '/imports/purchases/new',
  '/templates',
  '/imports',
];
const paths = {
  externalPurchasing: ['/external-purchase-orders'],
  supervisor: [
    ...common,
    '/stores',
    '/settings/purchase-platforms',
    '/settings/risk-addresses',
    '/settings/order-statuses',
  ],
  operations: [...common, '/settings/risk-addresses', '/settings/order-statuses'],
  purchasing: [
    ...common,
    '/settings/channels',
    '/settings/purchase-platforms',
    '/settings/purchase-statuses',
  ],
};
const skuSalesUsernames = new Set(['admin', 'liuhong', 'chenlin']);

export function canVisit(role, path, username) {
  if (path === '/sku-sales') return skuSalesUsernames.has(username);
  return role === 'admin' || Boolean(paths[role]?.includes(path));
}
export function canManageProcurement(role) {
  return ['admin', 'supervisor', 'purchasing'].includes(role);
}
export function canViewAllActivity(role) {
  return ['admin', 'supervisor'].includes(role);
}

export const canAssignChannel = (role) => ['admin', 'purchasing'].includes(role);
export const canEditPurchaseNotes = canAssignChannel;
export const canCloseOrders = (role) =>
  ['admin', 'supervisor', 'purchasing', 'operations'].includes(role);

export const landingPath = (role) =>
  role === 'externalPurchasing' ? '/external-purchase-orders' : '/home';
