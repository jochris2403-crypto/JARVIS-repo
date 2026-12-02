import { databaseOverviewSchema, type DatabaseOverview } from '@jarvis/shared';
import { apiRequest } from './client';

/** Server and database metadata for the Overview dashboard. */
export function fetchDatabaseOverview(
  connectionId: string,
  database: string,
  signal?: AbortSignal,
): Promise<DatabaseOverview> {
  return apiRequest(
    `/connections/${connectionId}/databases/${encodeURIComponent(database)}/overview`,
    { schema: databaseOverviewSchema, signal },
  );
}
