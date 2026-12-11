import { defineStore } from 'pinia';
import { ref } from 'vue';
import { api } from '../api/http';
import { useAuth } from './auth';
import { canVisit } from '../utils/permissions';

const kinds = ['purchase-after-sales', 'channel-change-tickets'];
export const useTicketUnread = defineStore('ticketUnread', () => {
  const byKind = ref({});
  const auth = useAuth();
  const versions = new Map();
  let source;
  function closeStream() {
    source?.close();
    source = undefined;
  }
  function connect() {
    if (
      document.hidden ||
      !canVisit(auth.user?.role, '/purchase-after-sales', auth.user?.username)
    ) {
      closeStream();
      return;
    }
    if (!source && typeof EventSource !== 'undefined') {
      const stream = new EventSource('/api/ticket-unread-events');
      source = stream;
      stream.onopen = () => {
        if (source === stream) refreshAll();
      };
      stream.onmessage = ({ data }) => {
        if (source === stream && kinds.includes(data)) void refresh(data);
      };
      stream.onerror = () => {
        // 遇到终止性 HTTP 错误后浏览器不再重连，交给后备刷新重新建立连接。
        if (source === stream && stream.readyState === EventSource.CLOSED) closeStream();
      };
    }
    refreshAll();
  }
  function reset() {
    closeStream();
    byKind.value = {};
    versions.clear();
  }
  async function refresh(kind) {
    const user = auth.user;
    if (!user || !canVisit(user.role, '/' + kind, user.username)) return;
    const request = Symbol();
    versions.set(kind, request);
    try {
      const counts = await api.get('/' + kind + '/unread', { silent: true, timeout: 10000 });
      if (versions.get(kind) === request && user === auth.user) byKind.value[kind] = counts;
    } catch (error) {
      if (versions.get(kind) === request && [401, 403].includes(error.response?.status))
        delete byKind.value[kind];
    }
  }
  function refreshAll() {
    if (!document.hidden) for (const kind of kinds) void refresh(kind);
  }
  async function markRead(kind, ticketId, recordId, single = false) {
    const user = auth.user;
    try {
      await api.put('/' + kind + '/' + ticketId + '/read', { recordId, single }, { silent: true });
      if (user === auth.user) await refresh(kind);
      return true;
    } catch {
      return false;
    }
  }
  const count = (kind, id) => byKind.value[kind]?.[id] ?? 0;
  const total = (path) =>
    Object.values(byKind.value[path.slice(1)] ?? {}).reduce((a, b) => a + b, 0);
  return { byKind, reset, refresh, connect, closeStream, markRead, count, total };
});
