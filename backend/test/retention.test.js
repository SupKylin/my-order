import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import mysql from 'mysql2/promise';
import ExcelJS from 'exceljs';
import { config } from '../src/config.js';
import { auditCutoff } from '../src/lib/audit-context.js';

// 默认模拟线上 UTC 容器，避免本机北京时间掩盖原生 SQL 日期转换错误；可显式指定 TZ 做矩阵验证。
process.env.TZ ||= 'UTC';
const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'order-retention-'));
config.storage = temporary;
const { db, Upload, ImportJob, AuditLog } = await import('../src/models.js');
const { ensureStorage, excelDir, loadUploadedWorkbook } =
  await import('../src/services/storage.js');
const { retentionPreview, applyRetention, importReferences, excelExpiry } =
  await import('../src/services/retention.js');
const isolated = /^my_order_retention_test_\d+$/.test(config.db.database);
const integration = (name, fn) => test(name, { skip: !isolated }, fn);
let connection,
  created = false;
const now = new Date('2026-12-11T05:00:00Z');
const daysAgo = (days) => new Date(+now - days * 86400000);

before(async () => {
  if (!isolated) return;
  connection = await mysql.createConnection({
    host: config.db.host,
    port: config.db.port,
    user: config.db.username,
    password: config.db.password,
  });
  await connection.query(
    `CREATE DATABASE \`${config.db.database}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_bin`,
  );
  created = true;
  await Upload.sync();
  await ImportJob.sync();
  await AuditLog.sync();
  await ensureStorage();
});
after(async () => {
  await db.close();
  if (created) await connection.query(`DROP DATABASE \`${config.db.database}\``);
  await connection?.end();
  await fs.rm(temporary, { recursive: true, force: true });
});

test('日志两个月边界按北京时间处理，兼容月底和闰年', () => {
  assert.equal(auditCutoff(now).toISOString(), '2026-10-11T05:00:00.000Z');
  assert.equal(
    auditCutoff(new Date('2026-04-30T08:00:00Z')).toISOString(),
    '2026-02-28T08:00:00.000Z',
  );
  assert.equal(
    auditCutoff(new Date('2024-04-30T08:00:00Z')).toISOString(),
    '2024-02-29T08:00:00.000Z',
  );
  assert.equal(
    auditCutoff(new Date('2026-01-01T00:00:00+08:00')).toISOString(),
    '2025-10-31T16:00:00.000Z',
  );
});

test('多源导入与重复使用按最长保留期，未完成7天、完成30天', () => {
  const refs = importReferences([
    {
      uploadId: 'a',
      status: 'completed',
      createdAt: daysAgo(40),
      committedAt: daysAgo(29),
      templateSnapshot: { sources: [{ uploadId: 'b' }] },
    },
    { uploadId: 'b', status: 'preview', createdAt: daysAgo(2), templateSnapshot: {} },
  ]);
  assert.equal(refs.get('b').completed, true);
  assert.equal(
    excelExpiry({ createdAt: daysAgo(45) }, refs.get('a'), +daysAgo(40)).expiresAt.toISOString(),
    new Date(+now + 86400000).toISOString(),
  );
  assert.equal(excelExpiry({ createdAt: daysAgo(8) }, null, +daysAgo(8)).expiresAt < now, true);
  assert.equal(
    excelExpiry({ createdAt: daysAgo(40) }, refs.get('b'), +daysAgo(40)).expiresAt > now,
    true,
  );
});

async function upload(age, jobAge, completed = false, sources = []) {
  const id = randomUUID();
  const row = await Upload.create({
    id,
    kind: 'excel',
    filename: id + '.xlsx',
    uploadedBy: 1,
    createdAt: daysAgo(age),
  });
  const target = path.join(excelDir, row.filename);
  const book = new ExcelJS.Workbook();
  book.addWorksheet('采购').addRow(['订单号']);
  await book.xlsx.writeFile(target);
  await fs.utimes(target, daysAgo(age), daysAgo(age));
  if (jobAge != null)
    await ImportJob.create({
      id: randomUUID(),
      uploadId: id,
      status: completed ? 'completed' : 'preview',
      createdBy: 1,
      createdAt: daysAgo(jobAge),
      committedAt: completed ? daysAgo(jobAge) : null,
      templateSnapshot: { sources },
      rows: [],
      errors: [],
      warnings: [],
    });
  return row;
}

integration('预览无删除；只清过期原文件；历史记录、图片、近期文件与日志边界保持', async () => {
  const expired = await upload(45, 40, true);
  const unfinished = await upload(10, null);
  const recent = await upload(45, 20, true);
  const source = await upload(45, null);
  await upload(45, 20, true, [{ uploadId: source.id }]);
  const touched = await upload(45, null);
  await fs.utimes(path.join(excelDir, touched.filename), daysAgo(1), daysAgo(1));
  const image = path.join(temporary, 'images', 'protected.webp');
  await fs.writeFile(image, 'business-image');
  await AuditLog.bulkCreate([
    { action: 'expired', createdAt: new Date(+auditCutoff(now) - 1000) },
    { action: 'boundary', createdAt: auditCutoff(now) },
  ]);
  const snapshot = JSON.stringify((await ImportJob.findAll()).map((row) => row.toJSON()));
  const plan = await retentionPreview(now);
  assert.equal(plan.audit.expired, 1);
  assert.deepEqual(
    new Set(plan.excel.files.map((file) => file.id)),
    new Set([expired.id, unfinished.id]),
  );
  assert.ok((await fs.stat(path.join(excelDir, expired.filename))).size > 0);
  const result = await applyRetention(now);
  assert.equal(result.files, 2);
  assert.equal(result.auditDeleted, 1);
  assert.equal(result.auditRemaining, 0);
  assert.equal(await AuditLog.count({ where: { action: 'boundary' } }), 1);
  assert.equal(JSON.stringify((await ImportJob.findAll()).map((row) => row.toJSON())), snapshot);
  assert.ok(await Upload.findByPk(expired.id));
  assert.equal(await fs.readFile(image, 'utf8'), 'business-image');
  assert.ok(await fs.stat(path.join(excelDir, recent.filename)));
  assert.ok(await fs.stat(path.join(excelDir, source.filename)));
  await assert.rejects(loadUploadedWorkbook(expired), (error) => error.status === 410);
  assert.equal((await applyRetention(now)).files, 0);
});

integration('真实Excel读取刷新保留时间，路径异常不进入清理候选', async () => {
  const row = await upload(50, null);
  assert.equal((await loadUploadedWorkbook(row)).workbook.worksheets.length, 1);
  const bad = await Upload.create({
    id: randomUUID(),
    kind: 'excel',
    filename: '../images/protected.webp',
    uploadedBy: 1,
    createdAt: daysAgo(99),
  });
  const plan = await retentionPreview(now);
  assert.ok(!plan.excel.files.some((file) => [row.id, bad.id].includes(file.id)));
});

integration('清理等待上传行锁并复核使用时间，避免删除正在重新读取的文件', async () => {
  const row = await upload(50, null);
  let cleanup;
  await db.transaction(async (transaction) => {
    await Upload.findByPk(row.id, { transaction, lock: transaction.LOCK.UPDATE });
    cleanup = applyRetention(now);
    await new Promise((resolve) => setTimeout(resolve, 100));
    await fs.utimes(path.join(excelDir, row.filename), now, now);
  });
  assert.equal((await cleanup).files, 0);
  assert.ok(await fs.stat(path.join(excelDir, row.filename)));
});

integration('日志每批1000条，积压能跨批清理且保留边界日志', async () => {
  await AuditLog.bulkCreate(
    Array.from({ length: 1001 }, () => ({ action: 'old-batch', createdAt: daysAgo(100) })),
  );
  assert.equal((await applyRetention(now)).auditDeleted, 1001);
  assert.equal(await AuditLog.count({ where: { action: 'old-batch' } }), 0);
  assert.equal(await AuditLog.count({ where: { action: 'boundary' } }), 1);
});
