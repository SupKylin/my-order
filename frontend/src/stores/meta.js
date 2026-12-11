import { defineStore } from 'pinia';
import { getMetadata } from '../api/meta';
import { useTrackingLabels } from './tracking-labels';
import { useAuth } from './auth';
let pending;
let pendingUser;
export const useMeta = defineStore('meta', {
  state: () => ({
    rawFields: [],
    roles: {},
    publicBase: '',
    purchaseChannels: [],
    currentRole: '',
    environment: '',
  }),
  getters: {
    fields(state) {
      const display = useTrackingLabels();
      return state.rawFields.map(display.displayField);
    },
    fieldMap() {
      return Object.fromEntries(this.fields.map((f) => [f.key, f]));
    },
  },
  actions: {
    async load(force = false) {
      const auth = useAuth();
      const user = auth.user;
      if (!user) return;
      if (!force && this.fields.length) return;
      if (!pending || pendingUser !== user) {
        pendingUser = user;
        const request = getMetadata().finally(() => {
          if (pending === request) pending = null;
        });
        pending = request;
      }
      const { fields, ...metadata } = await pending;
      if (auth.user !== user) return;
      // 相同配置保持引用，避免重复读取让所有表头、下拉和单元格重新计算。
      for (const [key, value] of Object.entries({ rawFields: fields || [], ...metadata })) {
        if (JSON.stringify(this[key]) !== JSON.stringify(value)) this[key] = value;
      }
      if (auth.user && this.currentRole) auth.user.role = this.currentRole;
    },
    async publishChange() {
      // 等待可能正在进行的旧请求结束，再强制读取保存后的选项。
      if (pending) await pending.catch(() => {});
      await this.load(true);
      try {
        localStorage.setItem('order-dictionaries-updated', String(Date.now()));
      } catch {}
    },
    imageUrl(path, thumb = false) {
      if (!path) return '';
      if (/^https?:\/\//i.test(path)) return path;
      const imagePath = thumb ? path.replace('.webp', '.thumb.webp') : path;
      // 上传文件由当前站点提供，开发环境也有 /uploads 代理，避免依赖旧局域网 IP。
      return path.startsWith('/uploads/images/') ? imagePath : this.publicBase + imagePath;
    },
  },
});
