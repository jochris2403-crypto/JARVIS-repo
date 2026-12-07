import https from 'node:https';
import { createClient, type ClickHouseClient } from '@clickhouse/client';
import type { Cell, ResultColumn, SslConfig } from '@jarvis/shared';
import { AppError } from '../errors/app-error.js';

/** Everything needed to open a ClickHouse client. Lives in server memory only. */
export interface ClickHouseParams {
  /** A host name, or a full `http(s)://host[:port]` URL (ClickHouse Cloud hands out URLs). */
  host: string;
  port: number;
  user: string;
  password: string;
  database?: string;
  ssl: SslConfig;
  connectTimeoutMs: number;
}

/** The HTTP(S) address of the server. A URL in `host` wins over host + port + TLS. */
export function clickhouseUrl(params: Pick<ClickHouseParams, 'host' | 'port' | 'ssl'>): string {
  const host = params.host.trim();
  if (/^https?:\/\//i.test(host)) return host.replace(/\/+$/, '');
  return `${params.ssl.enabled ? 'https' : 'http'}://${host}:${params.port}`;
}

/** Statements longer than this are stopped by the client (the server keeps its own limits). */
export const CLICKHOUSE_REQUEST_TIMEOUT_MS = 120_000;

export function clickhouseClient(params: ClickHouseParams): ClickHouseClient {
  const url = clickhouseUrl(params);
  const tls = url.startsWith('https:');
  return createClient({
    url,
    username: params.user,
    password: params.password,
    database: params.database || 'default',
    application: 'STARK',
    request_timeout: CLICKHOUSE_REQUEST_TIMEOUT_MS,
    max_open_connections: 5,
    // A custom agent is the only way to honour "do not verify the certificate".
    ...(tls && (!params.ssl.rejectUnauthorized || params.ssl.ca)
      ? {
          http_agent: new https.Agent({
            keepAlive: true,
            rejectUnauthorized: params.ssl.rejectUnauthorized,
            ...(params.ssl.ca ? { ca: params.ssl.ca } : {}),
          }),
          set_basic_auth_header: true,
        }
      : {}),
    // No client-wide settings: accounts with readonly=1 refuse any request that changes one.
    // JSON formats already quote 64-bit integers by default, so nothing is rounded.
  });
}

export interface ClickHouseIdentity {
  serverVersion: string;
  authenticatedAs: string;
}

export async function clickhouseIdentify(client: ClickHouseClient): Promise<ClickHouseIdentity> {
  const rows = await clickhouseSelect(client, 'SELECT version() AS v, currentUser() AS u');
  const row = rows[0] ?? {};
  return {
    serverVersion: `ClickHouse ${String(row.v ?? '')}`.trim(),
    authenticatedAs: String(row.u ?? 'default'),
  };
}

/** Pings first (fast failure on a wrong host or port), then identifies the account. */
export async function clickhouseOpen(
  client: ClickHouseClient,
  timeoutMs: number,
): Promise<ClickHouseIdentity> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(Object.assign(new Error('connect timeout'), { code: 'ETIMEDOUT' })),
      timeoutMs,
    );
  });
  try {
    const ping = await Promise.race([client.ping(), timeout]);
    if (!ping.success) throw ping.error;
    return await Promise.race([clickhouseIdentify(client), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** A read with named parameters (`{name:Type}`), as objects keyed by column name. */
export async function clickhouseSelect(
  client: ClickHouseClient,
  query: string,
  params: Record<string, unknown> = {},
): Promise<Record<string, unknown>[]> {
  const result = await client.query({ query, query_params: params, format: 'JSONEachRow' });
  return (await result.json()) as Record<string, unknown>[];
}

const NUMERIC_TYPE = /^(Nullable\()?(LowCardinality\()?(U?Int\d+|Float\d+|Decimal)/;

export function isClickHouseNumeric(type: string): boolean {
  return NUMERIC_TYPE.test(type);
}

/** Columns and rows of a `JSONCompactEachRowWithNamesAndTypes` result. */
export function clickhouseRows(data: unknown[][]): { columns: ResultColumn[]; rows: Cell[][] } {
  const [names = [], types = [], ...body] = data;
  const columns: ResultColumn[] = names.map((name, i) => {
    const type = String(types[i] ?? '');
    return { name: String(name), table: null, dataType: type, numeric: isClickHouseNumeric(type) };
  });
  return { columns, rows: body.map((row) => row.map(clickhouseCell)) };
}

export function clickhouseCell(value: unknown): Cell {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  // Arrays, tuples, maps, JSON objects: shown as JSON text.
  return JSON.stringify(value);
}

/** `name` as a ClickHouse identifier (backticks, with backticks and backslashes escaped). */
export function chQuote(name: string): string {
  return `\`${name.replace(/\\/g, '\\\\').replace(/`/g, '\\`')}\``;
}

/** A ClickHouse string literal: backslashes and quotes escaped. */
export function chString(value: string): string {
  return `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
}

/** A value as a ClickHouse literal (compiled queries carry their values inline). */
export function chLiteral(value: unknown): string {
  if (value === null || value === undefined) return 'NULL';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new AppError('BAD_REQUEST', 'Numbers must be finite.');
    return String(value);
  }
  if (typeof value === 'bigint') return value.toString();
  if (value instanceof Date) return chString(value.toISOString().replace('T', ' ').slice(0, 19));
  return chString(String(value));
}

/**
 * Replaces the `?` placeholders of a compiled MySQL-dialect statement with ClickHouse
 * literals. Placeholders inside quoted identifiers, string literals and comments are
 * left alone; a count mismatch is a bug, not user input, so it throws.
 */
export function inlineParams(sql: string, params: readonly unknown[]): string {
  let out = '';
  let next = 0;
  let i = 0;
  while (i < sql.length) {
    const ch = sql[i]!;
    if (ch === '`' || ch === "'" || ch === '"') {
      let j = i + 1;
      while (j < sql.length) {
        if (sql[j] === '\\') {
          j += 2;
          continue;
        }
        if (sql[j] === ch) {
          if (sql[j + 1] === ch) {
            j += 2;
            continue;
          }
          break;
        }
        j++;
      }
      out += sql.slice(i, j + 1);
      i = j + 1;
      continue;
    }
    if (ch === '-' && sql[i + 1] === '-') {
      const end = sql.indexOf('\n', i);
      const stop = end === -1 ? sql.length : end;
      out += sql.slice(i, stop);
      i = stop;
      continue;
    }
    if (ch === '/' && sql[i + 1] === '*') {
      const end = sql.indexOf('*/', i + 2);
      const stop = end === -1 ? sql.length : end + 2;
      out += sql.slice(i, stop);
      i = stop;
      continue;
    }
    if (ch === '?') {
      if (next >= params.length) throw new Error('More placeholders than parameters');
      out += chLiteral(params[next++]);
      i++;
      continue;
    }
    out += ch;
    i++;
  }
  if (next !== params.length) throw new Error('More parameters than placeholders');
  return out;
}

interface ClickHouseErrorShape extends Error {
  code?: string;
  type?: string;
}

/** Turns a failed connect or test into a clear message. */
export function toClickHouseConnectionError(
  error: unknown,
  params: Pick<ClickHouseParams, 'host' | 'port' | 'user' | 'ssl'>,
): AppError {
  const e = error as ClickHouseErrorShape;
  const where = clickhouseUrl(params);
  const message = e?.message ?? String(error);
  if (e?.code === 'ECONNREFUSED' || /ECONNREFUSED/.test(message)) {
    return new AppError(
      'DB_CONNECTION_FAILED',
      `Nothing is listening at ${where}. Check the host and the HTTP port (8123, or 8443 with TLS).`,
    );
  }
  if (e?.code === 'ENOTFOUND' || /ENOTFOUND|getaddrinfo/.test(message)) {
    return new AppError('DB_CONNECTION_FAILED', `The host in ${where} could not be found.`);
  }
  if (e?.code === 'ETIMEDOUT' || /timeout/i.test(message)) {
    return new AppError('DB_CONNECTION_FAILED', `${where} did not answer in time.`);
  }
  if (
    e?.type === 'AUTHENTICATION_FAILED' ||
    /Authentication failed|password is incorrect/i.test(message)
  ) {
    return new AppError(
      'DB_CONNECTION_FAILED',
      `ClickHouse refused the user "${params.user}": wrong user name or password.`,
    );
  }
  if (/self[- ]signed|certificate|SSL|TLS/i.test(message)) {
    return new AppError('DB_CONNECTION_FAILED', `TLS problem with ${where}: ${message}`);
  }
  return new AppError('DB_CONNECTION_FAILED', `Could not connect to ${where}: ${message}`);
}

/** Turns a failed statement into an error the UI shows as is. */
export function toClickHouseQueryError(error: unknown): AppError {
  if (error instanceof AppError) return error;
  const e = error as ClickHouseErrorShape;
  const message = (e?.message ?? String(error)).trim();
  if (e?.name === 'AbortError' || /aborted/i.test(message)) {
    return new AppError('QUERY_CANCELLED', 'The query was cancelled.');
  }
  if (e?.type === 'TIMEOUT_EXCEEDED' || /Timeout exceeded|timed? ?out/i.test(message)) {
    return new AppError('QUERY_TIMEOUT', message);
  }
  if (e?.type === 'READONLY' || /readonly mode|Cannot execute query in readonly/i.test(message)) {
    return new AppError('READ_ONLY', 'This connection is read-only, so the statement was refused.');
  }
  if (/ECONNREFUSED|socket hang up|ECONNRESET/.test(message)) {
    return new AppError('DB_CONNECTION_FAILED', 'The connection to ClickHouse was lost.');
  }
  return new AppError('DB_QUERY_FAILED', message);
}
