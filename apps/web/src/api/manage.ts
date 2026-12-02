import {
  charsetListSchema,
  manageApplyResultSchema,
  managedDatabaseListSchema,
  managePreviewSchema,
  type CharsetList,
  type ManageApplyRequest,
  type ManageApplyResult,
  type ManagedDatabase,
  type ManageOperation,
  type ManagePreview,
} from '@jarvis/shared';
import { apiRequest } from './client';

const base = (connectionId: string) => `/connections/${connectionId}/manage`;

/** Databases with table/view/routine/trigger counts and sizes. */
export async function listManagedDatabases(
  connectionId: string,
  signal?: AbortSignal,
): Promise<ManagedDatabase[]> {
  const { databases } = await apiRequest(`${base(connectionId)}/databases`, {
    schema: managedDatabaseListSchema,
    signal,
  });
  return databases;
}

export function listCharsets(connectionId: string, signal?: AbortSignal): Promise<CharsetList> {
  return apiRequest(`${base(connectionId)}/charsets`, { schema: charsetListSchema, signal });
}

/** The statements a change would run, its risk and consequences. Changes nothing. */
export function previewChange(
  connectionId: string,
  operation: ManageOperation,
  signal?: AbortSignal,
): Promise<ManagePreview> {
  return apiRequest(`${base(connectionId)}/preview`, {
    method: 'POST',
    body: { operation },
    schema: managePreviewSchema,
    signal,
  });
}

/** Runs a confirmed change. The server regenerates the SQL from the operation. */
export function applyChange(
  connectionId: string,
  request: ManageApplyRequest,
): Promise<ManageApplyResult> {
  return apiRequest(`${base(connectionId)}/apply`, {
    method: 'POST',
    body: request,
    schema: manageApplyResultSchema,
    // DDL can wait on metadata locks; the server stops it at its query time limit.
    timeoutMs: 120_000,
  });
}
