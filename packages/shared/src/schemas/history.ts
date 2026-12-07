import { z } from 'zod';
import { DATABASE_ENGINES } from '../constants/engines.js';

/*
 * Query history: one entry per query run from the Query Builder (visual or SQL mode).
 * Entries hold what ran and how it went — never result rows or credentials.
 */

/** Entries kept per connection; the oldest are dropped first. */
export const HISTORY_MAX_ENTRIES_PER_CONNECTION = 500;
/** Longest SQL text kept in history or a saved query, in characters. */
export const STORED_SQL_MAX_LENGTH = 200_000;
/** Largest serialised builder state accepted, in characters. */
export const BUILDER_STATE_MAX_LENGTH = 500_000;
export const HISTORY_DEFAULT_LIMIT = 200;
export const HISTORY_MAX_LIMIT = 1000;

export const QUERY_MODES = ['visual', 'sql'] as const;
export const queryModeSchema = z.enum(QUERY_MODES);
export type QueryModeName = z.infer<typeof queryModeSchema>;

export const HISTORY_STATUSES = ['success', 'error', 'cancelled'] as const;
export const historyStatusSchema = z.enum(HISTORY_STATUSES);
export type HistoryStatus = z.infer<typeof historyStatusSchema>;

/**
 * The visual builder's editing state, versioned. The server stores it as an opaque
 * blob (only its size is checked): the builder's shape evolves, and the web app
 * validates it leniently when a query is reopened.
 */
export const builderStateBlobSchema = z
  .object({
    version: z.number().int().min(1),
    state: z.unknown(),
  })
  .refine((blob) => (JSON.stringify(blob.state) ?? '').length <= BUILDER_STATE_MAX_LENGTH, {
    message: 'The query is too large to store',
    path: ['state'],
  });
export type BuilderStateBlob = z.infer<typeof builderStateBlobSchema>;

const databaseNameSchema = z.string().min(1).max(64);

export const historyRecordInputSchema = z.strictObject({
  connectionId: z.uuid(),
  database: databaseNameSchema,
  mode: queryModeSchema,
  /** The SQL as shown to the user (values inline for visual queries). */
  sql: z.string().max(STORED_SQL_MAX_LENGTH),
  /** Visual mode only: the builder state, so the query can be reopened visually. */
  builder: builderStateBlobSchema.nullable().default(null),
  startedAt: z.iso.datetime(),
  durationMs: z.number().min(0).max(86_400_000),
  status: historyStatusSchema,
  /** First keyword, e.g. `SELECT`. */
  statement: z.string().max(32).nullable().default(null),
  /** Rows returned (row-returning statements). */
  rowCount: z.number().int().min(0).nullable().default(null),
  /** Rows changed (writes). */
  affectedRows: z.number().int().min(0).nullable().default(null),
  errorMessage: z.string().max(4000).nullable().default(null),
  errorCode: z.string().max(64).nullable().default(null),
});
export type HistoryRecordInput = z.input<typeof historyRecordInputSchema>;
export type HistoryRecord = z.output<typeof historyRecordInputSchema>;

/**
 * The engine the query was written for, stamped by the server from its connection.
 * Absent on entries recorded before engines were tracked.
 */
export const queryEngineFieldSchema = z.enum(DATABASE_ENGINES).optional();

export const historyEntrySchema = z.object({
  id: z.uuid(),
  connectionId: z.string(),
  engine: queryEngineFieldSchema,
  database: z.string(),
  mode: queryModeSchema,
  sql: z.string(),
  builder: z.object({ version: z.number(), state: z.unknown() }).nullable(),
  startedAt: z.string(),
  durationMs: z.number(),
  status: historyStatusSchema,
  statement: z.string().nullable(),
  rowCount: z.number().nullable(),
  affectedRows: z.number().nullable(),
  errorMessage: z.string().nullable(),
  errorCode: z.string().nullable(),
  recordedAt: z.string(),
});
export type HistoryEntry = z.infer<typeof historyEntrySchema>;

/** Filters for `GET /api/history` (query string). All optional; results are newest first. */
export const historyListQuerySchema = z.object({
  connectionId: z.uuid().optional(),
  database: databaseNameSchema.optional(),
  status: historyStatusSchema.optional(),
  mode: queryModeSchema.optional(),
  /** Case-insensitive match on the SQL text, database or error message. */
  search: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(HISTORY_MAX_LIMIT).default(HISTORY_DEFAULT_LIMIT),
});
export type HistoryListQuery = z.input<typeof historyListQuerySchema>;
export type HistoryFilters = z.output<typeof historyListQuerySchema>;

export const historyListResponseSchema = z.object({
  entries: z.array(historyEntrySchema),
  /** Entries matching the filters, before `limit`. */
  total: z.number(),
});
export type HistoryListResponse = z.infer<typeof historyListResponseSchema>;

/** `DELETE /api/history`: clears everything, or one connection's entries. */
export const historyClearQuerySchema = z.object({ connectionId: z.uuid().optional() });

export const historyClearResponseSchema = z.object({ deleted: z.number() });
