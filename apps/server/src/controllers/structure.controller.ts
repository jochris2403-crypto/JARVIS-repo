import type { RequestHandler } from 'express';
import {
  structureApplyRequestSchema,
  structurePreviewRequestSchema,
  type StructureApplyResult,
  type StructurePreview,
} from '@jarvis/shared';
import { z } from 'zod';
import { parseInput } from '../middleware/validate.js';
import type { StructureService } from '../services/structure.service.js';

const idSchema = z.uuid();
const databaseNameSchema = z.string().min(1).max(64);

export interface StructureController {
  preview: RequestHandler;
  apply: RequestHandler;
}

/** Table structure changes: described as data, turned into DDL by the server. */
export function createStructureController(service: StructureService): StructureController {
  return {
    preview: async (req, res) => {
      const { change } = parseInput(structurePreviewRequestSchema, req.body);
      const result = await service.preview(
        parseInput(idSchema, req.params.id),
        parseInput(databaseNameSchema, req.params.database),
        change,
      );
      res.json(result satisfies StructurePreview);
    },

    apply: async (req, res) => {
      const { change, confirm, expectedStatements } = parseInput(
        structureApplyRequestSchema,
        req.body,
      );
      const result = await service.apply({
        connectionId: parseInput(idSchema, req.params.id),
        database: parseInput(databaseNameSchema, req.params.database),
        change,
        confirm,
        expectedStatements,
      });
      res.json(result satisfies StructureApplyResult);
    },
  };
}
