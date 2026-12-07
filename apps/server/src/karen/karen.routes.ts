import {
  karenCollectionInputSchema,
  karenCollectionUpdateSchema,
  karenEnvironmentInputSchema,
  karenResolveInputSchema,
  karenSavedRequestInputSchema,
  karenSavedRequestUpdateSchema,
  karenSendInputSchema,
} from '@jarvis/shared';
import { Router } from 'express';
import { z } from 'zod';
import { parseInput } from '../middleware/validate.js';
import type { KarenService } from './karen.service.js';

const idSchema = z.string().min(1).max(64);

/** K.A.R.E.N. routes, mounted at `/api/karen`. */
export function createKarenRouter(service: KarenService): Router {
  const router = Router();
  const store = service.store;
  const id = (value: unknown) => parseInput(idSchema, value);

  // Sending
  router.post('/send', async (req, res) => {
    res.json(await service.send(parseInput(karenSendInputSchema, req.body)));
  });
  router.post('/send/:requestId/cancel', (req, res) => {
    res.json({ cancelled: service.cancel(id(req.params.requestId)) });
  });
  router.post('/resolve', (req, res) => {
    res.json(service.resolve(parseInput(karenResolveInputSchema, req.body)));
  });

  // Environments (the globals are the environment with id `globals`)
  router.get('/environments', (_req, res) => {
    res.json(store.environments());
  });
  router.post('/environments', (req, res) => {
    const input = parseInput(karenEnvironmentInputSchema, req.body);
    res.status(201).json(store.createEnvironment(input.name, input.variables));
  });
  router.put('/environments/:id', (req, res) => {
    const input = parseInput(karenEnvironmentInputSchema, req.body);
    res.json(store.updateEnvironment(id(req.params.id), input.name, input.variables));
  });
  router.delete('/environments/:id', (req, res) => {
    store.deleteEnvironment(id(req.params.id));
    res.json({ deleted: true });
  });

  // Collections and saved requests
  router.get('/collections', (_req, res) => {
    res.json(store.collections());
  });
  router.post('/collections', (req, res) => {
    const input = parseInput(karenCollectionInputSchema, req.body);
    res.status(201).json(store.createCollection(input.name, input.parentId));
  });
  router.patch('/collections/:id', (req, res) => {
    res.json(
      store.updateCollection(id(req.params.id), parseInput(karenCollectionUpdateSchema, req.body)),
    );
  });
  router.delete('/collections/:id', (req, res) => {
    store.deleteCollection(id(req.params.id));
    res.json({ deleted: true });
  });
  router.post('/requests', (req, res) => {
    const input = parseInput(karenSavedRequestInputSchema, req.body);
    res.status(201).json(store.saveRequest(input.collectionId, input.name, input.request));
  });
  router.put('/requests/:id', (req, res) => {
    res.json(
      store.updateRequest(id(req.params.id), parseInput(karenSavedRequestUpdateSchema, req.body)),
    );
  });
  router.post('/requests/:id/duplicate', (req, res) => {
    res.status(201).json(store.duplicateRequest(id(req.params.id)));
  });
  router.delete('/requests/:id', (req, res) => {
    store.deleteRequest(id(req.params.id));
    res.json({ deleted: true });
  });

  // History
  router.get('/history', (_req, res) => {
    res.json(store.listHistory());
  });
  router.get('/history/:id', (req, res) => {
    res.json(store.getHistory(id(req.params.id)));
  });
  router.delete('/history/:id', (req, res) => {
    store.deleteHistory(id(req.params.id));
    res.json({ deleted: true });
  });
  router.delete('/history', (_req, res) => {
    store.clearHistory();
    res.json({ deleted: true });
  });

  return router;
}
