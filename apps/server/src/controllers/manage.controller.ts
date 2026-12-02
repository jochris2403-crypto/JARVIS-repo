import type { RequestHandler } from 'express';
import {
  manageApplyRequestSchema,
  managePreviewRequestSchema,
  type CharsetList,
  type ManageApplyResult,
  type ManagePreview,
  type ManagedDatabase,
} from '@jarvis/shared';
import { z } from 'zod';
import { parseInput } from '../middleware/validate.js';
import type { ManageService } from '../services/manage.service.js';

const idSchema = z.uuid();

export interface ManageController {
  databases: RequestHandler;
  charsets: RequestHandler;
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

    preview: async (req, res) => {
      const connectionId = parseInput(idSchema, req.params.id);
      const { operation } = parseInput(managePreviewRequestSchema, req.body);
      const result = await service.preview(connectionId, operation);
      res.json(result satisfies ManagePreview);
    },

    apply: async (req, res) => {
      const connectionId = parseInput(idSchema, req.params.id);
      const { operation, confirm, confirmText } = parseInput(manageApplyRequestSchema, req.body);
      const result = await service.apply(connectionId, operation, { confirm, confirmText });
      res.json(result satisfies ManageApplyResult);
    },
  };
}
