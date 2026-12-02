import type { RequestHandler } from 'express';
import {
  schemaObjectKindSchema,
  type ObjectDdlResponse,
  type RowCountResponse,
} from '@jarvis/shared';
import { z } from 'zod';
import { parseInput } from '../middleware/validate.js';
import type { SchemaObjectService } from '../services/schema-object.service.js';

const idSchema = z.uuid();
/** MySQL identifiers are at most 64 characters; names are checked against the schema anyway. */
const identifierSchema = z.string().min(1).max(64);

export interface SchemaObjectController {
  ddl: RequestHandler;
  count: RequestHandler;
}

export function createSchemaObjectController(service: SchemaObjectService): SchemaObjectController {
  return {
    ddl: async (req, res) => {
      const result = await service.ddl(
        parseInput(idSchema, req.params.id),
        parseInput(identifierSchema, req.params.database),
        parseInput(schemaObjectKindSchema, req.params.kind),
        parseInput(identifierSchema, req.params.name),
      );
      res.setHeader('Cache-Control', 'no-store');
      res.json(result satisfies ObjectDdlResponse);
    },

    count: async (req, res) => {
      const result = await service.countRows(
        parseInput(idSchema, req.params.id),
        parseInput(identifierSchema, req.params.database),
        parseInput(identifierSchema, req.params.table),
        {
          // Stop the COUNT(*) if the browser gives up (navigation, abort).
          onAbort: (cancel) =>
            res.on('close', () => {
              if (!res.writableFinished) cancel();
            }),
        },
      );
      res.json(result satisfies RowCountResponse);
    },
  };
}
