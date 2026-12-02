import type { RequestHandler } from 'express';
import type { DatabaseOverview } from '@jarvis/shared';
import { z } from 'zod';
import { parseInput } from '../middleware/validate.js';
import type { OverviewService } from '../services/overview.service.js';

const idSchema = z.uuid();
const databaseNameSchema = z.string().min(1).max(64);

/** The Overview dashboard's server and database metadata. */
export function createOverviewController(service: OverviewService): { get: RequestHandler } {
  return {
    get: async (req, res) => {
      const overview = await service.overview(
        parseInput(idSchema, req.params.id),
        parseInput(databaseNameSchema, req.params.database),
      );
      res.json(overview satisfies DatabaseOverview);
    },
  };
}
