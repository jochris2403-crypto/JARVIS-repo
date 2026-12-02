import type { RequestHandler } from 'express';
import { sqlExecuteRequestSchema, type SqlResult } from '@jarvis/shared';
import { z } from 'zod';
import { parseInput } from '../middleware/validate.js';
import type { SqlService } from '../services/sql.service.js';

const idSchema = z.uuid();
const databaseNameSchema = z.string().min(1).max(64);

/** The endpoint for SQL typed by the user (one statement per request). */
export function createSqlController(service: SqlService): { execute: RequestHandler } {
  return {
    execute: async (req, res) => {
      const connectionId = parseInput(idSchema, req.params.id);
      const database = parseInput(databaseNameSchema, req.params.database);
      const { sql, executionId, confirmWrite } = parseInput(sqlExecuteRequestSchema, req.body);

      // If the browser goes away mid-statement, stop it too (the cancel endpoint is shared).
      res.on('close', () => {
        if (!res.writableFinished) void service.cancel(executionId);
      });

      const result = await service.execute({
        connectionId,
        database,
        sql,
        executionId,
        confirmWrite,
      });
      res.json(result satisfies SqlResult);
    },
  };
}
