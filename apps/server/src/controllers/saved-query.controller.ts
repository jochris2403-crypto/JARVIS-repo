import type { RequestHandler } from 'express';
import {
  savedQueryCreateInputSchema,
  savedQueryFolderInputSchema,
  savedQueryUpdateInputSchema,
  type SavedQuery,
  type SavedQueryFolder,
  type SavedQueryLibrary,
} from '@jarvis/shared';
import { z } from 'zod';
import { parseInput } from '../middleware/validate.js';
import type { SavedQueryService } from '../services/saved-query.service.js';

const idSchema = z.uuid();

export interface SavedQueryController {
  library: RequestHandler;
  create: RequestHandler;
  update: RequestHandler;
  duplicate: RequestHandler;
  remove: RequestHandler;
  createFolder: RequestHandler;
  renameFolder: RequestHandler;
  removeFolder: RequestHandler;
}

/** Saved queries and their folders. */
export function createSavedQueryController(service: SavedQueryService): SavedQueryController {
  return {
    library: (_req, res) => {
      res.json(service.library() satisfies SavedQueryLibrary);
    },
    create: (req, res) => {
      const query = service.create(parseInput(savedQueryCreateInputSchema, req.body));
      res.status(201).json(query satisfies SavedQuery);
    },
    update: (req, res) => {
      const query = service.update(
        parseInput(idSchema, req.params.queryId),
        parseInput(savedQueryUpdateInputSchema, req.body),
      );
      res.json(query satisfies SavedQuery);
    },
    duplicate: (req, res) => {
      const query = service.duplicate(parseInput(idSchema, req.params.queryId));
      res.status(201).json(query satisfies SavedQuery);
    },
    remove: (req, res) => {
      service.delete(parseInput(idSchema, req.params.queryId));
      res.json({ deleted: true });
    },
    createFolder: (req, res) => {
      const { name } = parseInput(savedQueryFolderInputSchema, req.body);
      res.status(201).json(service.createFolder(name) satisfies SavedQueryFolder);
    },
    renameFolder: (req, res) => {
      const { name } = parseInput(savedQueryFolderInputSchema, req.body);
      const folder = service.renameFolder(parseInput(idSchema, req.params.folderId), name);
      res.json(folder satisfies SavedQueryFolder);
    },
    removeFolder: (req, res) => {
      const movedQueries = service.deleteFolder(parseInput(idSchema, req.params.folderId));
      res.json({ movedQueries });
    },
  };
}
