import { api } from './http';

// 使用独立空值条件，避免“未分配”与用户自定义的渠道名称冲突。
const queryFilters = (filters) => {
  const channels = Array.isArray(filters.purchaseChannel)
    ? filters.purchaseChannel
    : filters.purchaseChannel
      ? [filters.purchaseChannel]
      : [];
  return {
    ...filters,
    purchaseChannel: channels.filter((value) => value !== true),
    purchaseChannelEmpty: channels.includes(true),
    purchaseStatus: (Array.isArray(filters.purchaseStatus)
      ? filters.purchaseStatus
      : filters.purchaseStatus
        ? [filters.purchaseStatus]
        : []
    ).filter((value) => value !== true),
    purchaseStatusEmpty:
      Array.isArray(filters.purchaseStatus) && filters.purchaseStatus.includes(true),
  };
};

let carrierDirectory;
export const orderApi = {
  trackingCarriers: () =>
    (carrierDirectory ??= api.get('/orders/tracking-carriers').catch((error) => {
      carrierDirectory = undefined;
      throw error;
    })),
  list: (filters) => {
    const query = queryFilters(filters);
    return api.get('/orders', {
      params: {
        ...query,
        purchaseChannel: JSON.stringify(query.purchaseChannel),
        ...Object.fromEntries(
          [
            'purchaseStatus',
            'orderStatus',
            'trackingWarning',
            'priceFactorLevel',
            'returnStatuses',
          ].map((key) => [
            key,
            Array.isArray(query[key]) ? JSON.stringify(query[key]) : query[key],
          ]),
        ),
        shopNames: JSON.stringify(filters.shopNames || []),
        purchasePlatforms: JSON.stringify(filters.purchasePlatforms || []),
      },
    });
  },
  exportProgress: (id) => api.get(`/orders/export-progress/${id}`, { silent: true, timeout: 5000 }),
  exportFields: () => api.get('/orders/export-fields'),
  export: (filters, purchaseTemplate = false, exportId, exportFields) =>
    api.post(
      purchaseTemplate ? '/orders/export-purchases' : '/orders/export',
      { filters: queryFilters(filters), exportId, ...(exportFields ? { exportFields } : {}) },
      {
        responseType: 'blob',
        timeout: 10 * 60 * 1000,
        silent: true,
      },
    ),
  dashboard: () => api.get('/dashboard'),
  create: (fields) => api.post('/orders', { fields }),
  update: (id, fields, version, baseFields) =>
    api.put(`/orders/${id}`, { fields, version, ...(baseFields ? { baseFields } : {}) }),
  tracking: (id) => api.get(`/orders/${id}/tracking`, { silent: true }),
  trackingItems: (params) => api.get('/orders/tracking-items', { params }),
  registerTracking: (id, body = {}) => api.post(`/orders/${id}/tracking/register`, body),
  remove: (id, version) => api.delete(`/orders/${id}`, { data: { version } }),
  removeMany: (items) => api.post('/orders/batch-delete', { items }),
  updateLossMark: (items, isLoss) => api.post('/orders/batch-loss-mark', { items, isLoss }),
  updateClosure: (id, version, isManuallyClosed) =>
    api.post(`/orders/${id}/closure`, { version, isManuallyClosed }),
  updateClosures: (items, isManuallyClosed) =>
    api.post('/orders/batch-closure', { items, isManuallyClosed }),
  updateStatus: (items, orderStatus) => api.post('/orders/batch-status', { items, orderStatus }),
  updateFollowupNote: (items, mode, followupNote) =>
    api.post('/orders/batch-followup-note', { items, mode, followupNote }),
  updatePurchaseStatus: (items, purchaseStatus) =>
    api.post('/orders/batch-purchase-status', { items, purchaseStatus }),
  // 版本随明细一起提交，服务器拒绝覆盖其他人员刚刚做出的分配。
  assign: (items, purchaseChannel) => api.post('/assignments', { items, purchaseChannel }),
};
