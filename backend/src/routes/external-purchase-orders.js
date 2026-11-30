import { Router } from 'express';
import {
  readConversation,
  sendConversation,
  changeConversationStatus,
} from '../services/procurement-conversations.js';
import {
  listExternalOrders,
  externalMetadata,
  readExternalOrder,
  updateExternalOrder,
  exportExternalOrders,
} from '../services/external-purchase-orders.js';

export function createExternalPurchaseOrdersRouter() {
  const router = Router();
  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  router.get('/meta', async (req, res) => res.json(await externalMetadata(req.user)));
  router.get('/', async (req, res) => res.json(await listExternalOrders(req.query, req.user)));
  router.post('/export', async (req, res) => {
    const buffer = await exportExternalOrders(req.body.filters || {}, req.user);
    res.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.set(
      'Content-Disposition',
      `attachment; filename*=UTF-8''${encodeURIComponent('外部人员待采购订单.xlsx')}`,
    );
    res.send(Buffer.from(buffer));
  });
  router.get('/:id', async (req, res) =>
    res.json(await readExternalOrder(req.params.id, req.user)),
  );
  router.get('/:id/conversation', async (req, res) =>
    res.json(await readConversation(req.params.id, req.query, req.user)),
  );
  router.post('/:id/conversation/messages', async (req, res) =>
    res.json(await sendConversation(req.params.id, req.body, req.user)),
  );
  router.put('/:id/conversation/status', async (req, res) =>
    res.json(await changeConversationStatus(req.params.id, req.body, req.user)),
  );
  router.put('/:id', async (req, res) =>
    res.json(await updateExternalOrder(req.params.id, req.body, req.user)),
  );
  return router;
}
