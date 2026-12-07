import { z } from 'zod';
import {
  builderStateBlobSchema,
  queryEngineFieldSchema,
  queryModeSchema,
  STORED_SQL_MAX_LENGTH,
} from './history.js';

/*
 * Saved queries, organised into one level of folders. A visual query keeps its
 * builder state so it reopens in the builder; its SQL text is kept too, as a
 * fallback when that state no longer fits the builder.
 */

const nameSchema = z
  .string()
  .trim()
  .min(1, 'Enter a name')
  .max(120, 'Use at most 120 characters')
  .refine((v) => !v.includes('\0'), 'Invalid name');

export const savedQueryFolderSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type SavedQueryFolder = z.infer<typeof savedQueryFolderSchema>;

export const savedQueryFolderInputSchema = z.strictObject({ name: nameSchema });
export type SavedQueryFolderInput = z.input<typeof savedQueryFolderInputSchema>;

export const savedQuerySchema = z.object({
  id: z.uuid(),
  name: z.string(),
  description: z.string(),
  /** Null: not in a folder. */
  folderId: z.string().nullable(),
  /** The connection it was written for; it may since have been deleted. */
  connectionId: z.string(),
  /** Stamped by the server from the connection; absent on queries saved before engines were tracked. */
  engine: queryEngineFieldSchema,
  database: z.string(),
  mode: queryModeSchema,
  sql: z.string(),
  builder: z.object({ version: z.number(), state: z.unknown() }).nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type SavedQuery = z.infer<typeof savedQuerySchema>;

const queryContentShape = {
  connectionId: z.uuid(),
  database: z.string().min(1).max(64),
  mode: queryModeSchema,
  sql: z.string().max(STORED_SQL_MAX_LENGTH),
  builder: builderStateBlobSchema.nullable(),
};

export const savedQueryCreateInputSchema = z.strictObject({
  name: nameSchema,
  description: z.string().trim().max(2000).default(''),
  folderId: z.uuid().nullable().default(null),
  ...queryContentShape,
  builder: queryContentShape.builder.default(null),
});
export type SavedQueryCreateInput = z.input<typeof savedQueryCreateInputSchema>;
export type SavedQueryCreate = z.output<typeof savedQueryCreateInputSchema>;

/** Rename, describe, move, or replace the query itself ("save over"). Fields left out are kept. */
export const savedQueryUpdateInputSchema = z
  .strictObject({
    name: nameSchema,
    description: z.string().trim().max(2000),
    folderId: z.uuid().nullable(),
    ...queryContentShape,
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update');
export type SavedQueryUpdateInput = z.input<typeof savedQueryUpdateInputSchema>;
export type SavedQueryUpdate = z.output<typeof savedQueryUpdateInputSchema>;

export const savedQueryLibrarySchema = z.object({
  folders: z.array(savedQueryFolderSchema),
  queries: z.array(savedQuerySchema),
});
export type SavedQueryLibrary = z.infer<typeof savedQueryLibrarySchema>;

export const savedQueryFolderDeleteResponseSchema = z.object({
  /** Queries that were in the folder and are now unfiled. */
  movedQueries: z.number(),
});
