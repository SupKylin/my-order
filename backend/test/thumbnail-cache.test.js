import { test } from 'node:test';
import sharp from 'sharp';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  createThumbnailCache,
  thumbnailWorkers,
  reportImageIssue,
} from '../src/lib/excel/thumbnail-cache.js';
import { beginExport, exportProgress } from '../src/services/export-progress.js';

test('并发请求和新缓存实例复用同一文件，地址变化重新下载，失败短期不重试', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'thumbnail-test-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  let calls = 0,
    time = Date.now();
  const download = async (url) => {
    calls++;
    if (url.endsWith('bad')) throw Error('failed');
    return Buffer.from('image');
  };
  const options = { directory, download, now: () => time, failureTtl: 100 };
  const cache = createThumbnailCache(options);
  const url = 'https://i5.walmartimages.com/good';
  await Promise.all(Array.from({ length: 8 }, () => cache.get(url)));
  assert.equal(calls, 1);
  assert.equal((await createThumbnailCache(options).get(url)).toString(), 'image');
  assert.equal(calls, 1);
  await cache.get(url + '2');
  assert.equal(calls, 2);
  const bad = 'https://i5.walmartimages.com/bad';
  assert.equal(await cache.get(bad), null);
  await cache.get(bad);
  assert.equal(calls, 3);
  time += 101;
  await cache.get(bad);
  assert.equal(calls, 4);
  await cache.get('https://example.com/private');
  assert.equal(calls, 4);
});

test('原图在导出之间持久缓存，并合并相同地址的并发下载', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'thumbnail-original-test-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  let calls = 0;
  const original = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#fff' } })
    .png()
    .toBuffer();
  const options = {
    directory: path.join(directory, 'thumbs'),
    originalDirectory: path.join(directory, 'originals'),
    downloadOriginal: async () => {
      calls++;
      return original;
    },
  };
  const url = 'https://i5.walmartimages.com/original';
  const first = createThumbnailCache(options);
  const [one, two] = await Promise.all([first.getOriginal(url), first.getOriginal(url)]);
  assert.deepEqual(one, original);
  assert.deepEqual(two, original);
  assert.equal(calls, 1);
  const second = createThumbnailCache(options);
  assert.deepEqual(await second.getOriginal(url), original);
  assert.equal(calls, 1);
});

test('共享限额且慢请求不阻塞空闲位置，图片过期重新生成', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'thumbnail-test-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  let releaseSlow, nextStarted;
  const slow = new Promise((resolve) => {
    releaseSlow = resolve;
  });
  const started = new Promise((resolve) => {
    nextStarted = resolve;
  });
  let active = 0,
    peak = 0,
    calls = 0;
  const cache = createThumbnailCache({
    directory,
    concurrency: 2,
    ttl: 0,
    now: () => Date.now() + 1000,
    download: async (url) => {
      calls++;
      active++;
      peak = Math.max(peak, active);
      if (url.endsWith('/0')) await slow;
      if (url.endsWith('/2')) nextStarted();
      active--;
      return Buffer.from('image');
    },
  });
  const urls = Array.from({ length: 5 }, (_, i) => 'https://i5.walmartimages.com/' + i);
  const work = thumbnailWorkers(urls, (url) => cache.get(url), 2);
  await started;
  assert.equal(active, 1);
  assert.equal(peak, 2);
  releaseSlow();
  await work;
  await cache.get(urls[0]);
  assert.equal(calls, 6);
});

test('导出进度仅本人可读，重复编号不覆盖他人任务', () => {
  const id = 'export-progress-test-001';
  const update = beginExport(id, 1);
  update({ stage: 'images', completedImages: 2, imageCount: 5 });
  assert.equal(exportProgress(id, 1).completedImages, 2);
  assert.deepEqual(exportProgress(id, 2), { stage: 'waiting' });
  assert.throws(() => beginExport(id, 2), /重复/);
  assert.throws(() => beginExport('../bad', 1), /无效/);
  update({ stage: 'done' });
  assert.equal(exportProgress(id, 1).stage, 'done');
});

async function originalFixture(t, overrides = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'original-resilience-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const original = await sharp({
    create: { width: 16, height: 20, channels: 3, background: '#fff' },
  })
    .png()
    .toBuffer();
  const events = [];
  const waits = [];
  const options = {
    directory: path.join(root, 'thumbs'),
    originalDirectory: path.join(root, 'originals'),
    report: (stage, url, error, extra) => events.push({ stage, code: error?.code, ...extra }),
    sleep: async (ms) => waits.push(ms),
    ...overrides,
  };
  const url = 'https://i5.walmartimages.com/resilience.png';
  return { root, original, events, waits, options, url };
}

test('原图瞬时失败自动重试，并发请求共用三次尝试及成功缓存', async (t) => {
  const f = await originalFixture(t);
  let calls = 0;
  const cache = createThumbnailCache({
    ...f.options,
    downloadOriginal: async () => {
      if (++calls < 3) throw Object.assign(new Error('network'), { code: 'ETIMEDOUT' });
      return f.original;
    },
  });
  const results = await Promise.all([cache.getOriginal(f.url), cache.getOriginal(f.url)]);
  results.forEach((buffer) => assert.deepEqual(buffer, f.original));
  assert.equal(calls, 3);
  assert.deepEqual(f.waits, [500, 1000]);
  assert.deepEqual(await cache.getOriginal(f.url), f.original);
  assert.equal(calls, 3);
});

test('重试耗尽使用过期原图，404不重试，缓存损坏会重新下载', async (t) => {
  const f = await originalFixture(t, { ttl: 0 });
  const filename = path.join(
    f.options.originalDirectory,
    createHash('sha256').update(f.url).digest('hex') + '.bin',
  );
  await fs.mkdir(f.options.originalDirectory);
  await fs.writeFile(filename, f.original);
  await fs.utimes(filename, new Date(0), new Date(0));
  let calls = 0;
  const cache = createThumbnailCache({
    ...f.options,
    downloadOriginal: async () => {
      calls++;
      throw Object.assign(new Error('unavailable'), { status: 503 });
    },
  });
  assert.deepEqual(await cache.getOriginal(f.url), f.original);
  assert.equal(calls, 3);
  assert.ok(f.events.some((event) => event.stage === 'fallback-stale-original'));
  await fs.writeFile(filename, 'corrupt');
  const missing = createThumbnailCache({
    ...f.options,
    downloadOriginal: async () => {
      calls++;
      throw Object.assign(new Error('missing'), { status: 404 });
    },
  });
  assert.equal(await missing.getOriginal(f.url), null);
  assert.equal(calls, 4);
  const recovered = createThumbnailCache({
    ...f.options,
    downloadOriginal: async () => f.original,
  });
  assert.deepEqual(await recovered.getOriginal(f.url), f.original);
  assert.deepEqual(await fs.readFile(filename), f.original);
});

test('缓存写入失败仍返回已下载原图，并记录缓存错误', async (t) => {
  const f = await originalFixture(t);
  await fs.writeFile(f.options.originalDirectory, 'not-a-directory');
  const cache = createThumbnailCache({ ...f.options, downloadOriginal: async () => f.original });
  assert.deepEqual(await cache.getOriginal(f.url), f.original);
  assert.ok(f.events.some((event) => event.stage === 'cache-write'));
});

test('原图与缩略图下载共用限额，失败后下次导出可重新尝试', async (t) => {
  const f = await originalFixture(t);
  let active = 0,
    peak = 0,
    fail = true;
  const download = async () => {
    active++;
    peak = Math.max(peak, active);
    await new Promise((resolve) => setImmediate(resolve));
    active--;
    if (fail) throw Object.assign(new Error('missing'), { status: 404 });
    return f.original;
  };
  const cache = createThumbnailCache({
    ...f.options,
    concurrency: 2,
    download,
    downloadOriginal: download,
  });
  const results = await Promise.all(
    Array.from({ length: 6 }, (_, i) =>
      i % 2 ? cache.get(f.url + i) : cache.getOriginal(f.url + i),
    ),
  );
  assert.ok(results.every((value) => value === null));
  assert.equal(peak, 2);
  fail = false;
  assert.deepEqual(await cache.getOriginal(f.url + '0'), f.original);
});

test('缩略图兜底只读取同URL缓存，拒绝损坏缓存和非官方URL', async (t) => {
  const f = await originalFixture(t);
  const cache = createThumbnailCache({ ...f.options, download: async () => f.original });
  await cache.get(f.url);
  assert.deepEqual(await cache.getCachedThumbnail(f.url), f.original);
  assert.equal(await cache.getCachedThumbnail(f.url + 'other'), null);
  assert.equal(await cache.getCachedThumbnail('https://example.com/x'), null);
  const filename = path.join(
    f.options.directory,
    createHash('sha256').update(f.url).digest('hex') + '.png',
  );
  await fs.writeFile(filename, 'corrupt');
  assert.equal(await cache.getCachedThumbnail(f.url), null);
  assert.ok(f.events.some((event) => event.stage === 'thumbnail-cache-read'));
});

test('图片诊断日志保留阶段及HTTP状态，不输出URL参数或异常正文', (t) => {
  const output = [];
  t.mock.method(console, 'warn', (...args) => output.push(args));
  reportImageIssue(
    'original-download',
    'https://i5.walmartimages.com/x?secret=private',
    Object.assign(new Error('private payload'), { status: 429 }),
    { attempt: 1, retry: true },
  );
  assert.equal(output[0][0], '[export-image]');
  const data = JSON.parse(output[0][1]);
  assert.equal(data.httpStatus, 429);
  assert.equal(data.attempt, 1);
  assert.match(data.imageKey, /^[a-f0-9]{64}$/);
  assert.doesNotMatch(output[0][1], /private|secret|walmartimages/);
});
