import { walmartImage } from '../product-image.js';
import { thumbnailCache, thumbnailWorkers, reportImageIssue } from './thumbnail-cache.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { config } from '../../config.js';

function imageValues(value) {
  if (Array.isArray(value)) return value;
  if (typeof value !== 'string' || !value) return value ? [value] : [];
  try {
    const parsed = JSON.parse(value);
    if (Array.isArray(parsed)) return parsed;
  } catch {}
  return [value];
}

/** 为导出读取完整图片；失败时保留可点击的原图链接。 */
export function createProductThumbnails(workbook, cache = thumbnailCache) {
  const images = new Map();
  const embedded = [];
  return {
    async prepare(items, imageFields, onProgress = () => {}) {
      const sources = new Set();
      for (const item of items) {
        for (const key of imageFields) {
          for (const source of imageValues(item[key])) sources.add(source);
        }
      }
      const pending = [...sources].filter((source) => !images.has(source));
      let completed = 0;
      onProgress(completed, pending.length);
      await thumbnailWorkers(pending, async (source) => {
        let buffer = null;
        const url = walmartImage(source);
        if (url) buffer = cache.getOriginal ? await cache.getOriginal(url) : await cache.get(url);
        else if (typeof source === 'string' && source.startsWith('/uploads/images/')) {
          try {
            const filename = path.basename(source);
            buffer = await fs.readFile(path.join(config.storage, 'images', filename));
          } catch (error) {
            reportImageIssue('local-read', source, error);
            buffer = null;
          }
        }
        if (buffer) {
          try {
            const image = sharp(buffer, { limitInputPixels: 40000000, failOn: 'error' });
            const { format } = await image.metadata();
            // WPS 单元格图片对 WebP 支持不稳定，转为 PNG 只做无损格式转换，不缩放像素。
            if (format === 'webp') buffer = await image.png().toBuffer();
          } catch (error) {
            reportImageIssue('image-decode', source, error);
            buffer = null;
          }
        }
        if (!buffer && url && cache.getCachedThumbnail) {
          buffer = await cache.getCachedThumbnail(url);
          if (buffer) reportImageIssue('fallback-thumbnail', url);
        }
        if (!buffer && url) reportImageIssue('image-unavailable', url);
        images.set(source, buffer);
        onProgress(++completed, pending.length);
      });
    },
    async add(sheet, row, column, values) {
      const list = imageValues(values);
      if (!list.length) return;
      const cell = row.getCell(column);
      const available = list
        .map((source) => ({ source, buffer: images.get(source), url: walmartImage(source) }))
        .filter((entry) => entry.buffer);
      if (!available.length) {
        const url = walmartImage(list[0]);
        if (url) cell.value = { text: '图片加载失败，点击查看原图', hyperlink: url };
        return;
      }
      // ExcelJS 会省略无值且无样式的单元格；保留临时路径值，打包阶段再替换为 DISPIMG 公式。
      cell.value = available[0].url || available[0].source;
      cell.note = list.join('\n');
      row.height = Math.max(row.height || 15, 140);
      const entry = available[0];
      embedded.push({
        row: row.number,
        column,
        url: entry.url || entry.source,
        buffer: entry.buffer,
      });
    },
    embedded,
  };
}
