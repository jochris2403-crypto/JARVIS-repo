import { randomUUID } from 'node:crypto';
import type { RequestHandler } from 'express';
import {
  rowChangesApplyRequestSchema,
  rowChangesPreviewRequestSchema,
  type RowChangesApplyResult,
  type RowChangesPreview,
} from '@jarvis/shared';
import { z } from 'zod';
import { parseInput } from '../middleware/validate.js';
import type { RowChangesService } from '../services/row-changes.service.js';

const idSchema = z.uuid();
/** MySQL identifiers are at most 64 characters; names are checked against the schema anyway. */
const identifierSchema = z.string().min(1).max(64);

export interface RowChangesController {
  preview: RequestHandler;
  apply: RequestHandler;
}

/** Record editing: preview a batch of row changes, then apply it in one transaction. */
export function createRowChangesController(service: RowChangesService): RowChangesController {
  const target = (params: Record<string, unknown>) => ({
    connectionId: parseInput(idSchema, params.id),
    database: parseInput(identifierSchema, params.database),
    table: parseInput(identifierSchema, params.table),
  });

  return {
    preview: async (req, res) => {
      const where = target(req.params);
      const { changes } = parseInput(rowChangesPreviewRequestSchema, req.body);
      const executionId = randomUUID();
      // If the browser gives up, stop counting too.
      res.on('close', () => {
        if (!res.writableFinished) void service.cancel(executionId);
      });
      const result = await service.preview({ ...where, changes, executionId });
      res.setHeader('Cache-Control', 'no-store');
      res.json(result satisfies RowChangesPreview);
    },

    apply: async (req, res) => {
      const where = target(req.params);
      const { changes, expected, confirm, executionId } = parseInput(
        rowChangesApplyRequestSchema,
        req.body,
      );
      // Aborting the request rolls the transaction back.
      res.on('close', () => {
        if (!res.writableFinished) void service.cancel(executionId);
      });
      const result = await service.apply({ ...where, changes, expected, confirm, executionId });
      res.json(result satisfies RowChangesApplyResult);
    },
  };
}
