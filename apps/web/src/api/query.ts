import {
  cassandraBrowseResponseSchema,
  elasticBrowseResponseSchema,
  compiledQuerySchema,
  exportTicketSchema,
  queryCancelResponseSchema,
  queryResultSchema,
  type CassandraBrowseRequest,
  type CassandraBrowseResponse,
  type CompiledQuery,
  type ElasticBrowseRequest,
  type ElasticBrowseResponse,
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
  /** Cassandra: continue from the previous page. */
  pageState?: string,
): Promise<QueryResult> {
  return apiRequest(`${base(connectionId, database)}/execute`, {
    method: 'POST',
    body: { query: spec, executionId, ...(pageState ? { pageState } : {}) },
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

/** One page of a Cassandra table (forward only); pass the previous page's pageState for the next. */
export function browseCassandra(
  connectionId: string,
  keyspace: string,
  request: CassandraBrowseRequest,
  signal?: AbortSignal,
): Promise<CassandraBrowseResponse> {
  return apiRequest(
    `/connections/${connectionId}/databases/${encodeURIComponent(keyspace)}/cassandra/browse`,
    { method: 'POST', body: request, schema: cassandraBrowseResponseSchema, signal },
  );
}

/** One Discover page of an Elasticsearch index, data stream or alias. */
export function browseElastic(
  connectionId: string,
  cluster: string,
  request: ElasticBrowseRequest,
  signal?: AbortSignal,
): Promise<ElasticBrowseResponse> {
  return apiRequest(
    `/connections/${connectionId}/databases/${encodeURIComponent(cluster)}/elastic/browse`,
    { method: 'POST', body: request, schema: elasticBrowseResponseSchema, signal },
  );
}
