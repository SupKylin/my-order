import { onMounted, onUnmounted } from 'vue';
import { useAuth } from '../stores/auth';
import { useMeta } from '../stores/meta';

/** 仅订阅同浏览器的配置保存事件；其他用户的修改按需读取，不轮询。 */
export function useMetadataSync() {
  const auth = useAuth();
  const meta = useMeta();
  const refresh = () => {
    if (auth.user) meta.load(true).catch(() => {});
  };
  const storageChanged = (event) => {
    if (event.key === 'order-dictionaries-updated') refresh();
  };
  onMounted(() => {
    window.addEventListener('storage', storageChanged);
  });
  onUnmounted(() => {
    window.removeEventListener('storage', storageChanged);
  });
}
