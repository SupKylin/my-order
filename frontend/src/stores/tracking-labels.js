import { computed, onScopeDispose, ref, watch } from 'vue';
import { defineStore } from 'pinia';
import { useAuth } from './auth';

const company = { platformTrackingNumber: '平台发货物流单号', trackingNumber: '物流单号' };
const screenshot = { platformTrackingNumber: '运单号', trackingNumber: '转单号' };

export const useTrackingLabels = defineStore('trackingLabels', () => {
  const auth = useAuth();
  const mode = ref('company');
  const storageKey = computed(() =>
    auth.user?.id ? 'my-order-tracking-labels-' + auth.user.id : null,
  );
  function restoreMode() {
    const key = storageKey.value;
    try {
      mode.value = key && localStorage.getItem(key) === 'screenshot' ? 'screenshot' : 'company';
    } catch {
      mode.value = 'company';
    }
  }
  watch(storageKey, restoreMode, { immediate: true, flush: 'sync' });
  function syncTab(event) {
    if (event.key === storageKey.value || event.key === null) restoreMode();
  }
  window.addEventListener('storage', syncTab);
  onScopeDispose(() => window.removeEventListener('storage', syncTab));
  function setMode(value) {
    mode.value = value === 'screenshot' ? 'screenshot' : 'company';
    try {
      if (storageKey.value) localStorage.setItem(storageKey.value, mode.value);
    } catch {
      /* 保留当前会话选择。 */
    }
  }
  const labels = computed(() => (mode.value === 'screenshot' ? screenshot : company));
  function displayField(field) {
    return Object.hasOwn(labels.value, field.key)
      ? { ...field, label: labels.value[field.key] }
      : field;
  }
  return { mode, labels, displayField, setMode };
});
