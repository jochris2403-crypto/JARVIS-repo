import { randomBytes } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { Transform, type Readable } from 'node:stream';
import type { Response } from 'express';
import type { FieldPacket, PoolConnection } from 'mysql2/promise';
import {
  API_PREFIX,
  EXPORT_MAX_ROWS,
  type ExportFormat,
  type ExportRequest,
  type ExportTicket,
} from '@jarvis/shared';
import type { ConnectionManager } from '../db/connection-manager.js';
import { toQueryError } from '../db/mysql-errors.js';
import { AppError } from '../errors/app-error.js';
import type { Logger } from '../lib/logger.js';
import { compileQuery } from '../query/compiler.js';
import type { ConnectionService } from './connection.service.js';

const TICKET_TTL_MS = 60_000;
/** UTF-8 byte-order mark: lets Excel open the CSV as UTF-8. */
const BOM = String.fromCharCode(0xfeff);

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

/** Turns rows (arrays) into CSV or JSON text, written with stream backpressure. */
function formatter(format: ExportFormat, columns: string[]): Transform {
  let first = true;
  return new Transform({
    writableObjectMode: true,
    transform(row: unknown[], _encoding, done) {
      let chunk: string;
      if (format === 'csv') {
        chunk = `${first ? `${BOM}${columns.map(csvField).join(',')}\r\n` : ''}${row.map(csvField).join(',')}\r\n`;
      } else {
        const record = Object.fromEntries(columns.map((name, i) => [name, exportValue(row[i])]));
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
    const schema = await this.connections.cachedSchema(connectionId, database);
    // The server version gates window functions and WITH queries, as for a normal run.
    const serverVersion = this.connections.list().find((p) => p.id === connectionId)?.serverVersion;
    const compiled = compileQuery(request.query, schema, {
      serverVersion,
      ...(request.scope === 'all' ? { limit: EXPORT_MAX_ROWS } : {}),
    });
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

  private prune() {
    const now = this.now();
    for (const [token, ticket] of this.tickets)
      if (ticket.expiresAt < now) this.tickets.delete(token);
  }
}
