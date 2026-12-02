import {
  rowChangesApplyResultSchema,
  rowChangesPreviewSchema,
  type RowChange,
  type RowChangesApplyResult,
  type RowChangesPreview,
} from '@jarvis/shared';
import { apiRequest } from './client';

const base = (connectionId: string, database: string, table: string) =>
  `/connections/${connectionId}/databases/${encodeURIComponent(database)}/tables/${encodeURIComponent(table)}/changes`;

/** What each change would run and how many rows it would affect. Changes nothing. */
export function previewRowChanges(
  connectionId: string,
  database: string,
  table: string,
  changes: RowChange[],
  signal?: AbortSignal,
): Promise<RowChangesPreview> {
  return apiRequest(`${base(connectionId, database, table)}/preview`, {
    method: 'POST',
    body: { changes },
    schema: rowChangesPreviewSchema,
    signal,
    timeoutMs: 5 * 60_000,
  });
}

/**
 * Applies the confirmed changes in one transaction. `expected` are the preview's row
 * counts; the server rolls everything back if they no longer hold.
 */
export function applyRowChanges(
  connectionId: string,
  database: string,
  table: string,
  request: { changes: RowChange[]; expected: number[]; executionId: string },
  signal?: AbortSignal,
): Promise<RowChangesApplyResult> {
  return apiRequest(`${base(connectionId, database, table)}/apply`, {
    method: 'POST',
    body: { ...request, confirm: true },
    schema: rowChangesApplyResultSchema,
    signal,
    timeoutMs: 5 * 60_000,
  });
}
