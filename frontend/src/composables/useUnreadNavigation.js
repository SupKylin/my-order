import { onBeforeUnmount, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { api } from '../api/http';
import { useTicketUnread } from '../stores/ticket-unread';

export function useUnreadNavigation() {
  const router = useRouter();
  const unread = useTicketUnread();
  let lastRequest = 0;
  onBeforeUnmount(() => lastRequest++);
  return async function openNext(path, ticketId) {
    const request = ++lastRequest;
    const origin = router.currentRoute.value;
    try {
      const target = await api.get(path + '/unread/next', { params: { ticketId } });
      if (origin !== router.currentRoute.value || request !== lastRequest) return;
      if (!target) await unread.refresh(path.slice(1));
      if (origin !== router.currentRoute.value || request !== lastRequest) return;
      const query = target
        ? { ticket: target.ticketId, message: target.recordId }
        : ticketId
          ? { ticket: ticketId }
          : {};
      if (origin.path === path && origin.query.message) await router.replace({ path, query });
      else await router.push({ path, query });
    } catch {
      // 请求层显示失败原因，保留当前对话供重试。
    }
  };
}

export function useUnreadFocus(kind, props, recordsBox, detail, loading) {
  const unread = useTicketUnread();
  const opened = ref(false);
  const ready = ref(false);
  const failed = ref(false);
  const visible = ref(!document.hidden);
  function visibilityChanged() {
    visible.value = !document.hidden;
  }
  document.addEventListener('visibilitychange', visibilityChanged);
  onBeforeUnmount(() => document.removeEventListener('visibilitychange', visibilityChanged));

  watch(
    [() => props.ticketId, () => props.messageId, opened, visible, loading, recordsBox],
    async (_, __, onCleanup) => {
      let current = true;
      onCleanup(() => {
        current = false;
      });
      ready.value = false;
      failed.value = false;
      const id = Number(props.messageId);
      if (
        !id ||
        !opened.value ||
        !visible.value ||
        loading.value ||
        String(detail.value?.id) !== String(props.ticketId)
      )
        return;
      const row = recordsBox.value?.querySelector(`[data-message-id="${id}"]`);
      if (!row) {
        failed.value = true;
        return;
      }
      row.scrollIntoView({ block: 'center', inline: 'nearest' });
      const saved = await unread.markRead(kind, detail.value.id, id, true);
      if (current) {
        ready.value = saved;
        failed.value = !saved;
      }
    },
    { flush: 'post' },
  );
  return { opened, ready, failed };
}
