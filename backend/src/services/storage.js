import path from 'node:path';
import fs from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { config } from '../config.js';
import { db, Upload } from '../models.js';
import { AppError } from '../errors.js';
export const imageDir = path.join(config.storage, 'images');
export const excelDir = path.join(config.storage, 'excel');
export async function ensureStorage() {
  await fs.mkdir(imageDir, { recursive: true });
  await fs.mkdir(excelDir, { recursive: true });
}
export function uploadPath(upload) {
  return path.join(upload.kind === 'excel' ? excelDir : imageDir, upload.filename);
}
/** 与过期原文件清理互斥；解析后图片和预览会另行保存，不再依赖原文件。 */
export async function loadUploadedWorkbook(upload) {
  return db.transaction(async (transaction) => {
    const current = await Upload.findByPk(upload.id, {
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (current?.kind !== 'excel') throw new AppError(404, '上传文件不存在');
    const target = uploadPath(current);
    try {
      const now = new Date();
      await fs.utimes(target, now, now);
      const { loadWorkbook } = await import('../lib/excel/index.js');
      return await loadWorkbook(target);
    } catch (error) {
      if (error.code === 'ENOENT')
        throw new AppError(410, 'Excel 原文件已过期或不存在，请重新上传；历史导入结果仍保留');
      throw error;
    }
  });
}
export async function saveImage(buffer, userId, originalName = '嵌入图片') {
  if (buffer.length > 15 * 1024 * 1024) throw new AppError(400, '单张图片不能超过 15 MB');
  const id = randomUUID(),
    filename = `${id}.webp`;
  let full, thumb;
  try {
    // sharp 只在真正处理图片时加载，普通订单查询无需初始化原生图像库。
    const { default: sharp } = await import('sharp');
    const source = sharp(buffer, { limitInputPixels: 40000000, failOn: 'error' }).rotate();
    full = await source
      .clone()
      .resize(2200, 2200, { fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 88 })
      .toBuffer();
    thumb = await source
      .clone()
      .resize(320, 320, { fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 80 })
      .toBuffer();
  } catch {
    throw new AppError(400, '图片无法解码或像素过大，请使用 PNG、JPG、GIF 或 WebP');
  }
  await fs.writeFile(path.join(imageDir, filename), full);
  await fs.writeFile(path.join(imageDir, `${id}.thumb.webp`), thumb);
  try {
    await Upload.create({
      id,
      filename,
      originalName: String(originalName).slice(0, 255),
      kind: 'image',
      size: full.length,
      mime: 'image/webp',
      uploadedBy: userId,
    });
  } catch (e) {
    await fs.rm(path.join(imageDir, filename), { force: true });
    await fs.rm(path.join(imageDir, `${id}.thumb.webp`), { force: true });
    throw e;
  }
  const relativePath = `/uploads/images/${filename}`;
  return {
    id,
    path: relativePath,
    url: config.publicBase + relativePath,
    thumbnailUrl: `${config.publicBase}/uploads/images/${id}.thumb.webp`,
  };
}
export async function saveExcel(file, userId) {
  if (!file || !/\.xlsx$/i.test(file.originalname))
    throw new AppError(400, '请上传 .xlsx 文件；旧版 .xls 请先另存为 .xlsx');
  const handle = await fs.open(file.path, 'r');
  const signature = Buffer.alloc(2);
  try {
    await handle.read(signature, 0, 2, 0);
  } finally {
    await handle.close();
  }
  if (signature[0] !== 0x50 || signature[1] !== 0x4b)
    throw new AppError(400, '文件不是有效的 XLSX 工作簿');
  const id = randomUUID(),
    filename = `${id}.xlsx`;
  await fs.rename(file.path, path.join(excelDir, filename));
  try {
    return await Upload.create({
      id,
      filename,
      originalName: Buffer.from(file.originalname, 'latin1').toString('utf8').slice(0, 255),
      kind: 'excel',
      size: file.size,
      mime: file.mimetype,
      uploadedBy: userId,
    });
  } catch (e) {
    await fs.rm(path.join(excelDir, filename), { force: true });
    throw e;
  }
}
