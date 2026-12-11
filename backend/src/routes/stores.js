import { Router } from 'express';
import { saveStoreOperators, storeOperatorSettings } from '../services/store-operators.js';
import { listStores, saveStore, unbindStore } from '../services/stores.js';

export function createStoresRouter() {
  const router = Router();
  router.get('/', async (req, res) => res.json(await listStores()));
  router.get('/:id/operators', async (req, res) =>
    res.json(await storeOperatorSettings(req.params.id, req.user)),
  );
  router.put('/:id/operators', async (req, res) =>
    res.json(await saveStoreOperators(req.params.id, req.body, req.user)),
  );
  router.post('/', async (req, res) =>
    res.status(201).json(await saveStore(null, req.body, req.user)),
  );
  router.put('/:id', async (req, res) =>
    res.json(await saveStore(req.params.id, req.body, req.user)),
  );
  router.post('/:id/unbind', async (req, res) =>
    res.json(await unbindStore(req.params.id, req.body, req.user)),
  );
  return router;
}
