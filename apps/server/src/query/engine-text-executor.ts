import type { Cell, ResultColumn } from '@jarvis/shared';
import { cassandraRows, cqlQuote, toCassandraQueryError } from '../db/cassandra.js';
import { chQuote, chString, clickhouseRows, toClickHouseQueryError } from '../db/clickhouse.js';
import {
  consoleRequestReads,
  consoleRows,
  elasticRequest,
  esqlRows,
  parseConsoleRequest,
  toElasticQueryError,
} from '../db/elasticsearch.js';
import type { ConnectionManager } from '../db/connection-manager.js';
import { pgCell, pgColumn, pgRun, toPgQueryError } from '../db/postgres.js';
import { AppError } from '../errors/app-error.js';
import type { Logger } from '../lib/logger.js';
import { DEFAULT_QUERY_TIMEOUT_MS, type TextExecutionResult } from './executor.js';

interface Running {
  connectionId: string;
  pid: number | null;
  cancelled: boolean;
  /** Rejects the waiting request (Cassandra has no server-side cancel). */
  abort?: () => void;
  /** ClickHouse: the query id to KILL on cancel. */
  clickhouseQueryId?: string;
}

export interface TextRunInput {
  executionId: string;
  connectionId: string;
  /** PostgreSQL schema or Cassandra keyspace. */
  database: string;
  sql: string;
  readOnly: boolean;
  maxRows: number;
  /** The statement only reads (decides whether PostgreSQL reads it through a cursor). */
  reads: boolean;
}

/**
 * Typed statements for PostgreSQL, Cassandra, ClickHouse and Elasticsearch, with the same contract as
 * {@link QueryExecutor.executeText}: one statement, a time limit, a row cap, and
 * cancellation by execution id.
 */
export class EngineTextExecutor {
  private readonly running = new Map<string, Running>();

  constructor(
    private readonly manager: ConnectionManager,
    private readonly logger: Logger,
    private readonly timeoutMs: number = DEFAULT_QUERY_TIMEOUT_MS,
  ) {}

  has(executionId: string): boolean {
    return this.running.has(executionId);
  }

  async executeText(input: TextRunInput): Promise<TextExecutionResult> {
    if (this.running.has(input.executionId)) {
      throw new AppError('CONFLICT', 'This query is already running');
    }
    const state: Running = { connectionId: input.connectionId, pid: null, cancelled: false };
    this.running.set(input.executionId, state);
    const started = performance.now();
    const elapsed = () => Math.round(performance.now() - started);
    try {
      switch (this.manager.engine(input.connectionId)) {
        case 'cassandra':
          return { ...(await this.runCassandra(input, state)), durationMs: elapsed() };
        case 'clickhouse':
          return { ...(await this.runClickHouse(input, state)), durationMs: elapsed() };
        case 'elasticsearch':
          return { ...(await this.runElastic(input, state)), durationMs: elapsed() };
        default:
          return { ...(await this.runPg(input, state)), durationMs: elapsed() };
      }
    } finally {
      this.running.delete(input.executionId);
    }
  }

  private async runPg(input: TextRunInput, state: Running) {
    const pool = this.manager.getPg(input.connectionId);
    try {
      const result = await pgRun(pool, input.sql, {
        schema: input.database,
        timeoutMs: this.timeoutMs,
        readOnly: input.readOnly,
        // One more than shown tells "exactly maxRows" from "more were there".
        fetchRows: input.reads ? input.maxRows + 1 : undefined,
        onBackend: (pid) => {
          state.pid = pid;
        },
      });
      if (state.cancelled) throw cancelledError();
      if (result.fields.length > 0) {
        const columns: ResultColumn[] = result.fields.map(pgColumn);
        const all = result.rows as unknown[][];
        const rows: Cell[][] = all.slice(0, input.maxRows).map((row) => row.map(pgCell));
        return {
          kind: 'rows' as const,
          columns,
          rows,
          truncated: all.length > input.maxRows,
          resultSets: 1,
        };
      }
      return {
        kind: 'ok' as const,
        affectedRows: result.rowCount ?? 0,
        changedRows: null,
        insertId: null,
        warningCount: 0,
        info: [result.command, result.rowCount ?? ''].filter((p) => p !== '').join(' '),
      };
    } catch (error) {
      if (state.cancelled) throw cancelledError();
      const mapped = toPgQueryError(error);
      if (mapped.code === 'QUERY_TIMEOUT') throw this.timeoutError();
      throw mapped;
    }
  }

  private async runCassandra(input: TextRunInput, state: Running) {
    const client = this.manager.getCassandra(input.connectionId);
    try {
      // The driver applies USE to every pooled session of this client.
      if (client.keyspace !== input.database)
        await client.execute(`USE ${cqlQuote(input.database)}`);
      const run = client.execute(input.sql, [], {
        fetchSize: input.maxRows,
        readTimeout: this.timeoutMs,
        prepare: false,
      });
      const aborted = new Promise<never>((_, reject) => {
        state.abort = () => reject(cancelledError());
      });
      aborted.catch(() => undefined);
      const result = await Promise.race([run, aborted]);
      if (state.cancelled) throw cancelledError();
      if (result.columns && result.columns.length > 0) {
        const { columns, rows } = cassandraRows(result);
        return {
          kind: 'rows' as const,
          columns,
          rows,
          truncated: Boolean(result.pageState),
          resultSets: 1,
        };
      }
      return {
        kind: 'ok' as const,
        affectedRows: 0,
        changedRows: null,
        insertId: null,
        warningCount: result.info?.warnings?.length ?? 0,
        info: (result.info?.warnings ?? []).join(' '),
      };
    } catch (error) {
      if (state.cancelled) throw cancelledError();
      const mapped = toCassandraQueryError(error);
      if (mapped.code === 'QUERY_TIMEOUT') throw this.timeoutError();
      throw mapped;
    }
  }

  /**
   * ClickHouse over HTTP is stateless: each run gets its own session, `USE`s the chosen
   * database and runs the statement there. Rows are read as a stream and the stream is
   * closed after `maxRows + 1`, so no setting has to be changed (accounts with
   * readonly=1 refuse that).
   */
  private async runClickHouse(input: TextRunInput, state: Running) {
    const client = this.manager.getClickHouse(input.connectionId);
    const controller = new AbortController();
    state.abort = () => controller.abort();
    state.clickhouseQueryId = input.executionId;
    const session = { session_id: input.executionId, abort_signal: controller.signal };
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    let timedOut = false;
    timer.unref?.();
    const onTimeout = () => {
      timedOut = true;
    };
    controller.signal.addEventListener('abort', onTimeout, { once: true });
    try {
      await client.command({ query: `USE ${chQuote(input.database)}`, ...session });
      if (!input.reads) {
        const result = await client.command({
          query: input.sql,
          query_id: input.executionId,
          ...session,
        });
        const written = Number(result.summary?.written_rows ?? 0);
        return {
          kind: 'ok' as const,
          affectedRows: Number.isFinite(written) ? written : 0,
          changedRows: null,
          insertId: null,
          warningCount: 0,
          info: written ? `${written} row(s) written` : 'Done',
        };
      }
      const result = await client.query({
        query: input.sql,
        format: 'JSONCompactEachRowWithNamesAndTypes',
        query_id: input.executionId,
        ...session,
      });
      const data: unknown[][] = [];
      const limit = input.maxRows + 3; // names, types, rows, one more to tell "truncated".
      const stream = result.stream();
      try {
        outer: for await (const batch of stream) {
          for (const row of batch as { json: () => unknown }[]) {
            data.push(row.json() as unknown[]);
            if (data.length >= limit) break outer;
          }
        }
      } finally {
        result.close();
      }
      if (state.cancelled) throw cancelledError();
      const { columns, rows } = clickhouseRows(data);
      return {
        kind: 'rows' as const,
        columns,
        rows: rows.slice(0, input.maxRows),
        truncated: rows.length > input.maxRows,
        resultSets: 1,
      };
    } catch (error) {
      if (state.cancelled) throw cancelledError();
      if (timedOut) throw this.timeoutError();
      throw toClickHouseQueryError(error);
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Elasticsearch: a Kibana-console request (`GET /index/_search` plus a JSON body),
   * or else an ES|QL query.
   */
  private async runElastic(input: TextRunInput, state: Running) {
    const client = this.manager.getElastic(input.connectionId);
    const controller = new AbortController();
    state.abort = () => controller.abort();
    const options = { signal: controller.signal, timeoutMs: this.timeoutMs };
    try {
      const request = parseConsoleRequest(input.sql);
      if (request) {
        if (input.readOnly && !consoleRequestReads(request)) {
          throw new AppError(
            'READ_ONLY',
            `This connection is read-only, so ${request.method} ${request.path} is not allowed.`,
          );
        }
        const response = await elasticRequest(
          client,
          request.method,
          request.path,
          request.body,
          options,
        );
        if (state.cancelled) throw cancelledError();
        if (!consoleRequestReads(request)) {
          const r = response as {
            result?: string;
            acknowledged?: boolean;
            errors?: boolean;
            items?: unknown[];
          };
          return {
            kind: 'ok' as const,
            affectedRows: Array.isArray(r?.items) ? r.items.length : 0,
            changedRows: null,
            insertId: null,
            warningCount: r?.errors ? 1 : 0,
            info: JSON.stringify(response).slice(0, 2000),
          };
        }
        const { columns, rows } = consoleRows(response);
        return {
          kind: 'rows' as const,
          columns,
          rows: rows.slice(0, input.maxRows),
          truncated: rows.length > input.maxRows,
          resultSets: 1,
        };
      }
      const response = await elasticRequest<{
        columns?: { name: string; type: string }[];
        values?: unknown[][];
      }>(
        client,
        'POST',
        '/_query',
        { query: input.sql },
        { ...options, querystring: { format: 'json' } },
      );
      if (state.cancelled) throw cancelledError();
      const { columns, rows } = esqlRows(response);
      return {
        kind: 'rows' as const,
        columns,
        rows: rows.slice(0, input.maxRows),
        truncated: rows.length > input.maxRows,
        resultSets: 1,
      };
    } catch (error) {
      if (state.cancelled) throw cancelledError();
      const mapped = toElasticQueryError(error);
      if (mapped.code === 'QUERY_TIMEOUT') throw this.timeoutError();
      throw mapped;
    }
  }

  /**
   * A compiled ClickHouse SELECT (Browse pages, counts, the visual builder), with its
   * values already inlined. Read-only and cancellable like typed statements.
   */
  async executeClickHouseSelect(input: {
    executionId: string;
    connectionId: string;
    database: string;
    sql: string;
  }): Promise<{ columns: ResultColumn[]; rows: Cell[][]; durationMs: number }> {
    if (this.running.has(input.executionId)) {
      throw new AppError('CONFLICT', 'This query is already running');
    }
    const state: Running = { connectionId: input.connectionId, pid: null, cancelled: false };
    this.running.set(input.executionId, state);
    const started = performance.now();
    try {
      const result = await this.runClickHouse(
        { ...input, readOnly: true, reads: true, maxRows: 100_000 },
        state,
      );
      if (result.kind !== 'rows') throw new Error('Expected rows');
      return {
        columns: result.columns,
        rows: result.rows,
        durationMs: Math.round(performance.now() - started),
      };
    } finally {
      this.running.delete(input.executionId);
    }
  }

  /** Runs a raw Elasticsearch request as a cancellable execution (Discover pages). */
  async executeElastic<T>(input: {
    executionId: string;
    connectionId: string;
    method: string;
    path: string;
    body?: unknown;
  }): Promise<{ response: T; durationMs: number }> {
    if (this.running.has(input.executionId)) {
      throw new AppError('CONFLICT', 'This query is already running');
    }
    const state: Running = { connectionId: input.connectionId, pid: null, cancelled: false };
    this.running.set(input.executionId, state);
    const controller = new AbortController();
    state.abort = () => controller.abort();
    const started = performance.now();
    try {
      const response = await elasticRequest<T>(
        this.manager.getElastic(input.connectionId),
        input.method,
        input.path,
        input.body,
        { signal: controller.signal, timeoutMs: this.timeoutMs },
      );
      return { response, durationMs: Math.round(performance.now() - started) };
    } catch (error) {
      if (state.cancelled) throw cancelledError();
      const mapped = toElasticQueryError(error);
      if (mapped.code === 'QUERY_TIMEOUT') throw this.timeoutError();
      throw mapped;
    } finally {
      this.running.delete(input.executionId);
    }
  }

  /**
   * A compiled, parameterised PostgreSQL SELECT (Data Explorer pages, counts), read-only
   * and cancellable like typed statements.
   */
  async executePgSelect(input: {
    executionId: string;
    connectionId: string;
    database: string;
    sql: string;
    params: unknown[];
  }): Promise<{ columns: ResultColumn[]; rows: Cell[][]; durationMs: number }> {
    if (this.running.has(input.executionId)) {
      throw new AppError('CONFLICT', 'This query is already running');
    }
    const state: Running = { connectionId: input.connectionId, pid: null, cancelled: false };
    this.running.set(input.executionId, state);
    const started = performance.now();
    try {
      const result = await pgRun(this.manager.getPg(input.connectionId), input.sql, {
        schema: input.database,
        timeoutMs: this.timeoutMs,
        readOnly: true,
        values: input.params,
        onBackend: (pid) => {
          state.pid = pid;
          // Cancelled before the statement started: there is nothing to cancel on the
          // server yet, so do not start it (the transaction is rolled back).
          if (state.cancelled) throw cancelledError();
        },
      });
      if (state.cancelled) throw cancelledError();
      return {
        columns: result.fields.map(pgColumn),
        rows: (result.rows as unknown[][]).map((row) => row.map(pgCell)),
        durationMs: Math.round(performance.now() - started),
      };
    } catch (error) {
      if (state.cancelled) throw cancelledError();
      const mapped = toPgQueryError(error);
      if (mapped.code === 'QUERY_TIMEOUT') throw this.timeoutError();
      throw mapped;
    } finally {
      this.running.delete(input.executionId);
    }
  }

  /**
   * A compiled CQL SELECT from the visual builder: prepared, with typed bound values,
   * one page of `pageSize` rows from `pageState`. Same time limit and cancellation as
   * typed statements (cancel rejects the waiting request; Cassandra has no server-side
   * cancel, and a read finishes or times out on its own).
   */
  async executeCassandraSelect(input: {
    executionId: string;
    connectionId: string;
    cql: string;
    values: unknown[];
    pageSize: number;
    pageState?: string;
  }): Promise<{
    columns: ResultColumn[];
    rows: Cell[][];
    pageState: string | null;
    durationMs: number;
  }> {
    if (this.running.has(input.executionId)) {
      throw new AppError('CONFLICT', 'This query is already running');
    }
    const state: Running = { connectionId: input.connectionId, pid: null, cancelled: false };
    this.running.set(input.executionId, state);
    const started = performance.now();
    try {
      const client = this.manager.getCassandra(input.connectionId);
      const aborted = new Promise<never>((_, reject) => {
        state.abort = () => reject(cancelledError());
      });
      aborted.catch(() => undefined);
      const run = client.execute(input.cql, input.values, {
        prepare: true,
        fetchSize: input.pageSize,
        pageState: input.pageState || undefined,
        readTimeout: this.timeoutMs,
      });
      // Settles later if cancelled; nothing waits for it then.
      run.catch(() => undefined);
      const result = await Promise.race([run, aborted]);
      if (state.cancelled) throw cancelledError();
      const { columns, rows } = cassandraRows(result);
      return {
        columns,
        rows,
        pageState: result.pageState ?? null,
        durationMs: Math.round(performance.now() - started),
      };
    } catch (error) {
      if (state.cancelled) throw cancelledError();
      const mapped = toCassandraQueryError(error);
      if (mapped.code === 'QUERY_TIMEOUT') throw this.timeoutError();
      throw mapped;
    } finally {
      this.running.delete(input.executionId);
    }
  }

  /** Requests cancellation. Returns false when the statement is not (or no longer) running. */
  async cancel(executionId: string): Promise<boolean> {
    const state = this.running.get(executionId);
    if (!state) return false;
    state.cancelled = true;
    state.abort?.();
    if (state.clickhouseQueryId) {
      // Closing the HTTP request does not always stop the query on the server.
      await this.manager
        .getClickHouse(state.connectionId)
        .command({
          query: `KILL QUERY WHERE query_id = ${chString(state.clickhouseQueryId)} ASYNC`,
        })
        .catch((error: unknown) =>
          this.logger.warn('Could not kill query', { executionId, error }),
        );
    }
    if (state.pid !== null && Number.isSafeInteger(state.pid)) {
      try {
        // The pid comes from the driver, never from the request; it is bound as a value anyway.
        await this.manager
          .getPg(state.connectionId)
          .query('SELECT pg_cancel_backend($1)', [state.pid]);
      } catch (error) {
        this.logger.warn('Could not cancel query', { executionId, error });
      }
    }
    return true;
  }

  private timeoutError(): AppError {
    return new AppError(
      'QUERY_TIMEOUT',
      `The statement was stopped after ${Math.round(this.timeoutMs / 1000)} seconds. Add filters or a smaller limit to make it faster.`,
    );
  }
}

function cancelledError(): AppError {
  return new AppError('QUERY_CANCELLED', 'The query was cancelled.');
}
