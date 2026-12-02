import {
  compiledQuerySchema,
  exportTicketSchema,
  queryCancelResponseSchema,
  queryResultSchema,
  type CompiledQuery,
  type ExportRequest,
  type ExportTicket,
  type QueryResult,
  type QuerySpec,
} from '@jarvis/shared';
import { apiRequest } from './client';

const base = (connectionId: string, database: string) =>
  `/connections/${connectionId}/databases/${encodeURIComponent(database)}/query`;

/** Asks the server to turn a QuerySpec into SQL, without running it. */
export function compileQuery(
  connectionId: string,
  database: string,
  spec: QuerySpec,
  signal?: AbortSignal,
): Promise<CompiledQuery> {
  return apiRequest(`${base(connectionId, database)}/compile`, {
    method: 'POST',
    body: spec,
    schema: compiledQuerySchema,
    signal,
  });
}

export function executeQuery(
  connectionId: string,
  database: string,
  spec: QuerySpec,
  executionId: string,
  /** Aborting the request also stops the query on the server. */
  signal?: AbortSignal,
): Promise<QueryResult> {
  return apiRequest(`${base(connectionId, database)}/execute`, {
    method: 'POST',
    body: { query: spec, executionId },
    schema: queryResultSchema,
    signal,
    // The server enforces the real limit and answers with QUERY_TIMEOUT; this only guards a dead server.
    timeoutMs: 10 * 60_000,
  });
}

export async function cancelQuery(executionId: string): Promise<boolean> {
  const { cancelled } = await apiRequest(`/query-executions/${executionId}/cancel`, {
    method: 'POST',
    schema: queryCancelResponseSchema,
  });
  return cancelled;
}

/** Validates an export and returns a one-time URL that streams the file. */
export function prepareExport(
  connectionId: string,
  database: string,
  request: ExportRequest,
): Promise<ExportTicket> {
  return apiRequest(
    `/connections/${connectionId}/databases/${encodeURIComponent(database)}/exports`,
    {
      method: 'POST',
      body: request,
      schema: exportTicketSchema,
    },
  );
}
