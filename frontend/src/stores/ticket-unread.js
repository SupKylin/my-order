import { defineStore } from 'pinia';
import { computed, onScopeDispose, ref } from 'vue';
import { api } from '../api/http';
import { useAuth } from './auth';
import { canVisit } from '../utils/permissions';

const kinds = ['purchase-after-sales', 'channel-change-tickets'];
export const useTicketUnread = defineStore('ticketUnread', () => {
  const byKind = ref({});
  const auth = useAuth();
  const requests = new Map();
  let generation = 0;
  let lastCheck = 0;
  let source;
  function closeStream() {
    if (source) {
      source.onopen = source.onmessage = source.onerror = null;
      source.close();
    }
    source = undefined;
  }
  onScopeDispose(closeStream);
  function connect(force = false) {
    if (
      document.hidden ||
      !canVisit(auth.user?.role, '/purchase-after-sales', auth.user?.username)
    ) {
      closeStream();
      return;
    }
    if (!source && typeof EventSource !== 'undefined') {
      if (!lastCheck) lastCheck = Date.now();
      else if (Date.now() - lastCheck >= 30000) refreshAll();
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
      // 首次连接由 onopen 校准；连接迟迟未打开时，下一次30秒检查会补查。
      return;
    }
    // 正常推送期间只做5分钟校准；断线仍沿用30秒补查。
    if (
      force === true ||
      !source ||
      source.readyState !== EventSource.OPEN ||
      Date.now() - lastCheck >= 5 * 60 * 1000
    )
      refreshAll();
  }
  function reset() {
    closeStream();
    generation += 1;
    requests.clear();
    lastCheck = 0;
    byKind.value = {};
  }
  async function refresh(kind) {
    const user = auth.user;
    if (!user || !canVisit(user.role, '/' + kind, user.username)) return;
    const current = requests.get(kind);
    if (current) {
      // 请求过程中有新消息/已读事件，结束后补查一次，既不并发堆积也不漏变化。
      current.again = true;
      return current.promise;
    }
    const request = { again: false, generation };
    requests.set(kind, request);
    const isCurrent = () => request.generation === generation && user === auth.user;
    request.promise = (async () => {
      do {
        request.again = false;
        try {
          const counts = await api.get('/' + kind + '/unread', { silent: true, timeout: 10000 });
          if (isCurrent()) {
            const previous = byKind.value[kind];
            if (
              !previous ||
              Object.keys(previous).length !== Object.keys(counts).length ||
              Object.keys(counts).some((id) => previous[id] !== counts[id])
            )
              byKind.value[kind] = counts;
          }
        } catch (error) {
          if (isCurrent() && [401, 403].includes(error.response?.status)) {
            delete byKind.value[kind];
            request.again = false;
          }
        }
      } while (request.again && isCurrent() && !document.hidden);
    })().finally(() => {
      if (requests.get(kind) === request) requests.delete(kind);
    });
    return request.promise;
  }
  function refreshAll() {
    if (!document.hidden) {
      lastCheck = Date.now();
      for (const kind of kinds) void refresh(kind);
    }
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
  const totals = computed(() =>
    Object.fromEntries(
      kinds.map((kind) => [
        kind,
        Object.values(byKind.value[kind] ?? {}).reduce((a, b) => a + b, 0),
      ]),
    ),
  );
  const total = (path) => totals.value[path.slice(1)] ?? 0;
  return { byKind, reset, refresh, connect, closeStream, markRead, count, total };
});
