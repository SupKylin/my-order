import { defineStore } from 'pinia';
import { getMetadata } from '../api/meta';
import { useTrackingLabels } from './tracking-labels';
import { useAuth } from './auth';
let pending;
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
      if (!force && this.fields.length) return;
      if (!pending)
        pending = getMetadata().finally(() => {
          pending = null;
        });
      const { fields, ...metadata } = await pending;
      this.rawFields = fields || [];
      Object.assign(this, metadata);
      const auth = useAuth();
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
