import {
  savedQueryFolderDeleteResponseSchema,
  savedQueryFolderSchema,
  savedQueryLibrarySchema,
  savedQuerySchema,
  type SavedQuery,
  type SavedQueryCreateInput,
  type SavedQueryFolder,
  type SavedQueryLibrary,
  type SavedQueryUpdateInput,
} from '@jarvis/shared';
import { z } from 'zod';
import { apiRequest } from './client';

export function fetchSavedQueries(signal?: AbortSignal): Promise<SavedQueryLibrary> {
  return apiRequest('/saved-queries', { schema: savedQueryLibrarySchema, signal });
}

export function createSavedQuery(input: SavedQueryCreateInput): Promise<SavedQuery> {
  return apiRequest('/saved-queries', { method: 'POST', body: input, schema: savedQuerySchema });
}

export function updateSavedQuery(id: string, input: SavedQueryUpdateInput): Promise<SavedQuery> {
  return apiRequest(`/saved-queries/${id}`, {
    method: 'PATCH',
    body: input,
    schema: savedQuerySchema,
  });
}

export function duplicateSavedQuery(id: string): Promise<SavedQuery> {
  return apiRequest(`/saved-queries/${id}/duplicate`, { method: 'POST', schema: savedQuerySchema });
}

export async function deleteSavedQuery(id: string): Promise<void> {
  await apiRequest(`/saved-queries/${id}`, {
    method: 'DELETE',
    schema: z.object({ deleted: z.literal(true) }),
  });
}

export function createFolder(name: string): Promise<SavedQueryFolder> {
  return apiRequest('/saved-query-folders', {
    method: 'POST',
    body: { name },
    schema: savedQueryFolderSchema,
  });
}

export function renameFolder(id: string, name: string): Promise<SavedQueryFolder> {
  return apiRequest(`/saved-query-folders/${id}`, {
    method: 'PATCH',
    body: { name },
    schema: savedQueryFolderSchema,
  });
}

/** Deletes a folder; its queries move out of it. Returns how many moved. */
export async function deleteFolder(id: string): Promise<number> {
  const { movedQueries } = await apiRequest(`/saved-query-folders/${id}`, {
    method: 'DELETE',
    schema: savedQueryFolderDeleteResponseSchema,
  });
  return movedQueries;
}
