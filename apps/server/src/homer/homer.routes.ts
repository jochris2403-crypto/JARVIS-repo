import { Router } from 'express';
import {
  redisCommandInputSchema,
  redisConnectionInputSchema,
  redisEditSchema,
  redisKeyQuerySchema,
  redisScanQuerySchema,
} from '@jarvis/shared';
import { z } from 'zod';
import { parseInput } from '../middleware/validate.js';
import { COMMAND_NAMES } from './commands.js';
import type { HomerService } from './homer.service.js';

const idSchema = z.uuid();
const testSchema = z.object({ id: z.uuid().optional(), connection: z.unknown() });

/** H.O.M.E.R. routes, under `/api/homer`. */
export function createHomerRouter(service: HomerService): Router {
  const router = Router();
  const id = (raw: unknown) => parseInput(idSchema, raw);

  router.get('/connections', (_req, res) => {
    res.json(service.list());
  });
  router.post('/connections', (req, res) => {
    res.status(201).json(service.create(parseInput(redisConnectionInputSchema, req.body)));
  });
  // Before '/:id' so "test" is never read as an id.
  router.post('/connections/test', async (req, res) => {
    const body = parseInput(testSchema, req.body);
    res.json(await service.test(parseInput(redisConnectionInputSchema, body.connection), body.id));
  });
  router.put('/connections/:id', async (req, res) => {
    res.json(
      await service.update(id(req.params.id), parseInput(redisConnectionInputSchema, req.body)),
    );
  });
  router.delete('/connections/:id', async (req, res) => {
    await service.remove(id(req.params.id));
    res.json({ deleted: true });
  });

  router.get('/connections/:id/databases', async (req, res) => {
    res.json(await service.databases(id(req.params.id)));
  });
  router.get('/connections/:id/keys', async (req, res) => {
    res.json(await service.scan(id(req.params.id), parseInput(redisScanQuerySchema, req.query)));
  });
  router.get('/connections/:id/key', async (req, res) => {
    res.json(await service.key(id(req.params.id), parseInput(redisKeyQuerySchema, req.query)));
  });
  router.post('/connections/:id/edit', async (req, res) => {
    res.json(await service.edit(id(req.params.id), parseInput(redisEditSchema, req.body)));
  });
  router.post('/connections/:id/command', async (req, res) => {
    res.json(
      await service.command(id(req.params.id), parseInput(redisCommandInputSchema, req.body)),
    );
  });
  router.get('/connections/:id/info', async (req, res) => {
    res.json(await service.info(id(req.params.id)));
  });
  router.get('/connections/:id/slowlog', async (req, res) => {
    res.json(await service.slowlog(id(req.params.id)));
  });
  router.get('/commands', (_req, res) => {
    res.json(COMMAND_NAMES);
  });

  return router;
}
