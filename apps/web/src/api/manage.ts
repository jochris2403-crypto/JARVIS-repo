import {
  cqlKeyspaceObjectsSchema,
  managedKeyspaceListSchema,
  type AnyManageOperation,
  type CqlKeyspaceObjects,
  type ManagedKeyspaceList,
  charsetListSchema,
  manageApplyResultSchema,
  managedDatabaseListSchema,
  managePreviewSchema,
  type CharsetList,
  type ManageApplyRequest,
  type ManageApplyResult,
  type ManagedDatabase,
  type ManagePreview,
  pgSchemaListSchema,
  pgSchemaObjectsSchema,
  type PgSchemaList,
  type PgSchemaObjects,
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

/** Cassandra: keyspaces with replication and object counts, and the cluster's data centres. */
export function listKeyspaces(
  connectionId: string,
  signal?: AbortSignal,
): Promise<ManagedKeyspaceList> {
  return apiRequest(`${base(connectionId)}/keyspaces`, {
    schema: managedKeyspaceListSchema,
    signal,
  });
}

/** Cassandra: tables, views, indexes, types, functions and aggregates of one keyspace. */
export function listKeyspaceObjects(
  connectionId: string,
  keyspace: string,
  signal?: AbortSignal,
): Promise<CqlKeyspaceObjects> {
  return apiRequest(`${base(connectionId)}/keyspaces/${encodeURIComponent(keyspace)}/objects`, {
    schema: cqlKeyspaceObjectsSchema,
    signal,
  });
}

/** PostgreSQL: the database's schemas with object counts, sizes and owners, plus roles. */
export function listPgSchemas(connectionId: string, signal?: AbortSignal): Promise<PgSchemaList> {
  return apiRequest(`${base(connectionId)}/schemas`, { schema: pgSchemaListSchema, signal });
}

/** PostgreSQL: tables (columns, constraints, indexes, triggers), views, functions, sequences and types. */
export function listPgSchemaObjects(
  connectionId: string,
  schema: string,
  signal?: AbortSignal,
): Promise<PgSchemaObjects> {
  return apiRequest(`${base(connectionId)}/schemas/${encodeURIComponent(schema)}/objects`, {
    schema: pgSchemaObjectsSchema,
    signal,
  });
}

export function listCharsets(connectionId: string, signal?: AbortSignal): Promise<CharsetList> {
  return apiRequest(`${base(connectionId)}/charsets`, { schema: charsetListSchema, signal });
}

/** The statements a change would run, its risk and consequences. Changes nothing. */
export function previewChange(
  connectionId: string,
  operation: AnyManageOperation,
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
