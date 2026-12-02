import type { RequestHandler } from 'express';
import {
  historyClearQuerySchema,
  historyListQuerySchema,
  historyRecordInputSchema,
  type HistoryEntry,
  type HistoryListResponse,
} from '@jarvis/shared';
import { z } from 'zod';
import { parseInput } from '../middleware/validate.js';
import type { HistoryService } from '../services/history.service.js';

const idSchema = z.uuid();

export interface HistoryController {
  list: RequestHandler;
  record: RequestHandler;
  remove: RequestHandler;
  clear: RequestHandler;
}

/** Query history: list with filters, record a run, delete one entry, clear. */
export function createHistoryController(service: HistoryService): HistoryController {
  return {
    list: (req, res) => {
      res.json(
        service.list(parseInput(historyListQuerySchema, req.query)) satisfies HistoryListResponse,
      );
    },
    record: (req, res) => {
      const entry = service.record(parseInput(historyRecordInputSchema, req.body));
      res.status(201).json(entry satisfies HistoryEntry);
    },
    remove: (req, res) => {
      service.delete(parseInput(idSchema, req.params.entryId));
      res.json({ deleted: true });
    },
    clear: (req, res) => {
      const { connectionId } = parseInput(historyClearQuerySchema, req.query);
      res.json({ deleted: service.clear(connectionId) });
    },
  };
}
