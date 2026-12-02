import { sqlResultSchema, type SqlExecuteRequest, type SqlResult } from '@jarvis/shared';
import { apiRequest } from './client';

/** Runs one typed SQL statement. Cancel it with `cancelQuery` (shared with the builder). */
export function executeSql(
  connectionId: string,
  database: string,
  request: SqlExecuteRequest,
  /** Aborting the request also stops the statement on the server. */
  signal?: AbortSignal,
): Promise<SqlResult> {
  return apiRequest(
    `/connections/${connectionId}/databases/${encodeURIComponent(database)}/sql/execute`,
    {
      method: 'POST',
      body: request,
      schema: sqlResultSchema,
      signal,
      // The server enforces the real limit; this only guards a dead server.
      timeoutMs: 10 * 60_000,
    },
  );
}
