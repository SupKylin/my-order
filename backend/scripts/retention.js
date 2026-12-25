import { db } from '../src/models.js';
import { retentionPreview, applyRetention } from '../src/services/retention.js';

try {
  const args = process.argv.slice(2);
  if (args.some((arg) => !['--apply', '--preview'].includes(arg)) || args.length > 1)
    throw new Error('用法：node backend/scripts/retention.js [--preview|--apply]；默认只读预览');
  const result = args.includes('--apply') ? await applyRetention() : await retentionPreview();
  console.log(JSON.stringify(result, null, 2));
} catch (error) {
  console.error('保留策略任务失败：', error.message);
  process.exitCode = 1;
} finally {
  await db.close();
}
