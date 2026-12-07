import {
  redisCommandResultSchema,
  redisConnectionSchema,
  redisDatabasesSchema,
  redisEditResultSchema,
  redisInfoSchema,
  redisKeyDetailSchema,
  redisScanResultSchema,
  redisSlowlogEntrySchema,
  redisTestResultSchema,
  type RedisCommandInput,
  type RedisConnectionInput,
  type RedisEdit,
  type RedisKeyQuery,
  type RedisScanQuery,
} from '@jarvis/shared';
import { z } from 'zod';
import { apiRequest } from './client';

const base = '/homer/connections';

function qs(query: Record<string, string | number | undefined>): string {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(query))
    if (v !== undefined && v !== '') params.set(k, String(v));
  const s = params.toString();
  return s ? `?${s}` : '';
}

export const listRedisConnections = () =>
  apiRequest(base, { schema: z.array(redisConnectionSchema) });

export const createRedisConnection = (input: RedisConnectionInput) =>
  apiRequest(base, { method: 'POST', body: input, schema: redisConnectionSchema });

export const updateRedisConnection = (id: string, input: RedisConnectionInput) =>
  apiRequest(`${base}/${id}`, { method: 'PUT', body: input, schema: redisConnectionSchema });

export const deleteRedisConnection = (id: string) =>
  apiRequest(`${base}/${id}`, { method: 'DELETE', schema: z.object({ deleted: z.literal(true) }) });

export const testRedisConnection = (
  connection: RedisConnectionInput,
  id?: string,
  signal?: AbortSignal,
) =>
  apiRequest(`${base}/test`, {
    method: 'POST',
    body: { connection, id },
    schema: redisTestResultSchema,
    signal,
  });

export const fetchRedisDatabases = (id: string) =>
  apiRequest(`${base}/${id}/databases`, { schema: redisDatabasesSchema });

export const scanRedisKeys = (id: string, query: RedisScanQuery, signal?: AbortSignal) =>
  apiRequest(`${base}/${id}/keys${qs(query as Record<string, string | number | undefined>)}`, {
    schema: redisScanResultSchema,
    signal,
  });

export const fetchRedisKey = (id: string, query: RedisKeyQuery, signal?: AbortSignal) =>
  apiRequest(`${base}/${id}/key${qs(query as Record<string, string | number | undefined>)}`, {
    schema: redisKeyDetailSchema,
    signal,
  });

export const editRedis = (id: string, edit: RedisEdit) =>
  apiRequest(`${base}/${id}/edit`, { method: 'POST', body: edit, schema: redisEditResultSchema });

export const runRedisCommand = (id: string, input: RedisCommandInput) =>
  apiRequest(`${base}/${id}/command`, {
    method: 'POST',
    body: input,
    schema: redisCommandResultSchema,
    timeoutMs: 40_000,
  });

export const fetchRedisInfo = (id: string) =>
  apiRequest(`${base}/${id}/info`, { schema: redisInfoSchema });

export const fetchRedisSlowlog = (id: string) =>
  apiRequest(`${base}/${id}/slowlog`, { schema: z.array(redisSlowlogEntrySchema) });

export const fetchRedisCommandNames = () =>
  apiRequest('/homer/commands', { schema: z.array(z.string()) });
