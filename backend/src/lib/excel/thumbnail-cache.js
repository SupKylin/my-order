import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { config } from '../../config.js';
import { walmartImage } from '../product-image.js';
import sharp from 'sharp';
import { setTimeout as delay } from 'node:timers/promises';

const maxImageBytes = 5 * 1024 * 1024;
const maxOriginalImageBytes = 15 * 1024 * 1024;

/** 日志不包含完整 URL、查询参数或异常正文；imageKey 可定位同一图片的所有尝试。 */
export function reportImageIssue(stage, url, error, extra = {}) {
  const code = String(error?.code || error?.cause?.code || error?.name || 'Error');
  console.warn(
    '[export-image]',
    JSON.stringify({
      stage,
      imageKey: createHash('sha256').update(String(url)).digest('hex'),
      code: /^[A-Za-z0-9_]+$/.test(code) ? code : 'Error',
      ...(Number.isInteger(error?.status) ? { httpStatus: error.status } : {}),
      ...extra,
    }),
  );
}

function imageError(code, status) {
  return Object.assign(new Error(code), { code, status });
}

/** 下载原图用于高分辨率导出，不做缩放或有损重编码。 */
export async function downloadOriginalImage(url) {
  const safeUrl = walmartImage(url);
  if (!safeUrl) throw imageError('INVALID_IMAGE_URL');
  const response = await fetch(safeUrl, { redirect: 'error', signal: AbortSignal.timeout(12000) });
  if (!response.ok) {
    await response.body?.cancel();
    throw imageError('IMAGE_HTTP_ERROR', response.status);
  }
  if (Number(response.headers.get('content-length')) > maxOriginalImageBytes) {
    await response.body?.cancel();
    throw imageError('IMAGE_TOO_LARGE');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > maxOriginalImageBytes) throw imageError('IMAGE_TOO_LARGE');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function validateOriginal(buffer) {
  try {
    await sharp(buffer, { limitInputPixels: 40000000, failOn: 'error' }).metadata();
    return buffer;
  } catch {
    throw imageError('INVALID_IMAGE_DATA');
  }
}

function retryable(error) {
  if (['IMAGE_TOO_LARGE', 'INVALID_IMAGE_URL', 'INVALID_IMAGE_DATA'].includes(error?.code))
    return false;
  return !error?.status || [408, 429].includes(error.status) || error.status >= 500;
}

/** 单次下载有大小和超时上限，只允许官方地址且不跟随重定向。 */
export async function downloadThumbnail(url) {
  // 先检查原生依赖，避免依赖缺失时仍下载整张原图。
  const { default: sharp } = await import('sharp');
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(8000) });
  if (!response.ok || Number(response.headers.get('content-length')) > maxImageBytes) {
    await response.body?.cancel();
    throw new Error('商品图片下载失败');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > maxImageBytes) throw new Error('商品图片过大');
    chunks.push(chunk);
  }
  return sharp(Buffer.concat(chunks), { limitInputPixels: 40000000, failOn: 'error' })
    .rotate()
    .resize(96, 96, { fit: 'contain', background: '#ffffff' })
    .png()
    .toBuffer();
}

/** 持久化缩略图；所有导出和后台预热共享并发限额及同地址的在途请求。 */
export function createThumbnailCache({
  directory = path.join(config.storage, 'cache', 'product-thumbnails-v1'),
  originalDirectory = path.join(config.storage, 'cache', 'original-images-v1'),
  downloadOriginal = downloadOriginalImage,
  download = downloadThumbnail,
  concurrency = 6,
  ttl = 7 * 24 * 60 * 60 * 1000,
  failureTtl = 5 * 60 * 1000,
  now = Date.now,
  sleep = delay,
  report = reportImageIssue,
} = {}) {
  const pending = new Map();
  const pendingOriginal = new Map();
  const failures = new Map();
  const queue = [];
  let active = 0;
  const drain = () => {
    while (active < concurrency && queue.length) {
      const task = queue.shift();
      active += 1;
      task
        .run()
        .then(task.resolve, task.reject)
        .finally(() => {
          active -= 1;
          drain();
        });
    }
  };
  const schedule = (run) =>
    new Promise((resolve, reject) => {
      queue.push({ run, resolve, reject });
      drain();
    });
  async function load(url) {
    const filename = path.join(directory, createHash('sha256').update(url).digest('hex') + '.png');
    try {
      const stat = await fs.stat(filename);
      if (now() - stat.mtimeMs < ttl) return await fs.readFile(filename);
    } catch {
      /* 首次导出或文件已被清理时重新生成。 */
    }
    if ((failures.get(url) || 0) > now()) return null;
    return schedule(async () => {
      try {
        const buffer = await download(url);
        await fs.mkdir(directory, { recursive: true });
        const temporary = filename + '.' + randomUUID() + '.tmp';
        try {
          await fs.writeFile(temporary, buffer);
          await fs.rename(temporary, filename);
        } finally {
          await fs.rm(temporary, { force: true });
        }
        failures.delete(url);
        return buffer;
      } catch {
        // 短期失败不反复下载，且限制失败地址集合，避免长期运行无限增长。
        for (const [key, expiry] of failures) if (expiry <= now()) failures.delete(key);
        if (failures.size >= 5000) failures.delete(failures.keys().next().value);
        failures.set(url, now() + failureTtl);
        return null;
      }
    });
  }
  async function saveOriginal(filename, buffer, url) {
    const temporary = filename + '.' + randomUUID() + '.tmp';
    try {
      await fs.mkdir(originalDirectory, { recursive: true });
      await fs.writeFile(temporary, buffer);
      await fs.rename(temporary, filename);
    } catch (error) {
      // 缓存不可写不应丢弃已经下载成功的图片。
      report('cache-write', url, error);
    } finally {
      await fs.rm(temporary, { force: true }).catch(() => {});
    }
  }
  async function loadOriginal(url) {
    const filename = path.join(
      originalDirectory,
      createHash('sha256').update(url).digest('hex') + '.bin',
    );
    let stale = null;
    try {
      const stat = await fs.stat(filename);
      stale = await validateOriginal(await fs.readFile(filename));
      if (now() - stat.mtimeMs < ttl) return stale;
    } catch (error) {
      if (error.code !== 'ENOENT') report('cache-read', url, error);
    }
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        // 原图和缩略图共用并发限额；退避等待不占用下载位置。
        const buffer = await schedule(async () => validateOriginal(await downloadOriginal(url)));
        await saveOriginal(filename, buffer, url);
        return buffer;
      } catch (error) {
        const retry = attempt < 3 && retryable(error);
        report('original-download', url, error, { attempt, retry });
        if (!retry) break;
        await sleep(attempt * 500);
      }
    }
    if (stale) report('fallback-stale-original', url);
    return stale;
  }
  return {
    get(value) {
      const url = walmartImage(value);
      if (!url) return Promise.resolve(null);
      if (!pending.has(url))
        pending.set(
          url,
          load(url).finally(() => pending.delete(url)),
        );
      return pending.get(url);
    },
    getOriginal(value) {
      const url = walmartImage(value);
      if (!url) return Promise.resolve(null);
      if (!pendingOriginal.has(url)) {
        pendingOriginal.set(
          url,
          loadOriginal(url).finally(() => pendingOriginal.delete(url)),
        );
      }
      return pendingOriginal.get(url);
    },
    async getCachedThumbnail(value) {
      const url = walmartImage(value);
      if (!url) return null;
      const filename = path.join(
        directory,
        createHash('sha256').update(url).digest('hex') + '.png',
      );
      try {
        // 同一地址的旧缩略图也可兜底，不再次请求已经失败的原图。
        return await validateOriginal(await fs.readFile(filename));
      } catch (error) {
        if (error.code !== 'ENOENT') report('thumbnail-cache-read', url, error);
        return null;
      }
    },
  };
}

export const thumbnailCache = createThumbnailCache();

/** 连续补位的任务池，不等待同批最慢请求；内存中只保留有限工作任务。 */
export async function thumbnailWorkers(values, task, concurrency = 6) {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(concurrency, values.length) }, async () => {
      while (next < values.length) await task(values[next++]);
    }),
  );
}
