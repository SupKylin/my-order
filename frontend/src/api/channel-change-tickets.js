import { api } from './http';
const base = '/channel-change-tickets';
export const channelChangesApi = {
  list: (params) =>
    api.get(base, {
      params: {
        ...params,
        shopNames: JSON.stringify(params.shopNames || []),
        ...Object.fromEntries(
          ['purchaseChannel', 'purchaseStatus'].flatMap((key) => [
            [key, JSON.stringify((params[key] || []).filter((value) => value !== true))],
            [`${key}Empty`, (params[key] || []).includes(true)],
          ]),
        ),
      },
    }),
  export: (filters, exportId, exportFields) =>
    api.post(
      `${base}/export`,
      { filters, exportId, exportFields },
      { responseType: 'blob', timeout: 0 },
    ),
  batchApply: (body) => api.post(`${base}/batch-apply`, body, { timeout: 0 }),
  batchClose: (body) => api.post(`${base}/batch-close`, body, { timeout: 0 }),
  batchReply: (body) => api.post(`${base}/batch-records`, body, { timeout: 0 }),
  options: () => api.get(`${base}/options`),
  create: (body) => api.post(base, body),
  detail: (id, before, around) => api.get(`${base}/${id}`, { params: { before, around } }),
  reply: (id, body) => api.post(`${base}/${id}/records`, body),
  status: (id, body) => api.post(`${base}/${id}/status`, body),
  apply: (id, body) => api.post(`${base}/${id}/apply`, body),
};
