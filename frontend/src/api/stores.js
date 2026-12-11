import { api } from './http';

export const storeApi = {
  operators: (id) => api.get(`/stores/${id}/operators`),
  saveOperators: (id, payload) => api.put(`/stores/${id}/operators`, payload),
  list: () => api.get('/stores'),
  create: (payload) => api.post('/stores', payload),
  update: (id, payload) => api.put(`/stores/${id}`, payload),
  unbind: (id, version) => api.post(`/stores/${id}/unbind`, { version }),
  syncStatus: (id) => api.get(`/stores/${id}/walmart`),
  configureSync: (id, enabled) => api.put(`/stores/${id}/walmart`, { enabled }),
  sync: (id) => api.post(`/stores/${id}/walmart/sync`),
  preview: (id, payload) => api.post(`/stores/${id}/walmart/preview`, payload, { timeout: 600000 }),
};
