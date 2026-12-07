import type { RequestHandler } from 'express';
import {
  manageApplyRequestSchema,
  managePreviewRequestSchema,
  type CharsetList,
  type CqlKeyspaceObjects,
  type ManagedKeyspaceList,
  type ManageApplyResult,
  type ManagePreview,
  type ManagedDatabase,
  type PgSchemaList,
  type PgSchemaObjects,
} from '@jarvis/shared';
import { z } from 'zod';
import { parseInput } from '../middleware/validate.js';
import type { ManageService } from '../services/manage.service.js';

const idSchema = z.uuid();
const keyspaceNameSchema = z.string().min(1).max(256);
const pgSchemaNameSchema = z.string().min(1).max(128);

export interface ManageController {
  databases: RequestHandler;
  charsets: RequestHandler;
  keyspaces: RequestHandler;
  keyspaceObjects: RequestHandler;
  pgSchemas: RequestHandler;
  pgSchemaObjects: RequestHandler;
  preview: RequestHandler;
  apply: RequestHandler;
}

/** Database Management: structured DDL requests, previewed and then applied. */
export function createManageController(service: ManageService): ManageController {
  return {
    databases: async (req, res) => {
      const databases = await service.databases(parseInput(idSchema, req.params.id));
      res.setHeader('Cache-Control', 'no-store');
      res.json({ databases: databases satisfies ManagedDatabase[] });
    },

    charsets: async (req, res) => {
      const result = await service.charsets(parseInput(idSchema, req.params.id));
      res.json(result satisfies CharsetList);
    },

    /** Cassandra: keyspaces with replication and object counts, plus the cluster's data centres. */
    keyspaces: async (req, res) => {
      const result = await service.cassandra.keyspaces(parseInput(idSchema, req.params.id));
      res.setHeader('Cache-Control', 'no-store');
      res.json(result satisfies ManagedKeyspaceList);
    },

    /** Cassandra: tables (with options), views, indexes, types, functions and aggregates of a keyspace. */
    keyspaceObjects: async (req, res) => {
      const result = await service.cassandra.objects(
        parseInput(idSchema, req.params.id),
        parseInput(keyspaceNameSchema, req.params.keyspace),
      );
      res.setHeader('Cache-Control', 'no-store');
      res.json(result satisfies CqlKeyspaceObjects);
    },

    /** PostgreSQL: the database's schemas with object counts and sizes, plus roles. */
    pgSchemas: async (req, res) => {
      const result = await service.postgres.schemas(parseInput(idSchema, req.params.id));
      res.setHeader('Cache-Control', 'no-store');
      res.json(result satisfies PgSchemaList);
    },

    /** PostgreSQL: tables (columns, constraints, indexes, triggers), views, functions, sequences and types of a schema. */
    pgSchemaObjects: async (req, res) => {
      const result = await service.postgres.objects(
        parseInput(idSchema, req.params.id),
        parseInput(pgSchemaNameSchema, req.params.schema),
      );
      res.setHeader('Cache-Control', 'no-store');
      res.json(result satisfies PgSchemaObjects);
    },

    preview: async (req, res) => {
      const connectionId = parseInput(idSchema, req.params.id);
      const { operation } = parseInput(managePreviewRequestSchema, req.body);
      const result = await service.preview(connectionId, operation);
      res.json(result satisfies ManagePreview);
    },

    apply: async (req, res) => {
      const connectionId = parseInput(idSchema, req.params.id);
      const { operation, confirm, confirmText, expectedStatements } = parseInput(
        manageApplyRequestSchema,
        req.body,
      );
      const result = await service.apply(connectionId, operation, {
        confirm,
        confirmText,
        expectedStatements,
      });
      res.json(result satisfies ManageApplyResult);
    },
  };
}
