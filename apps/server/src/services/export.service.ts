import { randomBytes } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { Readable, Transform } from 'node:stream';
import type { Response } from 'express';
import type { FieldPacket, PoolConnection } from 'mysql2/promise';
import {
  API_PREFIX,
  getEngine,
  EXPORT_MAX_ROWS,
  type ExportFormat,
  type ExportRequest,
  type ExportTicket,
  type QuerySpec,
  type TableInfo,
} from '@jarvis/shared';
import type { ConnectionManager } from '../db/connection-manager.js';
import {
  PG_JSON_TYPES,
  pgLiteral,
  pgOpenCursor,
  pgQuote,
  toPgQueryError,
  type PgCursor,
} from '../db/postgres.js';
import { toQueryError } from '../db/mysql-errors.js';
import { AppError } from '../errors/app-error.js';
import type { Logger } from '../lib/logger.js';
import { compileQuery } from '../query/compiler.js';
import { compilePgQuery } from '../query/pg-compiler.js';
import type { ConnectionService } from './connection.service.js';

const TICKET_TTL_MS = 60_000;
/** UTF-8 byte-order mark: lets Excel open the CSV as UTF-8. */
const BOM = String.fromCharCode(0xfeff);
/** Rows per FETCH from a PostgreSQL cursor. */
const PG_BATCH_ROWS = 500;

/** The parts of mysql2's callback-style command used here (it can stream rows). */
interface StreamingCommand {
  once(event: 'fields', listener: (fields: FieldPacket[]) => void): unknown;
  once(event: 'error', listener: (error: unknown) => void): unknown;
  stream(options: { highWaterMark: number }): Readable;
}

/** The callback-style connection behind a promise PoolConnection. */
function coreConnection(connection: PoolConnection) {
  return (
    connection as unknown as {
      connection: {
        execute: (o: { sql: string; rowsAsArray: boolean }, v: unknown[]) => StreamingCommand;
      };
    }
  ).connection;
}

interface Ticket {
  connectionId: string;
  sql: string;
  params: unknown[];
  format: ExportFormat;
  fileName: string;
  expiresAt: number;
  engine: 'mysql' | 'postgres';
  /** The schema a PostgreSQL export reads (its search path). */
  database: string;
  /** For SQL exports: where the INSERTs go and which result columns they carry. */
  insert?: SqlInsertTarget;
}

/** How a SQL export writes each row. */
export interface SqlInsertTarget {
  /** The schema-qualified, quoted table. */
  table: string;
  /** Per result column: its quoted name, or null to leave it out (generated columns). */
  columns: (string | null)[];
  /** An included GENERATED ALWAYS identity column needs OVERRIDING SYSTEM VALUE. */
  overriding: boolean;
}

/** A value as it goes into a file: binary as hex, JSON columns as JSON. */
function exportValue(value: unknown): string | number | boolean | null | object {
  if (value === null || value === undefined) return null;
  if (Buffer.isBuffer(value)) return value.toString('hex');
  if (typeof value === 'bigint') return value.toString();
  if (value instanceof Date) return value.toISOString();
  return value as string | number | boolean | object;
}

/** RFC 4180 field. NULL is an empty unquoted field; an empty string is `""`. */
export function csvField(value: unknown): string {
  const v = exportValue(value);
  if (v === null) return '';
  const text = typeof v === 'object' ? JSON.stringify(v) : String(v);
  return text === '' || /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/** ASCII fallback plus RFC 5987 UTF-8 name: table names can contain anything. */
export function contentDisposition(fileName: string, extension: string): string {
  const base =
    [...fileName]
      .map((ch) => (ch.charCodeAt(0) < 32 || '\\/:*?"<>|'.includes(ch) ? '_' : ch))
      .join('')
      .trim() || 'export';
  const ascii = base.replace(/[^\x20-\x7e]/g, '_').replaceAll('%', '_');
  return `attachment; filename="${ascii}.${extension}"; filename*=UTF-8''${encodeURIComponent(`${base}.${extension}`)}`;
}

/** One row as a PostgreSQL INSERT statement (generated columns left out). */
export function sqlInsert(target: SqlInsertTarget, row: unknown[]): string {
  const names: string[] = [];
  const values: string[] = [];
  target.columns.forEach((name, i) => {
    if (name === null) return;
    names.push(name);
    values.push(pgLiteral(row[i]));
  });
  if (names.length === 0) return `INSERT INTO ${target.table} DEFAULT VALUES;\n`;
  return `INSERT INTO ${target.table} (${names.join(', ')})${target.overriding ? ' OVERRIDING SYSTEM VALUE' : ''} VALUES (${values.join(', ')});\n`;
}

/**
 * Turns rows (arrays) into CSV, JSON or SQL text, written with stream backpressure.
 * `jsonColumns` marks columns that arrive as JSON text (PostgreSQL) to write as values.
 */
export function formatter(
  format: ExportFormat,
  columns: string[],
  options: { jsonColumns?: boolean[]; insert?: SqlInsertTarget; source?: string } = {},
): Transform {
  let first = true;
  const value = (row: unknown[], i: number) => {
    const v = row[i];
    if (options.jsonColumns?.[i] && typeof v === 'string') {
      try {
        return JSON.parse(v) as unknown;
      } catch {
        return v;
      }
    }
    return exportValue(v);
  };
  if (format === 'sql') {
    // Names may hold line breaks, which would end the comment: they become spaces.
    const source = [...(options.source ?? 'Rows')]
      .map((ch) => (/\p{Cc}|\u2028|\u2029/u.test(ch) ? ' ' : ch))
      .join('');
    const head = `-- ${source}, exported by STARK ${new Date().toISOString()}\nBEGIN;\n`;
    return new Transform({
      writableObjectMode: true,
      transform(row: unknown[], _encoding, done) {
        const chunk = `${first ? head : ''}${sqlInsert(options.insert!, row)}`;
        first = false;
        done(null, chunk);
      },
      flush(done) {
        done(null, `${first ? head : ''}COMMIT;\n`);
      },
    });
  }
  return new Transform({
    writableObjectMode: true,
    transform(row: unknown[], _encoding, done) {
      let chunk: string;
      if (format === 'csv') {
        chunk = `${first ? `${BOM}${columns.map(csvField).join(',')}\r\n` : ''}${row.map(csvField).join(',')}\r\n`;
      } else {
        const record = Object.fromEntries(columns.map((name, i) => [name, value(row, i)]));
        chunk = `${first ? '[\n' : ',\n'}${JSON.stringify(record)}`;
      }
      first = false;
      done(null, chunk);
    },
    flush(done) {
      if (format === 'csv') done(null, first ? `${BOM}${columns.map(csvField).join(',')}\r\n` : '');
      else done(null, first ? '[]\n' : '\n]\n');
    },
  });
}

/**
 * File exports of a QuerySpec. Preparing compiles and validates the spec and returns a
 * one-time URL; opening that URL streams every row from a server-side prepared
 * statement straight into the response, so neither the server nor the browser holds
 * the whole result.
 */
export class ExportService {
  private readonly tickets = new Map<string, Ticket>();
  /** Connections with an export streaming; one at a time keeps the pool usable. */
  private readonly active = new Set<string>();

  constructor(
    private readonly connections: ConnectionService,
    private readonly manager: ConnectionManager,
    private readonly logger: Logger,
    private readonly now: () => number = Date.now,
  ) {}

  async prepare(
    connectionId: string,
    database: string,
    request: ExportRequest,
  ): Promise<ExportTicket> {
    const engine = this.connections.engine(connectionId);
    if (engine !== 'mysql' && engine !== 'postgres') {
      throw new AppError(
        'BAD_REQUEST',
        `Exports are available for MySQL and PostgreSQL connections, not ${getEngine(engine).label} yet.`,
      );
    }
    if (request.format === 'sql' && engine !== 'postgres') {
      throw new AppError('BAD_REQUEST', 'SQL exports are available for PostgreSQL connections.');
    }
    const schema = await this.connections.cachedSchema(connectionId, database);
    // The server version gates window functions and WITH queries, as for a normal run.
    const serverVersion = this.connections.list().find((p) => p.id === connectionId)?.serverVersion;
    const options = {
      serverVersion,
      ...(request.scope === 'all' ? { limit: EXPORT_MAX_ROWS } : {}),
    };
    const compiled =
      engine === 'postgres'
        ? compilePgQuery(request.query, schema, options)
        : compileQuery(request.query, schema, options);
    const insert =
      request.format === 'sql' ? insertTarget(request.query, schema.tables, database) : undefined;
    this.prune();
    const token = randomBytes(24).toString('base64url');
    const expiresAt = this.now() + TICKET_TTL_MS;
    this.tickets.set(token, {
      connectionId,
      sql: compiled.sql,
      params: compiled.params,
      format: request.format,
      fileName: request.fileName,
      expiresAt,
      engine,
      database,
      ...(insert ? { insert } : {}),
    });
    return { url: `${API_PREFIX}/exports/${token}`, expiresAt: new Date(expiresAt).toISOString() };
  }

  /** Streams a prepared export. The ticket is used up whether or not the download completes. */
  async stream(token: string, res: Response): Promise<void> {
    const ticket = this.tickets.get(token);
    this.tickets.delete(token);
    if (!ticket || ticket.expiresAt < this.now()) {
      throw new AppError('NOT_FOUND', 'This download link has expired. Start the export again.');
    }
    if (this.active.has(ticket.connectionId)) {
      throw new AppError('CONFLICT', 'Another export from this connection is still running.');
    }
    if (ticket.engine === 'postgres') return this.streamPg(ticket, res);

    const pool = this.manager.getPool(ticket.connectionId);
    let connection: PoolConnection;
    try {
      connection = await pool.getConnection();
    } catch (error) {
      throw toQueryError(error);
    }
    this.active.add(ticket.connectionId);

    // The callback-style connection underneath supports streaming a prepared statement.
    const command = coreConnection(connection).execute(
      { sql: ticket.sql, rowsAsArray: true },
      ticket.params,
    );
    const fields = new Promise<string[]>((resolve, reject) => {
      command.once('fields', (list: FieldPacket[]) => resolve(list.map((f) => f.name)));
      command.once('error', reject);
    });
    // Attach the row stream at once: rows can arrive in the same tick as the column
    // definitions, and the stream buffers them (pausing the socket) until it is read.
    const rows = command.stream({ highWaterMark: 256 });
    rows.on('error', () => undefined); // reported through the pipeline below
    const columns = await fields.catch((error: unknown) => {
      this.active.delete(ticket.connectionId);
      connection.release();
      throw toQueryError(error);
    });

    const extension = ticket.format === 'csv' ? 'csv' : 'json';
    res.status(200);
    res.setHeader(
      'Content-Type',
      ticket.format === 'csv' ? 'text/csv; charset=utf-8' : 'application/json; charset=utf-8',
    );
    res.setHeader('Content-Disposition', contentDisposition(ticket.fileName, extension));
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');

    let completed = false;
    try {
      await pipeline(rows, formatter(ticket.format, columns), res);
      completed = true;
    } catch (error) {
      // Headers are sent, so the only honest signal left is an aborted download.
      if (!res.destroyed) res.destroy(error instanceof Error ? error : undefined);
      this.logger.warn('Export stopped', { connectionId: ticket.connectionId, error });
    } finally {
      this.active.delete(ticket.connectionId);
      if (completed) connection.release();
      else {
        // An unfinished result set leaves the connection unusable; stop the statement
        // and throw the connection away rather than return it to the pool.
        const threadId = connection.threadId;
        connection.destroy();
        if (Number.isSafeInteger(threadId)) {
          void pool.query(`KILL QUERY ${threadId}`).catch(() => undefined);
        }
      }
    }
  }

  /**
   * PostgreSQL: a server-side cursor in a read-only transaction, read in batches as the
   * response drains. The first batch is read before any header is sent, so an invalid
   * query is still an ordinary error response.
   */
  private async streamPg(ticket: Ticket, res: Response): Promise<void> {
    this.active.add(ticket.connectionId);
    let cursor: PgCursor;
    try {
      cursor = await pgOpenCursor(this.manager.getPg(ticket.connectionId), ticket.sql, {
        schema: ticket.database,
        values: ticket.params,
        batchRows: PG_BATCH_ROWS,
      });
    } catch (error) {
      this.active.delete(ticket.connectionId);
      throw toPgQueryError(error);
    }
    const columns = cursor.fields.map((f) => f.name);
    const jsonColumns = cursor.fields.map((f) => PG_JSON_TYPES.has(f.dataTypeID));
    let pending: unknown[][] | null = cursor.first;
    let ended = cursor.first.length < PG_BATCH_ROWS;
    const rows = new Readable({
      objectMode: true,
      read() {
        const push = (batch: unknown[][]) => {
          for (const row of batch) this.push(row);
          if (ended) this.push(null);
        };
        if (pending) {
          const batch = pending;
          pending = null;
          return push(batch);
        }
        if (ended) return void this.push(null);
        cursor.next().then(
          (batch) => {
            if (batch.length < PG_BATCH_ROWS) ended = true;
            push(batch);
          },
          (error: unknown) => this.destroy(toPgQueryError(error)),
        );
      },
    });

    const extension = ticket.format;
    res.status(200);
    res.setHeader(
      'Content-Type',
      ticket.format === 'csv'
        ? 'text/csv; charset=utf-8'
        : ticket.format === 'sql'
          ? 'application/sql; charset=utf-8'
          : 'application/json; charset=utf-8',
    );
    res.setHeader('Content-Disposition', contentDisposition(ticket.fileName, extension));
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');

    let completed = false;
    try {
      await pipeline(
        rows,
        formatter(ticket.format, columns, {
          jsonColumns,
          insert: ticket.insert,
          source: ticket.insert ? `Rows of ${ticket.insert.table}` : undefined,
        }),
        res,
      );
      completed = true;
    } catch (error) {
      if (!res.destroyed) res.destroy(error instanceof Error ? error : undefined);
      this.logger.warn('Export stopped', { connectionId: ticket.connectionId, error });
    } finally {
      this.active.delete(ticket.connectionId);
      // An unfinished cursor is cancelled and its session thrown away.
      await cursor.close(!completed);
    }
  }

  private prune() {
    const now = this.now();
    for (const [token, ticket] of this.tickets)
      if (ticket.expiresAt < now) this.tickets.delete(token);
  }
}

/**
 * What a SQL export inserts into: the spec's table, which must be a plain table read
 * column by column (no joins, grouping or combined queries), so every row maps back
 * onto it. Generated columns are left out (PostgreSQL computes them again).
 */
function insertTarget(spec: QuerySpec, tables: TableInfo[], database: string): SqlInsertTarget {
  const refuse = () =>
    new AppError(
      'BAD_REQUEST',
      'SQL exports need plain columns of one table: no joins, grouping, expressions or combined queries.',
    );
  if (spec.joins.length > 0 || spec.groupBy.length > 0 || spec.union?.length || spec.with?.length)
    throw refuse();
  const table = tables.find((t) => t.name === spec.from.table);
  if (!table) throw AppError.notFound(`No table named "${spec.from.table}" in ${database}`);
  if (table.type !== 'table') {
    throw new AppError('BAD_REQUEST', `${table.name} is a view; SQL exports are for tables.`);
  }
  const names =
    spec.select.length === 0
      ? table.columns.map((c) => c.name)
      : spec.select.map((item) => {
          if (item.kind !== 'column' || item.column.table !== spec.from.alias) throw refuse();
          return item.column.column;
        });
  let overriding = false;
  const columns = names.map((name) => {
    const column = table.columns.find((c) => c.name === name);
    if (!column) throw AppError.notFound(`${table.name} has no column "${name}".`);
    if (column.generated) return null;
    if (/GENERATED ALWAYS AS IDENTITY/.test(column.extra)) overriding = true;
    return pgQuote(column.name);
  });
  return { table: `${pgQuote(database)}.${pgQuote(table.name)}`, columns, overriding };
}
