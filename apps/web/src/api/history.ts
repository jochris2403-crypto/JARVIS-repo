import {
  historyClearResponseSchema,
  historyEntrySchema,
  historyListResponseSchema,
  type HistoryEntry,
  type HistoryListQuery,
  type HistoryListResponse,
  type HistoryRecordInput,
} from '@jarvis/shared';
import { z } from 'zod';
import { apiRequest } from './client';

export function listHistory(
  filters: HistoryListQuery = {},
  signal?: AbortSignal,
): Promise<HistoryListResponse> {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) {
    if (value !== undefined && value !== '') params.set(key, String(value));
  }
  const query = params.toString();
  return apiRequest(`/history${query ? `?${query}` : ''}`, {
    schema: historyListResponseSchema,
    signal,
  });
}

/** Records one run. Never contains result rows. */
export function recordHistory(entry: HistoryRecordInput): Promise<HistoryEntry> {
  return apiRequest('/history', { method: 'POST', body: entry, schema: historyEntrySchema });
}

export async function deleteHistoryEntry(id: string): Promise<void> {
  await apiRequest(`/history/${id}`, {
    method: 'DELETE',
    schema: z.object({ deleted: z.literal(true) }),
  });
}

/** Clears everything, or one connection's entries. */
export async function clearHistory(connectionId?: string): Promise<number> {
  const query = connectionId ? `?connectionId=${encodeURIComponent(connectionId)}` : '';
  const { deleted } = await apiRequest(`/history${query}`, {
    method: 'DELETE',
    schema: historyClearResponseSchema,
  });
  return deleted;
}
