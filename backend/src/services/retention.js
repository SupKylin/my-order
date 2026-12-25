import fs from 'node:fs/promises';
import path from 'node:path';
import { Op } from 'sequelize';
import { db, Upload, ImportJob, AuditLog } from '../models.js';
import { auditCutoff } from '../lib/audit-context.js';
import { cleanupAudit } from './audit.js';
import { excelDir } from './storage.js';

const DAY = 86400000;
const filePattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\.xlsx$/i;

/** 多文件导入的每个来源都参与保留；不读取体积很大的 rows/errors。 */
export function importReferences(jobs) {
  const refs = new Map();
  for (const job of jobs) {
    for (const id of new Set([
      job.uploadId,
      ...(job.templateSnapshot?.sources || []).map((s) => s.uploadId),
    ])) {
      if (!id) continue;
      const ref = refs.get(id) || { completed: false, lastUsed: 0 };
      ref.completed ||= job.status === 'completed';
      ref.lastUsed = Math.max(
        ref.lastUsed,
        +new Date(job.createdAt),
        +new Date(job.committedAt || 0),
      );
      refs.set(id, ref);
    }
  }
  return refs;
}

export function excelExpiry(upload, reference, modifiedAt) {
  const days = reference?.completed ? 30 : 7;
  const lastUsed = Math.max(+new Date(upload.createdAt), reference?.lastUsed || 0, modifiedAt);
  return { days, expiresAt: new Date(lastUsed + days * DAY) };
}

async function references(transaction, uploadId) {
  return importReferences(
    await ImportJob.findAll({
      ...(uploadId
        ? {
            where: {
              [Op.or]: [
                { uploadId },
                db.literal(
                  `JSON_SEARCH(\`templateSnapshot\`, 'one', ${db.escape(uploadId)}, NULL, '$.sources[*].uploadId') IS NOT NULL`,
                ),
              ],
            },
          }
        : {}),
      attributes: ['uploadId', 'templateSnapshot', 'status', 'createdAt', 'committedAt'],
      raw: true,
      transaction,
    }),
  );
}

async function safeFile(upload) {
  if (
    upload.kind !== 'excel' ||
    !filePattern.test(upload.filename) ||
    upload.filename !== `${upload.id}.xlsx`
  )
    return null;
  // 只处理受管 UUID 文件；拒绝链接和整个目录被替换为链接的情况。
  const root = path.resolve(excelDir);
  if ((await fs.realpath(root)) !== root) throw new Error('Excel 目录不是独立真实目录，停止清理');
  const target = path.join(root, upload.filename);
  try {
    const stat = await fs.lstat(target);
    return stat.isFile() && !stat.isSymbolicLink() ? { target, stat } : null;
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

export async function retentionPreview(now = new Date()) {
  const refs = await references();
  const candidates = [];
  let offset = 0;
  for (;;) {
    const uploads = await Upload.findAll({
      where: { kind: 'excel' },
      attributes: ['id', 'filename', 'kind', 'createdAt'],
      order: [['id', 'ASC']],
      limit: 500,
      offset,
      raw: true,
    });
    for (const upload of uploads) {
      const file = await safeFile(upload);
      if (!file) continue;
      const expiry = excelExpiry(upload, refs.get(upload.id), file.stat.mtimeMs);
      if (expiry.expiresAt < now)
        candidates.push({
          id: upload.id,
          filename: upload.filename,
          bytes: file.stat.size,
          ...expiry,
          reason: refs.get(upload.id)?.completed ? '已完成导入，超过30天' : '未完成导入，超过7天',
        });
    }
    if (uploads.length < 500) break;
    offset += uploads.length;
  }
  return {
    generatedAt: now.toISOString(),
    audit: {
      cutoff: auditCutoff(now).toISOString(),
      expired: await AuditLog.count({ where: { createdAt: { [Op.lt]: auditCutoff(now) } } }),
    },
    excel: {
      count: candidates.length,
      bytes: candidates.reduce((sum, file) => sum + file.bytes, 0),
      files: candidates,
    },
  };
}

/** 默认只预览。实际清理时与文件读取共用上传记录行锁，删除前重新检查关联和使用时间。 */
export async function applyRetention(now = new Date()) {
  const plan = await retentionPreview(now);
  let files = 0,
    bytes = 0;
  for (const candidate of plan.excel.files) {
    await db.transaction(async (transaction) => {
      const upload = await Upload.findByPk(candidate.id, {
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      if (!upload) return;
      const file = await safeFile(upload);
      if (!file) return;
      const ref = (await references(transaction, upload.id)).get(upload.id);
      if (!(excelExpiry(upload, ref, file.stat.mtimeMs).expiresAt < now)) return;
      await fs.unlink(file.target);
      files++;
      bytes += file.stat.size;
      // Upload/ImportJob 元数据与业务图片全部保留。
    });
  }
  return {
    files,
    bytes,
    auditDeleted: await cleanupAudit(now),
    auditRemaining: await AuditLog.count({ where: { createdAt: { [Op.lt]: auditCutoff(now) } } }),
  };
}
