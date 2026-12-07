import cassandra from 'cassandra-driver';
import type { Cell, ResultColumn, SslConfig } from '@jarvis/shared';
import { AppError } from '../errors/app-error.js';

/** Everything needed to open a Cassandra session. Lives in server memory only. */
export interface CassandraParams {
  /** One or more contact points, comma-separated. */
  host: string;
  port: number;
  user: string;
  password: string;
  localDataCenter?: string;
  ssl: SslConfig;
  connectTimeoutMs: number;
}

export const CASSANDRA_DEFAULT_DC = 'datacenter1';
const BINARY_PREVIEW_BYTES = 24;

export function contactPoints(host: string): string[] {
  return host
    .split(',')
    .map((h) => h.trim())
    .filter(Boolean);
}

export function cassandraOptions(
  params: CassandraParams,
  keyspace?: string,
): cassandra.ClientOptions {
  return {
    contactPoints: contactPoints(params.host),
    localDataCenter: params.localDataCenter || CASSANDRA_DEFAULT_DC,
    protocolOptions: { port: params.port },
    ...(keyspace ? { keyspace } : {}),
    ...(params.user ? { credentials: { username: params.user, password: params.password } } : {}),
    socketOptions: {
      connectTimeout: params.connectTimeoutMs,
      readTimeout: 30_000,
    },
    ...(params.ssl.enabled
      ? {
          sslOptions: {
            rejectUnauthorized: params.ssl.rejectUnauthorized,
            ...(params.ssl.ca ? { ca: [params.ssl.ca] } : {}),
          },
        }
      : {}),
    // Metadata is read on demand from system_schema; no need to keep it in sync.
    isMetadataSyncEnabled: false,
    // Query results are never reused across requests.
    prepareOnAllHosts: false,
  };
}

export interface CassandraIdentity {
  serverVersion: string;
  authenticatedAs: string;
}

export async function cassandraIdentify(
  client: cassandra.Client,
  params: Pick<CassandraParams, 'user'>,
): Promise<CassandraIdentity> {
  const result = await client.execute('SELECT release_version, cluster_name FROM system.local');
  const row = result.first();
  return {
    serverVersion: `Cassandra ${String(row?.get('release_version') ?? '')}`.trim(),
    authenticatedAs: params.user || 'anonymous',
  };
}

export function toCassandraConnectionError(
  error: unknown,
  params: Pick<CassandraParams, 'host' | 'port' | 'user' | 'localDataCenter'>,
): AppError {
  const e = error as Error & { innerErrors?: Record<string, Error>; code?: number };
  const where = `${params.host}:${params.port}`;
  const inner = e.innerErrors ? Object.values(e.innerErrors) : [];
  const first = inner[0] as (Error & { code?: string }) | undefined;
  let message: string;
  if (
    e instanceof cassandra.errors.AuthenticationError ||
    first instanceof cassandra.errors.AuthenticationError
  ) {
    message = `Cassandra refused the user "${params.user}": ${(first ?? e).message}`;
  } else if (first?.code === 'ECONNREFUSED' || /ECONNREFUSED/.test(first?.message ?? '')) {
    message = `Nothing is listening on ${where}. Is Cassandra running, and is the CQL port (native_transport_port) right?`;
  } else if (/ENOTFOUND|EAI_AGAIN/.test(first?.message ?? e.message)) {
    message = `The host "${params.host}" could not be found.`;
  } else if (/local ?data ?center|localDataCenter/i.test(e.message)) {
    message = `${e.message} Set the data centre to the one this node reports (often "${CASSANDRA_DEFAULT_DC}").`;
  } else if (e instanceof cassandra.errors.NoHostAvailableError) {
    message = `No Cassandra node answered at ${where}${first ? `: ${first.message}` : '.'}`;
  } else if (
    e instanceof cassandra.errors.OperationTimedOutError ||
    /timed? ?out/i.test(e.message)
  ) {
    message = `${where} did not answer in time.`;
  } else {
    message = `Could not connect to Cassandra: ${e.message ?? String(error)}`;
  }
  return new AppError('DB_CONNECTION_FAILED', message, { cause: error });
}

export function toCassandraQueryError(error: unknown): AppError {
  if (error instanceof AppError) return error;
  const e = error as Error;
  if (e instanceof cassandra.errors.OperationTimedOutError) {
    return new AppError('QUERY_TIMEOUT', 'Cassandra did not answer in time.', { cause: error });
  }
  if (e instanceof cassandra.errors.NoHostAvailableError) {
    return new AppError('DB_CONNECTION_FAILED', 'No Cassandra node is reachable.', {
      cause: error,
    });
  }
  if (/Unauthorized|not have .* permission/i.test(e.message)) {
    return new AppError('FORBIDDEN', e.message, { cause: error });
  }
  return new AppError('DB_QUERY_FAILED', e.message ?? String(error), { cause: error });
}

/** `"name"` — CQL's identifier quoting (case-sensitive names). */
export function cqlQuote(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

const NUMERIC_TYPES = new Set([
  'bigint',
  'counter',
  'decimal',
  'double',
  'float',
  'int',
  'smallint',
  'tinyint',
  'varint',
]);

const TYPE_NAME_BY_CODE = new Map<number, string>(
  Object.entries(cassandra.types.dataTypes as unknown as Record<string, unknown>)
    .filter((entry): entry is [string, number] => typeof entry[1] === 'number')
    .map(([name, code]) => [code, name]),
);
// The protocol sends `text` columns with varchar's code; schemas say text.
TYPE_NAME_BY_CODE.set(cassandra.types.dataTypes.varchar, 'text');

/** The CQL name of a result column's type, e.g. `map<text, int>`. */
export function cqlTypeName(type: { code: number; info?: unknown } | undefined): string {
  if (!type) return 'unknown';
  const { dataTypes } = cassandra.types;
  const name = TYPE_NAME_BY_CODE.get(type.code) ?? '';
  switch (type.code) {
    case dataTypes.list:
    case dataTypes.set:
      return `${type.code === dataTypes.list ? 'list' : 'set'}<${cqlTypeName(type.info as never)}>`;
    case dataTypes.map: {
      const [k, v] = (type.info as [never, never]) ?? [];
      return `map<${cqlTypeName(k)}, ${cqlTypeName(v)}>`;
    }
    case dataTypes.tuple:
      return `tuple<${((type.info as never[]) ?? []).map((t) => cqlTypeName(t)).join(', ')}>`;
    case dataTypes.udt:
      return (type.info as { name?: string } | undefined)?.name ?? 'udt';
    case dataTypes.custom:
      return String(type.info ?? 'custom');
    default:
      return name || `type ${type.code}`;
  }
}

export function cassandraColumn(column: {
  name: string;
  type: { code: number; info?: unknown };
}): ResultColumn {
  const dataType = cqlTypeName(column.type);
  return { name: column.name, table: null, dataType, numeric: NUMERIC_TYPES.has(dataType) };
}

/** Plain JSON for collections and UDTs; driver value types (Long, Uuid, LocalDate…) as their text. */
function toPlain(value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'object') return typeof value === 'bigint' ? value.toString() : value;
  if (Buffer.isBuffer(value)) return `0x${value.toString('hex')}`;
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(toPlain);
  if (value instanceof Map)
    return Object.fromEntries([...value].map(([k, v]) => [String(toPlain(k)), toPlain(v)]));
  if (value instanceof cassandra.types.Tuple) return value.values().map(toPlain);
  const proto = Object.getPrototypeOf(value);
  if (proto === Object.prototype || proto === null) {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, toPlain(v)]),
    );
  }
  return String(value);
}

export function cassandraCell(value: unknown): Cell {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean')
    return value;
  if (typeof value === 'bigint') return value.toString();
  if (Buffer.isBuffer(value)) {
    return { binary: value.subarray(0, BINARY_PREVIEW_BYTES).toString('hex'), bytes: value.length };
  }
  if (value instanceof Date) return value.toISOString();
  const plain = toPlain(value);
  return typeof plain === 'string' ? plain : JSON.stringify(plain);
}

/** A page of a result, as columns and rows of cells. */
export function cassandraRows(result: cassandra.types.ResultSet): {
  columns: ResultColumn[];
  rows: Cell[][];
} {
  const columns = (result.columns ?? []).map(cassandraColumn);
  const rows = (result.rows ?? []).map((row) => columns.map((c) => cassandraCell(row.get(c.name))));
  return { columns, rows };
}

const INTEGER_TEXT = /^[+-]?\d+$/;
const DECIMAL_TEXT = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;
const BLOB_TEXT = /^0x(?:[0-9a-fA-F]{2})*$/;

/**
 * A typed value for a bound parameter of a native CQL type, from what the user
 * typed (text) or sent (number, boolean). The Data Explorer's partition lookup and
 * the visual query builder both bind through this. Throws BAD_REQUEST naming the
 * column when the value does not fit the type.
 */
export function toCqlValue(type: string, raw: string | number | boolean, label: string): unknown {
  const { types } = cassandra;
  const text = typeof raw === 'string' ? raw.trim() : String(raw);
  const need = (ok: boolean, what: string) => {
    if (!ok) throw new Error(what);
  };
  try {
    switch (type) {
      case 'int':
      case 'smallint':
      case 'tinyint': {
        need(INTEGER_TEXT.test(text), 'not a whole number');
        const n = Number(text);
        const max = type === 'int' ? 2 ** 31 : type === 'smallint' ? 2 ** 15 : 2 ** 7;
        need(n >= -max && n < max, 'out of range');
        return n;
      }
      case 'float':
      case 'double': {
        const n = Number(text);
        need(text !== '' && Number.isFinite(n), 'not a number');
        return n;
      }
      case 'bigint':
      case 'counter':
        need(INTEGER_TEXT.test(text), 'not a whole number');
        return types.Long.fromString(text.replace(/^\+/, ''));
      case 'varint':
        need(INTEGER_TEXT.test(text), 'not a whole number');
        return types.Integer.fromString(text.replace(/^\+/, ''));
      case 'decimal':
        need(DECIMAL_TEXT.test(text), 'not a number');
        return types.BigDecimal.fromString(text);
      case 'uuid':
        return types.Uuid.fromString(text);
      case 'timeuuid':
        return types.TimeUuid.fromString(text);
      case 'boolean':
        need(/^(true|false)$/i.test(text), 'not true or false');
        return text.toLowerCase() === 'true';
      case 'date':
        return types.LocalDate.fromString(text);
      case 'time':
        return types.LocalTime.fromString(text);
      case 'timestamp': {
        const d = typeof raw === 'number' ? new Date(raw) : new Date(text);
        need(!Number.isNaN(d.getTime()), 'not a date and time');
        return d;
      }
      case 'inet':
        return types.InetAddress.fromString(text);
      case 'blob':
        need(BLOB_TEXT.test(text), 'write bytes as 0x followed by hex digits');
        return Buffer.from(text.slice(2), 'hex');
      case 'duration':
        return types.Duration.fromString(text);
      case 'text':
      case 'varchar':
      case 'ascii':
        // Text is compared exactly as typed, spaces included.
        if (type === 'ascii') need(/^[\x00-\x7f]*$/.test(String(raw)), 'not ASCII');
        return String(raw);
      default:
        throw new Error('values of this type cannot be typed here');
    }
  } catch (error) {
    throw new AppError(
      'BAD_REQUEST',
      `${label}: “${String(raw)}” is not a valid ${type} (${(error as Error).message}).`,
    );
  }
}

/** `'it''s'`: a CQL string literal. */
export const cqlString = (text: string): string => `'${text.replace(/'/g, "''")}'`;

/**
 * The CQL literal of a value already converted by {@link toCqlValue}, for showing a
 * statement with its values inline (and pasting it into cqlsh): strings and dates
 * quoted with '' doubling, blobs as 0x…, uuids, numbers and booleans bare.
 */
export function cqlLiteral(type: string, value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (Buffer.isBuffer(value)) return `0x${value.toString('hex')}`;
  if (value instanceof Date) return cqlString(value.toISOString());
  switch (type) {
    case 'int':
    case 'smallint':
    case 'tinyint':
    case 'float':
    case 'double':
    case 'bigint':
    case 'counter':
    case 'varint':
    case 'decimal':
    case 'boolean':
    case 'uuid':
    case 'timeuuid':
    case 'duration':
      return String(value);
    default:
      return cqlString(String(value));
  }
}
