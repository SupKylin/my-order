import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes, createHash } from 'node:crypto';
import dotenv from 'dotenv';

// 仅显式执行时生成；不随服务启动生成，也不向终端输出原始密钥。
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const envPath = path.join(root, '.env');
const keyPath = path.join(root, 'storage/private/order-integration-api-key.txt');
const variable = 'ORDER_INTEGRATION_API_KEY_SHA256';
const envText = await fs.readFile(envPath, 'utf8');
if (dotenv.parse(envText)[variable]?.trim() || process.env[variable]?.trim()) {
  throw new Error('已配置对接密钥，不自动覆盖；如需更换，请先停用旧密钥并另行配置。');
}
const key = 'ord_' + randomBytes(32).toString('base64url');
const digest = createHash('sha256').update(key).digest('hex');
await fs.mkdir(path.dirname(keyPath), { recursive: true });
await fs.writeFile(
  keyPath,
  [
    '订单与采购信息对接 API Key（请单独交付指定同事，不提交 Git）',
    '权限：全部店铺完整明细查询 GET /api/integration/orders；采购白名单批量更新 PATCH /api/integration/orders/purchases。',
    'API Key: ' + key,
    '',
    '服务器部署配置（仅摘要，不是调用时使用的密钥）：',
    variable + '=' + digest,
    '',
    '状态：本地已生成；服务器尚未发布和配置，当前不能用于线上新接口。',
    '本地修改 .env 后须由新的后端进程加载；不修改数据库。',
    '',
  ].join('\n'),
  { encoding: 'utf8', flag: 'wx', mode: 0o600 },
);
const pattern = /^\s*(?:export\s+)?ORDER_INTEGRATION_API_KEY_SHA256\s*=.*$/gm;
const clean = envText.replace(pattern, '').trimEnd();
await fs.writeFile(envPath, clean + '\n' + variable + '=' + digest + '\n', {
  encoding: 'utf8',
  mode: 0o600,
});
console.log('本地密钥已生成，服务端仅保存 SHA-256 摘要。');
console.log('交付文件：' + keyPath);
console.log('本地配置：' + envPath + '（重新加载后端后生效）');
