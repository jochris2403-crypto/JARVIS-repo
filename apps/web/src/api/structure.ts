import {
  structureApplyResultSchema,
  structurePreviewSchema,
  type StructureApplyRequest,
  type StructureApplyResult,
  type StructureChangeInput,
  type StructurePreview,
} from '@jarvis/shared';
import { apiRequest } from './client';

const base = (connectionId: string, database: string) =>
  `/connections/${connectionId}/databases/${encodeURIComponent(database)}/structure`;

/** The DDL the server would run for a change, with its risk and consequences. Changes nothing. */
export function previewStructureChange(
  connectionId: string,
  database: string,
  change: StructureChangeInput,
  signal?: AbortSignal,
): Promise<StructurePreview> {
  return apiRequest(`${base(connectionId, database)}/preview`, {
    method: 'POST',
    body: { change },
    schema: structurePreviewSchema,
    signal,
  });
}

/** Runs a reviewed change. The server regenerates the SQL and refuses if it differs from `expectedStatements`. */
export function applyStructureChange(
  connectionId: string,
  database: string,
  request: StructureApplyRequest,
): Promise<StructureApplyResult> {
  return apiRequest(`${base(connectionId, database)}/apply`, {
    method: 'POST',
    body: request,
    schema: structureApplyResultSchema,
    // ALTER TABLE on a large table can take minutes; the server bounds lock waits.
    timeoutMs: 30 * 60_000,
  });
}
