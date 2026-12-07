import { Client, errors } from '@elastic/elasticsearch';
import type { Cell, ResultColumn, SslConfig } from '@jarvis/shared';
import { AppError } from '../errors/app-error.js';

/** Everything needed to open an Elasticsearch client. Lives in server memory only. */
export interface ElasticParams {
  /** A host name, or a full `http(s)://host[:port]` URL (Elastic Cloud hands out URLs). */
  host: string;
  port: number;
  /** `apikey` means: the password is an API key (sent as `Authorization: ApiKey …`). */
  user: string;
  password: string;
  ssl: SslConfig;
  connectTimeoutMs: number;
}

export const ELASTIC_API_KEY_USER = 'apikey';
export const ELASTIC_REQUEST_TIMEOUT_MS = 120_000;

export function elasticUrl(params: Pick<ElasticParams, 'host' | 'port' | 'ssl'>): string {
  const host = params.host.trim();
  if (/^https?:\/\//i.test(host)) return host.replace(/\/+$/, '');
  return `${params.ssl.enabled ? 'https' : 'http'}://${host}:${params.port}`;
}

export function elasticClient(params: ElasticParams): Client {
  const node = elasticUrl(params);
  const apiKey = params.user.trim().toLowerCase() === ELASTIC_API_KEY_USER;
  return new Client({
    node,
    auth: apiKey
      ? { apiKey: params.password }
      : params.user
        ? { username: params.user, password: params.password }
        : undefined,
    requestTimeout: ELASTIC_REQUEST_TIMEOUT_MS,
    pingTimeout: params.connectTimeoutMs,
    maxRetries: 1,
    ...(node.startsWith('https:')
      ? {
          tls: {
            rejectUnauthorized: params.ssl.rejectUnauthorized,
            ...(params.ssl.ca ? { ca: params.ssl.ca } : {}),
          },
        }
      : {}),
  });
}

/** One REST call; the parsed JSON body (or text for `_cat` without `format=json`). */
export async function elasticRequest<T = unknown>(
  client: Client,
  method: string,
  path: string,
  body?: unknown,
  options: { signal?: AbortSignal; timeoutMs?: number; querystring?: Record<string, unknown> } = {},
): Promise<T> {
  const bulk = typeof body === 'string';
  return (await client.transport.request(
    {
      method,
      path,
      ...(body === undefined ? {} : bulk ? { bulkBody: body } : { body: body as object }),
      ...(options.querystring ? { querystring: options.querystring } : {}),
    },
    {
      ...(options.signal ? { signal: options.signal } : {}),
      requestTimeout: options.timeoutMs ?? ELASTIC_REQUEST_TIMEOUT_MS,
    },
  )) as T;
}

interface InfoResponse {
  name?: string;
  cluster_name?: string;
  version?: { number?: string; build_flavor?: string; lucene_version?: string };
}

export interface ElasticIdentity {
  serverVersion: string;
  authenticatedAs: string;
  clusterName: string;
}

export async function elasticIdentify(
  client: Client,
  params: Pick<ElasticParams, 'user'>,
  timeoutMs = 15_000,
): Promise<ElasticIdentity> {
  const info = await elasticRequest<InfoResponse>(client, 'GET', '/', undefined, { timeoutMs });
  // Security may be off (no user) or the key may not be allowed to read its own identity.
  const who = await elasticRequest<{ username?: string; api_key?: { name?: string } }>(
    client,
    'GET',
    '/_security/_authenticate',
    undefined,
    { timeoutMs },
  ).catch(() => null);
  return {
    serverVersion: `Elasticsearch ${info.version?.number ?? ''}`.trim(),
    authenticatedAs: who?.api_key?.name ?? who?.username ?? (params.user || 'anonymous'),
    clusterName: info.cluster_name ?? 'elasticsearch',
  };
}

export type ConsoleRequest = { method: string; path: string; body?: unknown };

const METHOD = /^(GET|POST|PUT|DELETE|HEAD|PATCH)\s+(\S+)\s*$/i;

/**
 * A Kibana-console request (`GET /index/_search` and an optional JSON body on the
 * following lines; NDJSON for `_bulk`), or null when the text is not one (then it is
 * ES|QL). Lines starting with `#` or `//` are comments.
 */
export function parseConsoleRequest(text: string): ConsoleRequest | null {
  const lines = text.split('\n').filter((l) => !/^\s*(#|\/\/)/.test(l));
  const first = lines.findIndex((l) => l.trim() !== '');
  if (first === -1) return null;
  const m = METHOD.exec(lines[first]!.trim());
  if (!m) return null;
  const method = m[1]!.toUpperCase();
  let path = m[2]!;
  if (!path.startsWith('/')) path = `/${path}`;
  const rest = lines
    .slice(first + 1)
    .join('\n')
    .trim();
  if (!rest) return { method, path };
  if (/\/_bulk\b|\/_msearch\b/.test(path)) {
    // NDJSON: one JSON object per line, each must parse.
    const ndjson = rest
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    for (const line of ndjson) {
      try {
        JSON.parse(line);
      } catch {
        throw new AppError(
          'BAD_REQUEST',
          `This NDJSON line is not valid JSON: ${line.slice(0, 80)}`,
        );
      }
    }
    return { method, path, body: `${ndjson.join('\n')}\n` };
  }
  try {
    return { method, path, body: JSON.parse(rest) };
  } catch (error) {
    throw new AppError(
      'BAD_REQUEST',
      `The request body is not valid JSON: ${(error as Error).message}`,
    );
  }
}

/** Endpoints that only read, even when called with POST. */
const READ_ENDPOINTS =
  /\/(_search|_count|_msearch|_mget|_field_caps|_validate\/query|_explain|_termvectors|_mtermvectors|_query|_sql|_search_shards|_rank_eval|_async_search)(\/|$|\?)/;

/** The path without its query string: `?x=/_search` must not make a write look like a read. */
export function consolePathname(path: string): string {
  const q = path.indexOf('?');
  return q === -1 ? path : path.slice(0, q);
}

export function consoleRequestReads(request: ConsoleRequest): boolean {
  if (request.method === 'GET' || request.method === 'HEAD') return true;
  if (request.method === 'POST' && READ_ENDPOINTS.test(consolePathname(request.path))) {
    // `_sql` and `_query` only read; `_search` with a script could not write either.
    return true;
  }
  return false;
}

/** Flattens a nested object into dotted paths: `{a: {b: 1}}` → `{"a.b": 1}`. Arrays stay whole. */
export function flatten(value: unknown, prefix = '', out: Record<string, unknown> = {}) {
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    const entries = Object.entries(value as Record<string, unknown>);
    if (entries.length === 0 && prefix) out[prefix] = {};
    for (const [key, v] of entries) flatten(v, prefix ? `${prefix}.${key}` : key, out);
  } else if (prefix) {
    out[prefix] = value;
  }
  return out;
}

export function elasticCell(value: unknown): Cell {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  return JSON.stringify(value);
}

const textColumn = (name: string, dataType = 'keyword', numeric = false): ResultColumn => ({
  name,
  table: null,
  dataType,
  numeric,
});

const NUMERIC_TYPES = new Set([
  'long',
  'integer',
  'short',
  'byte',
  'double',
  'float',
  'half_float',
  'scaled_float',
  'unsigned_long',
  'counter_long',
  'counter_integer',
  'counter_double',
]);

/** ES|QL's `columns` and `values` as a result grid. */
export function esqlRows(response: {
  columns?: { name: string; type: string }[];
  values?: unknown[][];
}): { columns: ResultColumn[]; rows: Cell[][] } {
  const columns = (response.columns ?? []).map((c) =>
    textColumn(c.name, c.type, NUMERIC_TYPES.has(c.type)),
  );
  return { columns, rows: (response.values ?? []).map((row) => row.map(elasticCell)) };
}

interface Hit {
  _index?: string;
  _id?: string;
  _score?: number | null;
  _source?: Record<string, unknown>;
  fields?: Record<string, unknown>;
}

/** Search hits as rows: `_id`, `_index`, `_score`, then every `_source` field seen. */
export function hitRows(
  hits: Hit[],
  fieldOrder: readonly string[] = [],
): {
  columns: ResultColumn[];
  rows: Cell[][];
} {
  const flat = hits.map((h) => flatten(h._source ?? {}));
  const seen = new Set<string>(fieldOrder);
  const extra: string[] = [];
  for (const doc of flat)
    for (const key of Object.keys(doc))
      if (!seen.has(key)) {
        seen.add(key);
        extra.push(key);
      }
  const fields = [...fieldOrder.filter((f) => flat.some((d) => f in d)), ...extra];
  const columns = [
    textColumn('_id'),
    textColumn('_index'),
    textColumn('_score', 'float', true),
    ...fields.map((f) => textColumn(f, 'field')),
  ];
  const rows = hits.map((h, i) => [
    elasticCell(h._id),
    elasticCell(h._index),
    elasticCell(h._score),
    ...fields.map((f) => elasticCell(flat[i]![f])),
  ]);
  return { columns, rows };
}

/**
 * A console response as a grid: search hits as documents; a list of objects (`_cat`
 * with `format=json`) as rows; anything else as `path | value` pairs.
 */
export function consoleRows(response: unknown): { columns: ResultColumn[]; rows: Cell[][] } {
  const r = response as { hits?: { hits?: Hit[] }; columns?: unknown; values?: unknown };
  if (r && typeof r === 'object' && Array.isArray(r.columns) && Array.isArray(r.values)) {
    return esqlRows(r as Parameters<typeof esqlRows>[0]);
  }
  if (r && typeof r === 'object' && Array.isArray(r.hits?.hits) && r.hits.hits.length > 0) {
    return hitRows(r.hits.hits);
  }
  if (Array.isArray(response) && response.every((x) => x && typeof x === 'object')) {
    const keys: string[] = [];
    for (const item of response as Record<string, unknown>[])
      for (const k of Object.keys(item)) if (!keys.includes(k)) keys.push(k);
    return {
      columns: keys.map((k) => textColumn(k)),
      rows: (response as Record<string, unknown>[]).map((item) =>
        keys.map((k) => elasticCell(item[k])),
      ),
    };
  }
  if (typeof response === 'string') {
    return {
      columns: [textColumn('response', 'text')],
      rows: response
        .split('\n')
        .filter((l) => l.trim() !== '')
        .map((l) => [l]),
    };
  }
  const flat = flatten(response ?? {});
  return {
    columns: [textColumn('path'), textColumn('value', 'json')],
    rows: Object.entries(flat).map(([k, v]) => [k, elasticCell(v)]),
  };
}

interface EsErrorBody {
  error?: { type?: string; reason?: string; root_cause?: { reason?: string }[] } | string;
  status?: number;
}

function reasonOf(error: unknown): string {
  if (error instanceof errors.ResponseError) {
    const body = error.meta.body as EsErrorBody | undefined;
    const e = body?.error;
    if (typeof e === 'string') return e;
    const root = e?.root_cause?.[0]?.reason;
    if (e?.reason) return root && root !== e.reason ? `${e.reason} (${root})` : e.reason;
    return `HTTP ${error.meta.statusCode}`;
  }
  return (error as Error)?.message ?? String(error);
}

export function toElasticConnectionError(
  error: unknown,
  params: Pick<ElasticParams, 'host' | 'port' | 'user' | 'ssl'>,
): AppError {
  const where = elasticUrl(params);
  if (error instanceof errors.ResponseError && error.meta.statusCode === 401) {
    return new AppError(
      'DB_CONNECTION_FAILED',
      params.user.toLowerCase() === ELASTIC_API_KEY_USER
        ? 'Elasticsearch refused the API key.'
        : `Elasticsearch refused the user "${params.user}": wrong user name or password.`,
    );
  }
  if (error instanceof errors.ResponseError && error.meta.statusCode === 403) {
    return new AppError(
      'DB_CONNECTION_FAILED',
      `The account may not read the cluster (${reasonOf(error)}).`,
    );
  }
  const message = reasonOf(error);
  if (
    error instanceof errors.ConnectionError ||
    /ECONNREFUSED|ENOTFOUND|EHOSTUNREACH/.test(message)
  ) {
    if (/self[- ]signed|certificate|SSL|TLS|EPROTO/i.test(message)) {
      return new AppError('DB_CONNECTION_FAILED', `TLS problem with ${where}: ${message}`);
    }
    return new AppError(
      'DB_CONNECTION_FAILED',
      `Nothing answered at ${where}. Check the host, the port (9200) and whether the cluster uses HTTPS.`,
    );
  }
  if (error instanceof errors.TimeoutError) {
    return new AppError('DB_CONNECTION_FAILED', `${where} did not answer in time.`);
  }
  return new AppError('DB_CONNECTION_FAILED', `Could not connect to ${where}: ${message}`);
}

export function toElasticQueryError(error: unknown): AppError {
  if (error instanceof AppError) return error;
  if (error instanceof errors.RequestAbortedError || (error as Error)?.name === 'AbortError') {
    return new AppError('QUERY_CANCELLED', 'The request was cancelled.');
  }
  if (error instanceof errors.TimeoutError) {
    return new AppError('QUERY_TIMEOUT', 'Elasticsearch did not answer in time.');
  }
  if (error instanceof errors.ResponseError && error.meta.statusCode === 403) {
    return new AppError('FORBIDDEN', reasonOf(error));
  }
  if (error instanceof errors.ResponseError && error.meta.statusCode === 404) {
    return new AppError('NOT_FOUND', reasonOf(error));
  }
  if (error instanceof errors.ConnectionError) {
    return new AppError('DB_CONNECTION_FAILED', 'The connection to Elasticsearch was lost.');
  }
  return new AppError('DB_QUERY_FAILED', reasonOf(error));
}
