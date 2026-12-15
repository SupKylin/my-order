import { nextUnread, unreadByTicket, markTicketRead } from '../services/ticket-unread.js';
import { Router } from 'express';
import {
  purchaseAfterSaleOptions,
  listPurchaseAfterSales,
  createPurchaseAfterSale,
  getPurchaseAfterSale,
  replyPurchaseAfterSale,
  changePurchaseAfterSaleStatus,
  setPurchaseAfterSaleStage,
  setPurchaseAfterSaleResult,
  markSupplierFeedback,
  markPurchaseReplied,
  savePurchaseRefundAmount,
} from '../services/purchase-after-sales.js';

export function createPurchaseAfterSalesRouter() {
  const router = Router();
  router.get('/options', async (req, res) => res.json(await purchaseAfterSaleOptions(req.user)));
  router.get('/', async (req, res) => res.json(await listPurchaseAfterSales(req.query, req.user)));
  router.post('/', async (req, res) =>
    res.status(201).json(await createPurchaseAfterSale(req.body, req.user)),
  );
  router.get('/unread', async (req, res) =>
    res.json(await unreadByTicket('purchase-after-sales', req.user)),
  );
  router.get('/unread/next', async (req, res) =>
    res.json(await nextUnread('purchase-after-sales', req.user, req.query.ticketId)),
  );
  router.put('/:id/read', async (req, res) => {
    await markTicketRead(
      'purchase-after-sales',
      req.params.id,
      req.body?.recordId,
      req.user,
      req.body?.single === true,
    );
    res.sendStatus(204);
  });
  router.get('/:id', async (req, res) =>
    res.json(await getPurchaseAfterSale(req.params.id, req.query, req.user)),
  );
  router.post('/:id/records', async (req, res) =>
    res.status(201).json(await replyPurchaseAfterSale(req.params.id, req.body, req.user)),
  );
  router.post('/:id/status', async (req, res) =>
    res.json(await changePurchaseAfterSaleStatus(req.params.id, req.body, req.user)),
  );
  router.put('/:id/sale-stage', async (req, res) =>
    res.json(await setPurchaseAfterSaleStage(req.params.id, req.body, req.user)),
  );
  router.put('/:id/after-sale-result', async (req, res) =>
    res.json(await setPurchaseAfterSaleResult(req.params.id, req.body, req.user)),
  );
  router.post('/:id/supplier-feedback', async (req, res) =>
    res.json(await markSupplierFeedback(req.params.id, req.user)),
  );
  router.post('/:id/purchase-replied', async (req, res) =>
    res.json(await markPurchaseReplied(req.params.id, req.user)),
  );
  router.put('/:id/refund-amount', async (req, res) =>
    res.json(await savePurchaseRefundAmount(req.params.id, req.body, req.user)),
  );
  return router;
}
