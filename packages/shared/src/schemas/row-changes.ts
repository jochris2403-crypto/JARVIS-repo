import { z } from 'zod';
import type { TableInfo } from './database-schema.js';

/*
 * Record editing (PROMPT.md §10): pending changes to one table's rows, previewed and then
 * applied together in one transaction. Values always travel as bound parameters; the
 * server builds the SQL from names it has checked against the introspected schema.
 */

/** Most changes one preview/apply carries. */
export const ROW_CHANGES_MAX = 500;
/** Most rows one update/delete change addresses (bulk edits are split on the client). */
export const ROW_CHANGE_MAX_KEYS = 1_000;

/**
 * A value to write into a column.
 * - `null` writes NULL; `{ default: true }` writes the column's DEFAULT.
 * - Strings carry text, DECIMAL and BIGINT digits, dates, times and JSON text exactly as
 *   typed, so nothing is rounded on the way.
 * - `{ hex }` carries binary data in full.
 */
export const writeValueSchema = z.union([
  z.null(),
  z.string().max(1_000_000),
  z.number().finite(),
  z.boolean(),
  z.object({
    hex: z
      .string()
      .max(2_000_000)
      .regex(/^(?:[0-9a-fA-F]{2})*$/, 'Invalid hex'),
  }),
  z.object({ default: z.literal(true) }),
]);
export type WriteValue = z.infer<typeof writeValueSchema>;

/** One value of a row's identifying key (never NULL: keys are NOT NULL by definition). */
export const keyValueSchema = z.union([z.string().max(65_535), z.number().finite(), z.boolean()]);
export type KeyValue = z.infer<typeof keyValueSchema>;

/** Identifying-key values of one row, by column. */
export const rowKeySchema = z.record(z.string().min(1).max(64), keyValueSchema);
export type RowKey = z.infer<typeof rowKeySchema>;

const valuesSchema = z.record(z.string().min(1).max(64), writeValueSchema);

export const rowChangeSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('insert'),
    /** Client id of the change, echoed in previews, results and errors. */
    id: z.string().min(1).max(64),
    /** Columns left out get their default (or NULL / auto-increment). */
    values: valuesSchema,
  }),
  z.object({
    kind: z.literal('update'),
    id: z.string().min(1).max(64),
    /** The rows to change, by identifying key (one for a single-row edit). */
    keys: z.array(rowKeySchema).min(1).max(ROW_CHANGE_MAX_KEYS),
    values: valuesSchema.refine((v) => Object.keys(v).length > 0, 'Nothing to change'),
  }),
  z.object({
    kind: z.literal('delete'),
    id: z.string().min(1).max(64),
    keys: z.array(rowKeySchema).min(1).max(ROW_CHANGE_MAX_KEYS),
  }),
]);
export type RowChange = z.infer<typeof rowChangeSchema>;

export const rowChangesPreviewRequestSchema = z.object({
  changes: z.array(rowChangeSchema).min(1).max(ROW_CHANGES_MAX),
});
export type RowChangesPreviewRequest = z.infer<typeof rowChangesPreviewRequestSchema>;

export const rowChangesApplyRequestSchema = z
  .object({
    changes: z.array(rowChangeSchema).min(1).max(ROW_CHANGES_MAX),
    /**
     * Rows each change matched in the preview the user confirmed, aligned with `changes`.
     * Apply re-counts inside the transaction and rolls back when any differs (stale data).
     */
    expected: z.array(z.number().int().min(0)),
    /** Must be true: the user has seen the preview and confirmed it. */
    confirm: z.boolean().default(false),
    /** Client-generated id; aborting the request stops the transaction. */
    executionId: z.uuid(),
  })
  .refine((r) => r.expected.length === r.changes.length, {
    message: 'One expected count per change',
    path: ['expected'],
  });
export type RowChangesApplyRequest = z.input<typeof rowChangesApplyRequestSchema>;

export const previewStatementSchema = z.object({
  changeId: z.string(),
  kind: z.enum(['insert', 'update', 'delete']),
  /** The statement as executed: values are placeholders (`?` for MySQL, `$1…` for PostgreSQL) bound separately. */
  sql: z.string(),
  /** The same statement with values inlined, for people to read. Never executed. */
  displaySql: z.string(),
  /** Rows the statement addresses (keys sent, or 1 for an insert). */
  requestedRows: z.number(),
  /** Rows it will affect right now: matched by the keys, or 1 for an insert. */
  matchedRows: z.number(),
  /** Rows in other tables a delete reaches through ON DELETE CASCADE / SET NULL. */
  cascades: z.array(
    z.object({
      table: z.string(),
      constraint: z.string(),
      action: z.string(),
      rows: z.number(),
    }),
  ),
  warnings: z.array(z.string()),
});
export type PreviewStatement = z.infer<typeof previewStatementSchema>;

export const rowChangesPreviewSchema = z.object({
  table: z.string(),
  statements: z.array(previewStatementSchema),
  /** Warnings about the whole batch (e.g. an engine without transactions). */
  warnings: z.array(z.string()),
  durationMs: z.number(),
});
export type RowChangesPreview = z.infer<typeof rowChangesPreviewSchema>;

export const rowChangesApplyResultSchema = z.object({
  table: z.string(),
  results: z.array(
    z.object({
      changeId: z.string(),
      kind: z.enum(['insert', 'update', 'delete']),
      /** Rows the statement matched (MySQL's affected rows, counting found rows). */
      affectedRows: z.number(),
      /** For updates: rows whose values actually changed. Null when MySQL did not say. */
      changedRows: z.number().nullable(),
      /** AUTO_INCREMENT value generated by an insert, as text when beyond 2^53. */
      insertId: z.union([z.number(), z.string()]).nullable(),
    }),
  ),
  durationMs: z.number(),
});
export type RowChangesApplyResult = z.infer<typeof rowChangesApplyResultSchema>;

/** Detail of a CONFLICT (stale counts) or DB_QUERY_FAILED error from apply. */
export const rowChangeFailureSchema = z.object({
  changeId: z.string(),
  /** Position of the failed change in the request. */
  changeIndex: z.number(),
  expected: z.number().optional(),
  actual: z.number().optional(),
  mysqlCode: z.string().nullable().optional(),
  /** PostgreSQL's SQLSTATE for the error, e.g. `23505`. */
  sqlState: z.string().optional(),
});
export type RowChangeFailure = z.infer<typeof rowChangeFailureSchema>;

/**
 * The columns that identify one row of a table, or null when rows cannot be addressed
 * (views, and tables with neither a primary key nor a NOT NULL unique key). The primary
 * key wins; otherwise the first unique index whose parts are whole NOT NULL columns.
 * Shared so the browser fetches exactly the columns the server will match on.
 */
export function rowIdentity(
  table: Pick<TableInfo, 'type' | 'primaryKey' | 'indexes' | 'columns'>,
): string[] | null {
  if (table.type !== 'table') return null;
  if (table.primaryKey.length > 0) return table.primaryKey;
  const notNull = new Set(table.columns.filter((c) => !c.nullable).map((c) => c.name));
  for (const index of table.indexes) {
    if (!index.unique || index.columns.length === 0) continue;
    const names = index.columns.map((part) =>
      part.name !== null && part.subPart === null && notNull.has(part.name) ? part.name : null,
    );
    if (names.every((n): n is string => n !== null)) return names;
  }
  return null;
}
