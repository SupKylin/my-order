import { api } from './http';
const filters = (value) => ({
  q: value.q || '',
  shopNames: value.shopNames || [],
  purchaseStatus: (value.purchaseStatus || []).filter((entry) => entry !== true),
  purchaseStatusEmpty: (value.purchaseStatus || []).includes(true),
  hasConversation: value.hasConversation || '',
});
export const externalOrderApi = {
  meta: () => api.get('/external-purchase-orders/meta'),
  list: (value) => {
    const query = filters(value);
    return api.get('/external-purchase-orders', {
      params: {
        ...query,
        shopNames: JSON.stringify(query.shopNames),
        purchaseStatus: JSON.stringify(query.purchaseStatus),
        page: value.page,
        pageSize: value.pageSize,
      },
    });
  },
  get: (id) => api.get(`/external-purchase-orders/${id}`),
  conversation: (id, before) =>
    api.get(`/external-purchase-orders/${id}/conversation`, { params: { before } }),
  send: (id, data) => api.post(`/external-purchase-orders/${id}/conversation/messages`, data),
  conversationStatus: (id, data) =>
    api.put(`/external-purchase-orders/${id}/conversation/status`, data),
  update: (id, fields, version) => api.put(`/external-purchase-orders/${id}`, { fields, version }),
  export: (value) =>
    api.post(
      '/external-purchase-orders/export',
      { filters: filters(value) },
      {
        responseType: 'blob',
        timeout: 600000,
      },
    ),
};
