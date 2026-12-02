import {
  objectDdlResponseSchema,
  rowCountResponseSchema,
  type ObjectDdlResponse,
  type RowCountResponse,
  type SchemaObjectKind,
} from '@jarvis/shared';
import { apiRequest } from './client';

const base = (connectionId: string, database: string) =>
  `/connections/${connectionId}/databases/${encodeURIComponent(database)}`;

export function fetchObjectDdl(
  connectionId: string,
  database: string,
  kind: SchemaObjectKind,
  name: string,
  signal?: AbortSignal,
): Promise<ObjectDdlResponse> {
  return apiRequest(
    `${base(connectionId, database)}/objects/${kind}/${encodeURIComponent(name)}/ddl`,
    {
      schema: objectDdlResponseSchema,
      signal,
    },
  );
}

/** Exact COUNT(*). The server stops it at the query time limit; the request waits a little longer. */
export function countTableRows(
  connectionId: string,
  database: string,
  table: string,
): Promise<RowCountResponse> {
  return apiRequest(`${base(connectionId, database)}/tables/${encodeURIComponent(table)}/count`, {
    method: 'POST',
    schema: rowCountResponseSchema,
    timeoutMs: 120_000,
  });
}
