import test, { before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { createPinia, setActivePinia, disposePinia } from 'pinia';

let server, useAuth, useMeta, useTicketUnread, api, pinia, calls, response, fakeNow;
const realNow = Date.now;
const originalGlobals = Object.fromEntries(
  ['window', 'document', 'EventSource'].map((key) => [
    key,
    Object.getOwnPropertyDescriptor(globalThis, key),
  ]),
);
const kind = 'purchase-after-sales';
class Stream {
  static OPEN = 1;
  static CLOSED = 2;
  static instances = [];
  readyState = 0;
  constructor() {
    Stream.instances.push(this);
  }
  open() {
    this.readyState = 1;
    this.onopen?.();
  }
  message(data) {
    this.onmessage?.({ data });
  }
  close() {
    this.readyState = 2;
  }
}
const flush = () => new Promise((resolve) => setImmediate(resolve));
function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
before(async () => {
  // 使用实际前端模块与可控HTTP适配器，不连接业务接口。
  server = await createServer({
    configFile: false,
    root: fileURLToPath(new URL('..', import.meta.url)),
    server: { middlewareMode: true, watch: null },
    appType: 'custom',
    logLevel: 'error',
  });
  ({ api } = await server.ssrLoadModule('/src/api/http.js'));
  ({ useAuth } = await server.ssrLoadModule('/src/stores/auth.js'));
  ({ useMeta } = await server.ssrLoadModule('/src/stores/meta.js'));
  ({ useTicketUnread } = await server.ssrLoadModule('/src/stores/ticket-unread.js'));
  globalThis.window = new EventTarget();
  globalThis.document = { hidden: false };
  globalThis.EventSource = Stream;
  Date.now = () => fakeNow;
});
beforeEach(() => {
  fakeNow = 1000000;
  document.hidden = false;
  Stream.instances = [];
  calls = [];
  response = async () => ({});
  api.defaults.adapter = async (config) => {
    calls.push(config.url);
    return { data: await response(config), status: 200, statusText: 'OK', headers: {}, config };
  };
  pinia = createPinia();
  setActivePinia(pinia);
  useAuth().user = { id: 1, role: 'admin', username: 'admin' };
});
afterEach(() => disposePinia(pinia));
after(async () => {
  Date.now = realNow;
  for (const [key, descriptor] of Object.entries(originalGlobals)) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else delete globalThis[key];
  }
  await server?.close();
});

test('相同配置重复读取不改变表头引用，选项、折扣和角色变化仍立即应用', async () => {
  let data = {
    fields: [{ key: 'purchaseStatus', options: ['采购中'] }],
    purchaseChannels: [{ id: 1, fbaPurchaseDiscount: '0.8' }],
    roles: { admin: '管理员' },
    currentRole: 'admin',
  };
  response = async () => JSON.parse(JSON.stringify(data));
  const meta = useMeta();
  await meta.load(true);
  void meta.fields; // 首次 getter 懒初始化单号显示 store。
  const fields = meta.fields,
    raw = meta.rawFields,
    channels = meta.purchaseChannels;
  for (let i = 0; i < 20; i++) await meta.load(true);
  assert.equal(meta.rawFields, raw, 'raw fields stable');
  assert.equal(meta.fields, fields, 'computed fields stable');
  assert.equal(meta.purchaseChannels, channels, 'channels stable');
  data.purchaseChannels[0].fbaPurchaseDiscount = '0.9';
  data.currentRole = 'supervisor';
  await meta.load(true);
  assert.equal(meta.fields, fields, 'role change fields stable');
  assert.equal(meta.purchaseChannels[0].fbaPurchaseDiscount, '0.9');
  assert.equal(useAuth().user.role, 'supervisor');
  data.fields[0].options.push('采购失败');
  await meta.load(true);
  assert.notEqual(meta.fields, fields);
  assert.deepEqual([...meta.fieldMap.purchaseStatus.options], ['采购中', '采购失败']);
});

test('切换账号后迟到的配置响应不能覆盖新账号配置', async () => {
  const gate = deferred();
  response = () => gate.promise;
  const meta = useMeta();
  const old = meta.load(true);
  await flush();
  useAuth().user = { id: 2, role: 'operations' };
  response = async () => ({ fields: [{ key: 'new' }], currentRole: 'operations' });
  await meta.load(true);
  gate.resolve({ fields: [{ key: 'old' }], currentRole: 'admin' });
  await old;
  assert.equal(meta.rawFields[0].key, 'new');
  assert.equal(useAuth().user.role, 'operations');
});

test('连接首次只补查一组，健康时5分钟补查一次，消息立即刷新且相同计数不重置引用', async () => {
  response = async () => ({ 12: 2 });
  const unread = useTicketUnread();
  unread.connect();
  assert.equal(calls.length, 0);
  const stream = Stream.instances[0];
  stream.open();
  await flush();
  assert.equal(calls.length, 2);
  const previous = unread.byKind[kind];
  for (let i = 0; i < 9; i++) {
    fakeNow += 30000;
    unread.connect();
    await flush();
  }
  assert.equal(calls.length, 2);
  fakeNow += 30000;
  unread.connect();
  await flush();
  assert.equal(calls.length, 4);
  assert.equal(unread.byKind[kind], previous);
  response = async () => ({ 12: 3 });
  stream.message(kind);
  await flush();
  assert.equal(calls.length, 5);
  assert.equal(unread.total('/' + kind), 3);
});

test('连续事件合并请求并补查，保证请求期间的新消息和已读结果不遗漏', async () => {
  const unread = useTicketUnread();
  const gate = deferred();
  response = () => gate.promise;
  const loading = unread.refresh(kind);
  await flush();
  for (let i = 0; i < 30; i++) void unread.refresh(kind);
  assert.equal(calls.length, 1);
  response = async () => ({ 12: 4 });
  gate.resolve({ 12: 1 });
  await loading;
  assert.equal(calls.length, 2);
  assert.equal(unread.count(kind, 12), 4);
  response = async () => ({});
  await unread.markRead(kind, 12, 10);
  assert.equal(unread.total('/' + kind), 0);
});

test('后台关闭连接和暂停补查，恢复补查，断线/不支持SSE时仍可获取未读', async () => {
  const unread = useTicketUnread();
  unread.connect();
  const stream = Stream.instances[0];
  stream.open();
  await flush();
  document.hidden = true;
  unread.connect(true);
  assert.equal(stream.readyState, Stream.CLOSED);
  fakeNow += 30000;
  unread.connect();
  await flush();
  assert.equal(calls.length, 2);
  document.hidden = false;
  unread.connect(true);
  Stream.instances[1].open();
  await flush();
  const before = calls.length;
  Stream.instances[1].readyState = 0;
  fakeNow += 30000;
  unread.connect();
  await flush();
  assert.equal(calls.length, before + 2);
  unread.reset();
  globalThis.EventSource = undefined;
  unread.connect();
  await flush();
  assert.equal(calls.length, before + 4);
  globalThis.EventSource = Stream;
});

test('重置后旧未读响应不能写回，外部采购角色不连接工单推送', async () => {
  const unread = useTicketUnread();
  const gate = deferred();
  response = () => gate.promise;
  const loading = unread.refresh(kind);
  await flush();
  unread.reset();
  useAuth().user = { id: 2, role: 'externalPurchasing' };
  unread.connect();
  gate.resolve({ 1: 99 });
  await loading;
  assert.deepEqual(Object.keys(unread.byKind), []);
  assert.equal(Stream.instances.length, 0);
});
