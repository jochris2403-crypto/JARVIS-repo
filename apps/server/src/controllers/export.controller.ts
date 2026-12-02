import type { RequestHandler } from 'express';
import { exportRequestSchema, type ExportTicket } from '@jarvis/shared';
import { z } from 'zod';
import { parseInput } from '../middleware/validate.js';
import type { ExportService } from '../services/export.service.js';

const idSchema = z.uuid();
const databaseNameSchema = z.string().min(1).max(64);
const tokenSchema = z.string().regex(/^[A-Za-z0-9_-]{32}$/);

export function createExportController(service: ExportService) {
  const prepare: RequestHandler = async (req, res) => {
    const ticket = await service.prepare(
      parseInput(idSchema, req.params.id),
      parseInput(databaseNameSchema, req.params.database),
      parseInput(exportRequestSchema, req.body),
    );
    res.setHeader('Cache-Control', 'no-store');
    res.json(ticket satisfies ExportTicket);
  };
  const download: RequestHandler = async (req, res) => {
    await service.stream(parseInput(tokenSchema, req.params.token), res);
  };
  return { prepare, download };
}
