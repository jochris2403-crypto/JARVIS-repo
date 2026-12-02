import type { Connection as CoreConnection } from 'mysql2';
import mysql, { type FieldPacket, type PoolConnection } from 'mysql2/promise';
import type { Cell, ResultColumn, Scalar } from '@jarvis/shared';
import type { ConnectionManager } from '../db/connection-manager.js';
import { toQueryError } from '../db/mysql-errors.js';
import { AppError } from '../errors/app-error.js';
import type { Logger } from '../lib/logger.js';

export const DEFAULT_QUERY_TIMEOUT_MS = 30_000;
/** How long after MySQL's own limit the server waits before killing the statement itself. */
const KILL_GRACE_MS = 1_000;
const BINARY_PREVIEW_BYTES = 24;

interface RunningQuery {
  connectionId: string;
  threadId: number;
  cancelled: boolean;
  timedOut: boolean;
}

export interface ExecutionResult {
  columns: ResultColumn[];
  rows: Cell[][];
  durationMs: number;
}

export type TextExecutionResult =
  | {
      kind: 'rows';
      columns: ResultColumn[];
      rows: Cell[][];
      truncated: boolean;
      resultSets: number;
      durationMs: number;
    }
  | {
      kind: 'ok';
      affectedRows: number;
      changedRows: number | null;
      insertId: number | string | null;
      warningCount: number;
      info: string;
      durationMs: number;
    };

type TextOutcome = TextExecutionResult extends infer T
  ? T extends unknown
    ? Omit<T, 'durationMs'>
    : never
  : never;

/** The driver's OK packet (ResultSetHeader). */
interface OkHeader {
  affectedRows?: number;
  changedRows?: number;
  insertId?: number | string;
  warningStatus?: number;
  info?: string;
}

const emptyRows = (): TextOutcome => ({
  kind: 'rows',
  columns: [],
  rows: [],
  truncated: false,
  resultSets: 0,
});

const TYPE_NAMES = new Map<number, string>(
  Object.entries(mysql.Types as unknown as Record<string, number>)
    .filter(([, code]) => typeof code === 'number')
    .map(([name, code]) => [code, name.toLowerCase()]),
);
const NUMERIC_TYPE_NAMES = new Set([
  'decimal',
  'newdecimal',
  'tiny',
  'short',
  'long',
  'longlong',
  'int24',
  'float',
  'double',
  'year',
]);

/** The driver's wire-protocol type names, translated to the SQL names people know. */
const SQL_TYPE_NAMES: Record<string, string> = {
  tiny: 'tinyint',
  short: 'smallint',
  int24: 'mediumint',
  long: 'int',
  longlong: 'bigint',
  newdecimal: 'decimal',
  var_string: 'varchar',
  varchar: 'varchar',
  string: 'char',
};
const BINARY_CHARSET = 63;

function toColumn(field: FieldPacket): ResultColumn {
  const packet = field as FieldPacket & { columnType?: number; characterSet?: number };
  const code = packet.columnType ?? field.type;
  const wireType = (code !== undefined && TYPE_NAMES.get(code)) || 'unknown';
  let dataType = SQL_TYPE_NAMES[wireType] ?? wireType;
  // TEXT and BLOB share wire types; the character set tells them apart.
  if (wireType.endsWith('blob'))
    dataType = packet.characterSet === BINARY_CHARSET ? 'blob' : 'text';
  return {
    name: field.name,
    // The alias used in the query; MySQL's `orgTable` is lower-cased on some platforms.
    table: field.table || null,
    dataType,
    numeric: NUMERIC_TYPE_NAMES.has(wireType),
  };
}

/** Converts a driver value into something JSON can carry without losing meaning. */
function toCell(value: unknown): Cell {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean')
    return value;
  if (typeof value === 'bigint') return value.toString();
  if (Buffer.isBuffer(value)) {
    return { binary: value.subarray(0, BINARY_PREVIEW_BYTES).toString('hex'), bytes: value.length };
  }
  if (value instanceof Date) return value.toISOString();
  // JSON columns arrive parsed; show them as the JSON text they are.
  return JSON.stringify(value);
}

/**
 * Runs SELECT statements produced by the query compiler, with a time limit and
 * cancellation.
 *
 * Each run takes a dedicated pooled connection so its MySQL thread id is known;
 * cancelling issues `KILL QUERY <thread>` from a second connection, which stops
 * the statement but keeps the session usable.
 */
export class QueryExecutor {
  private readonly running = new Map<string, RunningQuery>();

  constructor(
    private readonly manager: ConnectionManager,
    private readonly logger: Logger,
    private readonly timeoutMs: number = DEFAULT_QUERY_TIMEOUT_MS,
  ) {}

  async execute(input: {
    executionId: string;
    connectionId: string;
    sql: string;
    params: Scalar[];
  }): Promise<ExecutionResult> {
    if (this.running.has(input.executionId)) {
      throw new AppError('CONFLICT', 'This query is already running');
    }
    const pool = this.manager.getPool(input.connectionId);

    let connection: PoolConnection;
    try {
      connection = await pool.getConnection();
    } catch (error) {
      throw toQueryError(error);
    }

    const state: RunningQuery = {
      connectionId: input.connectionId,
      threadId: connection.threadId,
      cancelled: false,
      timedOut: false,
    };
    this.running.set(input.executionId, state);

    // First line of defence: MySQL aborts the SELECT itself. The timer below is the
    // fallback for servers that ignore the hint (it is a comment to MariaDB).
    const sql = input.sql.replace(
      /^SELECT\b/,
      `SELECT /*+ MAX_EXECUTION_TIME(${this.timeoutMs}) */`,
    );
    const timer = setTimeout(() => {
      state.timedOut = true;
      void this.kill(input.executionId, state);
    }, this.timeoutMs + KILL_GRACE_MS);

    const started = performance.now();
    try {
      // execute() uses a server-side prepared statement: values travel separately from the SQL text.
      const [rows, fields] = await connection.execute({ sql, rowsAsArray: true }, input.params);
      // A killed statement can still "succeed" (e.g. an interrupted SLEEP); honour the request anyway.
      if (state.cancelled) throw cancelledError();
      if (state.timedOut) throw this.timeoutError();
      return {
        columns: fields.map(toColumn),
        rows: (rows as unknown[][]).map((row) => row.map(toCell)),
        durationMs: Math.round(performance.now() - started),
      };
    } catch (error) {
      if (error instanceof AppError) throw error;
      if (state.cancelled) throw cancelledError();
      const code = (error as { code?: string }).code;
      if (state.timedOut || code === 'ER_QUERY_TIMEOUT') throw this.timeoutError();
      throw toQueryError(error);
    } finally {
      clearTimeout(timer);
      // Remove before releasing, so a late cancel can never hit this connection's next statement.
      this.running.delete(input.executionId);
      connection.release();
    }
  }

  /**
   * Runs one statement typed by the user, as text (not a prepared statement, which
   * MySQL refuses for many statement types).
   *
   * The statement gets a connection of its own that is destroyed afterwards, never
   * returned to the pool, so nothing it does to the session (variables, temporary
   * tables, an unfinished transaction) can leak into later queries. With `readOnly`
   * the session is made READ ONLY first, so MySQL itself refuses any write.
   * Rows are streamed and reading stops after `maxRows`.
   */
  async executeText(input: {
    executionId: string;
    connectionId: string;
    database: string;
    sql: string;
    readOnly: boolean;
    maxRows: number;
  }): Promise<TextExecutionResult> {
    if (this.running.has(input.executionId)) {
      throw new AppError('CONFLICT', 'This query is already running');
    }
    const pool = this.manager.getPool(input.connectionId);
    let connection: PoolConnection;
    try {
      connection = await pool.getConnection();
    } catch (error) {
      throw toQueryError(error);
    }
    const state: RunningQuery = {
      connectionId: input.connectionId,
      threadId: connection.threadId,
      cancelled: false,
      timedOut: false,
    };

    try {
      await connection.query(`USE ${mysql.escapeId(input.database)}`);
      if (input.readOnly) await connection.query('SET SESSION TRANSACTION READ ONLY');
      // MySQL stops long SELECTs itself; the timer below covers every other statement.
      await connection.query(`SET SESSION max_execution_time = ${Math.floor(this.timeoutMs)}`);
    } catch (error) {
      connection.destroy();
      throw toQueryError(error);
    }

    this.running.set(input.executionId, state);
    const timer = setTimeout(() => {
      state.timedOut = true;
      void this.kill(input.executionId, state);
    }, this.timeoutMs + KILL_GRACE_MS);

    const started = performance.now();
    try {
      const outcome = await this.stream(connection, input.sql, input.maxRows, () =>
        this.kill(input.executionId, state),
      );
      if (state.cancelled) throw cancelledError();
      if (state.timedOut) throw this.timeoutError();
      if (outcome.error) throw outcome.error;
      return { ...outcome.result, durationMs: Math.round(performance.now() - started) };
    } catch (error) {
      if (error instanceof AppError) throw error;
      if (state.cancelled) throw cancelledError();
      const code = (error as { code?: string }).code;
      if (state.timedOut || code === 'ER_QUERY_TIMEOUT') throw this.timeoutError();
      throw toQueryError(error);
    } finally {
      clearTimeout(timer);
      this.running.delete(input.executionId);
      connection.destroy();
    }
  }

  /** Reads the first result set, or the OK packet of a statement that returns none. */
  private stream(
    connection: PoolConnection,
    sql: string,
    maxRows: number,
    stopServer: () => Promise<void>,
  ): Promise<{ result: TextOutcome; error?: unknown }> {
    return new Promise((resolve) => {
      let columns: ResultColumn[] | null = null;
      const rows: Cell[][] = [];
      let truncated = false;
      let resultSets = 0;
      let header: OkHeader | null = null;
      let failure: unknown;

      // The callback-style driver object streams rows as they arrive.
      const query = (connection.connection as unknown as CoreConnection).query({
        sql,
        rowsAsArray: true,
      });
      query.on('fields', (fields: FieldPacket[] | undefined) => {
        if (!Array.isArray(fields)) return;
        resultSets++;
        if (resultSets === 1) columns = fields.map(toColumn);
      });
      query.on('result', (row: unknown, index: number | undefined) => {
        if (Array.isArray(row)) {
          if (resultSets !== 1 || (index ?? 0) !== 0) return;
          if (rows.length < maxRows) rows.push(row.map(toCell));
          else if (!truncated) {
            truncated = true;
            // Enough rows: stop MySQL producing the rest.
            void stopServer();
          }
        } else if (row && typeof row === 'object' && 'affectedRows' in row) {
          header ??= row as OkHeader;
        }
      });
      query.on('error', (error: unknown) => {
        const code = (error as { code?: string }).code;
        // The interruption we caused after reaching the row limit is not a failure.
        if (truncated && code === 'ER_QUERY_INTERRUPTED') return;
        failure ??= error;
      });
      query.on('end', () => {
        if (failure) {
          resolve({ result: emptyRows(), error: failure });
        } else if (columns) {
          resolve({
            result: { kind: 'rows', columns, rows, truncated, resultSets: Math.max(resultSets, 1) },
          });
        } else {
          const h: OkHeader = header ?? { affectedRows: 0 };
          resolve({
            result: {
              kind: 'ok',
              affectedRows: h.affectedRows ?? 0,
              changedRows:
                typeof h.changedRows === 'number' && /Changed:/.test(h.info ?? '')
                  ? h.changedRows
                  : null,
              insertId: h.insertId ? h.insertId : null,
              warningCount: h.warningStatus ?? 0,
              info: h.info ?? '',
            },
          });
        }
      });
    });
  }

  /** Requests cancellation. Returns false when the query is not (or no longer) running. */
  async cancel(executionId: string): Promise<boolean> {
    const state = this.running.get(executionId);
    if (!state) return false;
    state.cancelled = true;
    await this.kill(executionId, state);
    return true;
  }

  private async kill(executionId: string, state: RunningQuery): Promise<void> {
    if (this.running.get(executionId) !== state || !Number.isSafeInteger(state.threadId)) return;
    try {
      // The thread id is an integer from the driver, never user input.
      await this.manager.getPool(state.connectionId).query(`KILL QUERY ${state.threadId}`);
    } catch (error) {
      this.logger.warn('Could not cancel query', { executionId, error });
    }
  }

  private timeoutError(): AppError {
    return new AppError(
      'QUERY_TIMEOUT',
      `The query was stopped after ${Math.round(this.timeoutMs / 1000)} seconds. Add filters or a smaller limit to make it faster.`,
    );
  }
}

function cancelledError(): AppError {
  return new AppError('QUERY_CANCELLED', 'The query was cancelled.');
}
