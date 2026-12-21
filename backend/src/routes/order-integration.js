import { Router } from 'express';
import { createHash, timingSafeEqual } from 'node:crypto';
import { rateLimit } from 'express-rate-limit';
import { config } from '../config.js';
import { assert } from '../errors.js';
import { normalizeValue } from '../validation.js';
import { listIntegrationOrders } from '../services/orders.js';
import { updateIntegrationPurchases } from '../services/order-integration.js';

const queryKeys = new Set(['orderNumbers', 'shopNames', 'shopName', 'startDate', 'endDate']);

export function integrationOrderQuery(input) {
  for (const [key, value] of Object.entries(input)) {
    assert(queryKeys.has(key), `不支持的查询参数：${key}`);
    assert(typeof value === 'string', `查询参数 ${key} 必须是单个字符串`);
  }
  const query = { ...input };
  for (const key of ['startDate', 'endDate']) {
    assert(query[key] !== undefined, `${key} 为必填参数，请使用 YYYY-MM-DD`);
    assert(/^\d{4}-\d{2}-\d{2}$/.test(query[key]), `${key} 请使用 YYYY-MM-DD`);
    let normalized;
    try {
      normalized = normalizeValue({ type: 'date' }, query[key]);
    } catch {
      /* 统一返回400 */
    }
    assert(normalized === query[key], `${key} 日期无效`);
  }
  assert(query.startDate <= query.endDate, '开始日期不能晚于结束日期');
  if (query.shopName !== undefined) {
    assert(query.shopName.trim() && query.shopName.length <= 191, '店铺名无效');
  }
  return query;
}

export function createOrderIntegrationRouter() {
  const router = Router();
  router.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  router.use(
    rateLimit({
      windowMs: 60 * 1000,
      limit: 120,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      message: { message: '订单对接请求过于频繁，请稍后重试' },
    }),
  );
  router.use((req, _res, next) => {
    const expected = config.orderIntegrationKeyHash;
    assert(/^[a-f0-9]{64}$/i.test(expected), '订单对接接口尚未启用', 503);
    const key = req.get('X-API-Key');
    assert(
      typeof key === 'string' && key.length >= 32 && key.length <= 256,
      'API Key 无效或缺失',
      401,
    );
    const digest = createHash('sha256').update(key, 'utf8').digest();
    assert(timingSafeEqual(digest, Buffer.from(expected, 'hex')), 'API Key 无效或缺失', 401);
    next();
  });
  router.all('/orders', async (req, res) => {
    if (req.method !== 'GET') {
      return res.set('Allow', 'GET').status(405).json({ message: '此接口只允许 GET 查询' });
    }
    // 用户明确授权全部店铺；此只读服务不创建用户或登录会话。
    const result = await listIntegrationOrders(integrationOrderQuery(req.query));
    res.json(result);
  });
  router.all('/orders/purchases', async (req, res) => {
    if (req.method !== 'PATCH')
      return res
        .set('Allow', 'PATCH')
        .status(405)
        .json({ message: '此接口只允许 PATCH 批量更新采购信息' });
    assert(req.is('application/json'), '请使用 Content-Type: application/json', 415);
    assert(Object.keys(req.query).length === 0, '写入接口不接受查询参数，请在JSON中指定商品明细');
    res.json(await updateIntegrationPurchases(req.body));
  });
  // 不回落到原登录路由，避免密钥意外获得其他业务接口权限。
  router.use((_req, res) => res.status(404).json({ message: '对接接口不存在' }));
  return router;
}
