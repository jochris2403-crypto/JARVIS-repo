import {
  karenCollectionSchema,
  karenCollectionsSchema,
  karenEnvironmentSchema,
  karenEnvironmentsSchema,
  karenHistoryEntrySchema,
  karenHistorySummarySchema,
  karenResolvedRequestSchema,
  karenSavedRequestSchema,
  karenSendResultSchema,
  type KarenEnvironmentInput,
  type KarenRequestDraft,
  type KarenResolveInput,
  type KarenSendInput,
} from '@jarvis/shared';
import { z } from 'zod';
import { apiRequest } from './client';

const deleted = z.object({ deleted: z.literal(true) });

export const sendKarenRequest = (input: KarenSendInput, timeoutMs: number) =>
  apiRequest('/karen/send', {
    method: 'POST',
    body: input,
    schema: karenSendResultSchema,
    // The server enforces the request's own timeout; leave room for it to answer.
    timeoutMs: timeoutMs + 15_000,
  });

export const cancelKarenRequest = (requestId: string) =>
  apiRequest(`/karen/send/${encodeURIComponent(requestId)}/cancel`, {
    method: 'POST',
    schema: z.object({ cancelled: z.boolean() }),
  });

export const resolveKarenRequest = (input: KarenResolveInput) =>
  apiRequest('/karen/resolve', { method: 'POST', body: input, schema: karenResolvedRequestSchema });

export const fetchKarenEnvironments = () =>
  apiRequest('/karen/environments', { schema: karenEnvironmentsSchema });

export const createKarenEnvironment = (input: KarenEnvironmentInput) =>
  apiRequest('/karen/environments', {
    method: 'POST',
    body: input,
    schema: karenEnvironmentSchema,
  });

export const updateKarenEnvironment = (id: string, input: KarenEnvironmentInput) =>
  apiRequest(`/karen/environments/${encodeURIComponent(id)}`, {
    method: 'PUT',
    body: input,
    schema: karenEnvironmentSchema,
  });

export const deleteKarenEnvironment = (id: string) =>
  apiRequest(`/karen/environments/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    schema: deleted,
  });

export const fetchKarenCollections = () =>
  apiRequest('/karen/collections', { schema: karenCollectionsSchema });

export const createKarenCollection = (name: string, parentId: string | null = null) =>
  apiRequest('/karen/collections', {
    method: 'POST',
    body: { name, parentId },
    schema: karenCollectionSchema,
  });

export const updateKarenCollection = (
  id: string,
  input: { name?: string; parentId?: string | null },
) =>
  apiRequest(`/karen/collections/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: input,
    schema: karenCollectionSchema,
  });

export const deleteKarenCollection = (id: string) =>
  apiRequest(`/karen/collections/${encodeURIComponent(id)}`, { method: 'DELETE', schema: deleted });

export const saveKarenRequest = (collectionId: string, name: string, request: KarenRequestDraft) =>
  apiRequest('/karen/requests', {
    method: 'POST',
    body: { collectionId, name, request },
    schema: karenSavedRequestSchema,
  });

export const updateKarenRequest = (
  id: string,
  input: { collectionId?: string; name?: string; request?: KarenRequestDraft },
) =>
  apiRequest(`/karen/requests/${encodeURIComponent(id)}`, {
    method: 'PUT',
    body: input,
    schema: karenSavedRequestSchema,
  });

export const duplicateKarenRequest = (id: string) =>
  apiRequest(`/karen/requests/${encodeURIComponent(id)}/duplicate`, {
    method: 'POST',
    schema: karenSavedRequestSchema,
  });

export const deleteKarenRequest = (id: string) =>
  apiRequest(`/karen/requests/${encodeURIComponent(id)}`, { method: 'DELETE', schema: deleted });

export const fetchKarenHistory = () =>
  apiRequest('/karen/history', { schema: z.array(karenHistorySummarySchema) });

export const fetchKarenHistoryEntry = (id: string) =>
  apiRequest(`/karen/history/${encodeURIComponent(id)}`, { schema: karenHistoryEntrySchema });

export const deleteKarenHistoryEntry = (id: string) =>
  apiRequest(`/karen/history/${encodeURIComponent(id)}`, { method: 'DELETE', schema: deleted });

export const clearKarenHistory = () =>
  apiRequest('/karen/history', { method: 'DELETE', schema: deleted });
