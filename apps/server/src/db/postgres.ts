import pg from 'pg';
import type { Cell, ResultColumn, SslConfig } from '@jarvis/shared';
import { AppError } from '../errors/app-error.js';

/** Everything needed to open a PostgreSQL session. Lives in server memory only. */
export interface PgParams {
  host: string;
  port: number;
  user: string;
  password: string;
  /** The database to connect to; `postgres` when not given. */
  database?: string;
  ssl: SslConfig;
  connectTimeoutMs: number;
}

export const PG_DEFAULT_DATABASE = 'postgres';

const BINARY_PREVIEW_BYTES = 24;

/** Type OIDs read as JavaScript values; every other type stays the text PostgreSQL sent. */
const NUMBER_TYPES = new Set([21, 23, 26, 700, 701]); // int2, int4, oid, float4, float8
const BOOL_TYPE = 16;
const BYTEA_TYPE = 17;

/**
 * Values arrive as PostgreSQL writes them: dates, timestamps, intervals, JSON, arrays,
 * bigint and numeric stay exact text (no time-zone shifts, no rounding); small numbers
 * and booleans become numbers and booleans; bytea becomes a Buffer.
 */
const typeParsers = {
  getTypeParser(oid: number, format?: string) {
    if (format === 'binary') return pg.types.getTypeParser(oid, 'binary');
    if (NUMBER_TYPES.has(oid)) return (v: string) => Number(v);
    if (oid === BOOL_TYPE) return (v: string) => v === 't';
    if (oid === BYTEA_TYPE) return pg.types.getTypeParser(BYTEA_TYPE, 'text');
    return (v: string) => v;
  },
} as pg.CustomTypesConfig;

export function pgConfig(params: PgParams): pg.ClientConfig {
  return {
    host: params.host,
    port: params.port,
    user: params.user,
    password: params.password,
    database: params.database || PG_DEFAULT_DATABASE,
    connectionTimeoutMillis: params.connectTimeoutMs,
    ssl: params.ssl.enabled
      ? {
          rejectUnauthorized: params.ssl.rejectUnauthorized,
          ...(params.ssl.ca ? { ca: params.ssl.ca } : {}),
        }
      : false,
    types: typeParsers,
    application_name: 'STARK',
  };
}

export interface PgIdentity {
  serverVersion: string;
  authenticatedAs: string;
}

export async function pgIdentify(client: pg.ClientBase | pg.Pool): Promise<PgIdentity> {
  const { rows } = await client.query<{ version: string; usr: string; db: string }>(
    "SELECT 'PostgreSQL ' || current_setting('server_version') AS version, current_user AS usr, current_database() AS db",
  );
  const row = rows[0];
  return {
    serverVersion: row?.version ?? 'PostgreSQL',
    authenticatedAs: row ? `${row.usr}@${row.db}` : 'unknown',
  };
}

/** PostgreSQL's SQLSTATE codes and socket errors, as the messages JARVIS shows. */
export function toPgConnectionError(
  error: unknown,
  params: Pick<PgParams, 'host' | 'port' | 'user' | 'database'>,
): AppError {
  const e = error as { code?: string; message?: string };
  const where = `${params.host}:${params.port}`;
  let message: string;
  switch (e.code) {
    case 'ECONNREFUSED':
      message = `Nothing is listening on ${where}. Is PostgreSQL running, and is the port right?`;
      break;
    case 'ENOTFOUND':
    case 'EAI_AGAIN':
      message = `The host "${params.host}" could not be found.`;
      break;
    case 'ETIMEDOUT':
    case 'EHOSTUNREACH':
    case 'ENETUNREACH':
      message = `${where} did not answer in time.`;
      break;
    case '28P01':
    case '28000':
      message = `PostgreSQL refused the user "${params.user}": ${e.message ?? 'authentication failed'}.`;
      break;
    case '3D000':
      message = `The database "${params.database || PG_DEFAULT_DATABASE}" does not exist on ${where}.`;
      break;
    case '53300':
      message = 'PostgreSQL has too many connections open; try again later.';
      break;
    default:
      message = /timeout/i.test(e.message ?? '')
        ? `${where} did not answer in time.`
        : `Could not connect to PostgreSQL: ${e.message ?? String(error)}`;
  }
  return new AppError('DB_CONNECTION_FAILED', message, {
    details: e.code ? { code: e.code } : undefined,
    cause: error,
  });
}

export function toPgQueryError(error: unknown): AppError {
  if (error instanceof AppError) return error;
  const e = error as {
    code?: string;
    message?: string;
    position?: string;
    detail?: string;
    hint?: string;
  };
  if (e.code === '57014') {
    return /statement timeout/i.test(e.message ?? '')
      ? new AppError(
          'QUERY_TIMEOUT',
          'The statement ran longer than the time limit and was stopped.',
          { cause: error },
        )
      : new AppError('QUERY_CANCELLED', 'The statement was stopped.', { cause: error });
  }
  if (e.code === '25006') {
    return new AppError('READ_ONLY', `This connection is read-only: ${e.message ?? ''}`, {
      cause: error,
    });
  }
  if (
    e.code === '57P01' ||
    e.code === 'ECONNRESET' ||
    /Connection terminated/i.test(e.message ?? '')
  ) {
    return new AppError('DB_CONNECTION_FAILED', 'The connection to PostgreSQL was lost.', {
      cause: error,
    });
  }
  const extra = [e.detail, e.hint ? `Hint: ${e.hint}` : undefined].filter(Boolean).join(' ');
  return new AppError(
    'DB_QUERY_FAILED',
    `${e.message ?? String(error)}${extra ? ` — ${extra}` : ''}`,
    {
      details: { code: e.code, position: e.position ? Number(e.position) : undefined },
      cause: error,
    },
  );
}

/** Names for the type OIDs a result most often has; others are looked up once per pool. */
const TYPE_NAMES: Record<number, string> = {
  16: 'boolean',
  17: 'bytea',
  18: 'char',
  19: 'name',
  20: 'bigint',
  21: 'smallint',
  23: 'integer',
  25: 'text',
  26: 'oid',
  114: 'json',
  142: 'xml',
  700: 'real',
  701: 'double precision',
  790: 'money',
  869: 'inet',
  1000: 'boolean[]',
  1005: 'smallint[]',
  1007: 'integer[]',
  1009: 'text[]',
  1015: 'varchar[]',
  1016: 'bigint[]',
  1042: 'char',
  1043: 'varchar',
  1082: 'date',
  1083: 'time',
  1114: 'timestamp',
  1184: 'timestamptz',
  1186: 'interval',
  1266: 'timetz',
  1700: 'numeric',
  2950: 'uuid',
  3802: 'jsonb',
};
const NUMERIC_TYPES = new Set([20, 21, 23, 26, 700, 701, 790, 1700]);

export function pgColumn(field: pg.FieldDef): ResultColumn {
  return {
    name: field.name,
    table: null,
    dataType: TYPE_NAMES[field.dataTypeID] ?? `type ${field.dataTypeID}`,
    numeric: NUMERIC_TYPES.has(field.dataTypeID),
  };
}

export function pgCell(value: unknown): Cell {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean')
    return value;
  if (typeof value === 'bigint') return value.toString();
  if (Buffer.isBuffer(value)) {
    return { binary: value.subarray(0, BINARY_PREVIEW_BYTES).toString('hex'), bytes: value.length };
  }
  if (value instanceof Date) return value.toISOString();
  return JSON.stringify(value);
}

/** `"name"` — PostgreSQL's identifier quoting. */
export function pgQuote(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

/** Statements PostgreSQL refuses inside a transaction block. */
const NO_TRANSACTION =
  /^\s*(VACUUM|CLUSTER|CHECKPOINT|REINDEX\s+(?:\([^)]*\)\s*)?(?:SYSTEM|DATABASE)|CREATE\s+DATABASE|DROP\s+DATABASE|ALTER\s+SYSTEM|CREATE\s+(?:UNIQUE\s+)?INDEX\s+CONCURRENTLY|DROP\s+INDEX\s+CONCURRENTLY|REINDEX\s+.*CONCURRENTLY|CREATE\s+TABLESPACE|DROP\s+TABLESPACE)\b/i;

export interface PgRunOptions {
  /** Schema searched first for unqualified names. */
  schema: string;
  timeoutMs: number;
  readOnly: boolean;
  /** Called with the backend pid once the statement is about to run, for cancelling. */
  onBackend?: (pid: number) => void;
  values?: unknown[];
  /**
   * For statements that only read: read at most this many rows through a cursor, so a
   * huge result is never loaded whole. The result then holds up to this many rows.
   */
  fetchRows?: number;
}

/**
 * Runs one statement on a pooled session. The schema search path, time limit and
 * read-only mode are set for this statement only: it runs in its own transaction
 * (committed for writes, rolled back for reads on read-only connections), so nothing
 * it sets survives into the next use of the session. Statements PostgreSQL refuses in
 * a transaction run alone, on a session that is closed afterwards.
 */
export async function pgRun(
  pool: pg.Pool,
  text: string,
  options: PgRunOptions,
): Promise<pg.QueryArrayResult> {
  const client = await pool.connect();
  let discard = false;
  try {
    const pid = (client as unknown as { processID?: number }).processID;
    const searchPath = `${pgQuote(options.schema)}, public`;
    if (NO_TRANSACTION.test(text)) {
      if (options.readOnly) {
        throw new AppError('READ_ONLY', 'This connection is read-only.');
      }
      discard = true;
      await client.query(`SET search_path TO ${searchPath}`);
      await client.query(`SET statement_timeout = ${Math.trunc(options.timeoutMs)}`);
      if (pid) options.onBackend?.(pid);
      return await client.query({
        text,
        values: options.values,
        rowMode: 'array',
        queryMode: 'extended',
      } as pg.QueryArrayConfig);
    }
    await client.query(options.readOnly ? 'BEGIN READ ONLY' : 'BEGIN');
    try {
      await client.query(`SET LOCAL search_path TO ${searchPath}`);
      await client.query(`SET LOCAL statement_timeout = ${Math.trunc(options.timeoutMs)}`);
      if (pid) options.onBackend?.(pid);
      let result: pg.QueryArrayResult;
      if (options.fetchRows) {
        // The extended protocol (queryMode) carries exactly one statement: nothing can be
        // appended after the cursor's query.
        await client.query({
          text: `DECLARE stark_cursor NO SCROLL CURSOR FOR ${text}`,
          values: options.values,
          queryMode: 'extended',
        } as pg.QueryConfig);
        result = await client.query({
          text: `FETCH FORWARD ${Math.trunc(options.fetchRows)} FROM stark_cursor`,
          rowMode: 'array',
        });
      } else {
        result = await client.query({
          text,
          values: options.values,
          rowMode: 'array',
          queryMode: 'extended',
        } as pg.QueryArrayConfig);
      }
      await client.query(options.readOnly ? 'ROLLBACK' : 'COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {
        discard = true;
      });
      throw error;
    }
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code === '57P01' || code === 'ECONNRESET') discard = true;
    throw error;
  } finally {
    client.release(discard);
  }
}

/**
 * A value written as a PostgreSQL literal, for statements people read (previews) and
 * for SQL exports. Text is quoted with doubled quotes; text with a backslash becomes an
 * E'…' string, whose meaning does not depend on standard_conforming_strings. Literals
 * are untyped, so PostgreSQL reads them as the column's type (json, arrays, enums…).
 */
export function pgLiteral(value: unknown): string {
  if (value === null || value === undefined) return 'NULL';
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  if (typeof value === 'number') {
    if (Number.isFinite(value)) return String(value);
    return Number.isNaN(value) ? "'NaN'" : value > 0 ? "'Infinity'" : "'-Infinity'";
  }
  if (typeof value === 'bigint') return value.toString();
  if (Buffer.isBuffer(value)) return `'\\x${value.toString('hex')}'::bytea`;
  if (value instanceof Date) return `'${value.toISOString()}'`;
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  if (text.includes('\\')) {
    return `E'${text.replaceAll('\\', '\\\\').replaceAll("'", "''")}'`;
  }
  return `'${text.replaceAll("'", "''")}'`;
}

/** Type OIDs of json and jsonb, whose text an export may turn back into values. */
export const PG_JSON_TYPES = new Set([114, 3802]);

export interface PgCursor {
  fields: pg.FieldDef[];
  /** The rows of the first FETCH (read while opening, so errors surface before any output). */
  first: unknown[][];
  /** The next batch; an empty array at the end. */
  next: () => Promise<unknown[][]>;
  /** Ends the read-only transaction and returns the session (or throws it away). */
  close: (aborted: boolean) => Promise<void>;
}

/**
 * Opens a server-side cursor over one read-only statement and reads it in batches, so a
 * result of any size streams without being held in memory. The session stays out of
 * the pool until `close`; an aborted read cancels the statement and discards the session.
 */
export async function pgOpenCursor(
  pool: pg.Pool,
  text: string,
  options: { schema: string; values: unknown[]; batchRows: number },
): Promise<PgCursor> {
  const client = await pool.connect();
  const pid = (client as unknown as { processID?: number }).processID;
  const batch = Math.trunc(options.batchRows);
  const fetch = async () =>
    (await client.query({ text: `FETCH FORWARD ${batch} FROM stark_export`, rowMode: 'array' }))
      .rows as unknown[][];
  let closed = false;
  const close = async (aborted: boolean) => {
    if (closed) return;
    closed = true;
    if (aborted) {
      // The session may be busy with a FETCH: stop it from another session, then drop it.
      if (pid && Number.isSafeInteger(pid)) {
        await pool.query('SELECT pg_cancel_backend($1)', [pid]).catch(() => undefined);
      }
      client.release(true);
      return;
    }
    try {
      await client.query('ROLLBACK');
      client.release();
    } catch {
      client.release(true);
    }
  };
  try {
    await client.query('BEGIN READ ONLY');
    await client.query(`SET LOCAL search_path TO ${pgQuote(options.schema)}, public`);
    await client.query({
      text: `DECLARE stark_export NO SCROLL CURSOR FOR ${text}`,
      values: options.values,
      queryMode: 'extended',
    } as pg.QueryConfig);
    const result = await client.query({
      text: `FETCH FORWARD ${batch} FROM stark_export`,
      rowMode: 'array',
    });
    return { fields: result.fields, first: result.rows as unknown[][], next: fetch, close };
  } catch (error) {
    await close(true);
    throw error;
  }
}
