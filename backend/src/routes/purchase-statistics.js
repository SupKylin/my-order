import { Router } from 'express';
import { readPurchaseStatistics } from '../services/purchase-statistics/index.js';

import { readSkuSales } from '../services/purchase-statistics/sku-sales.js';

export function createPurchaseStatisticsRouter() {
  const router = Router();
  router.get('/sku-sales', async (req, res) => res.json(await readSkuSales(req.user)));
  router.get('/', async (req, res) => res.json(await readPurchaseStatistics(req.query, req.user)));
  return router;
}
