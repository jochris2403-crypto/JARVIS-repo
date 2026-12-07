import { randomUUID } from 'node:crypto';
import type { RowDataPacket } from 'mysql2/promise';
import type {
  DatabaseSchema,
  ObjectDdlResponse,
  RowCountResponse,
  SchemaObjectKind,
} from '@jarvis/shared';
import type { ConnectionManager } from '../db/connection-manager.js';
import { toQueryError } from '../db/mysql-errors.js';
import { AppError } from '../errors/app-error.js';
import { notSupported } from '../db/connection-manager.js';
import { toCassandraQueryError } from '../db/cassandra.js';
import { pgQuote, toPgQueryError } from '../db/postgres.js';
import { cqlObjectDdl } from '../introspection/cassandra-introspector.js';
import { pgObjectDdl } from '../introspection/postgres-introspector.js';
import { chQuote, clickhouseSelect, toClickHouseQueryError } from '../db/clickhouse.js';
import { toElasticQueryError } from '../db/elasticsearch.js';
import { elasticDefinition } from '../introspection/elasticsearch-introspector.js';
import type { EngineTextExecutor } from '../query/engine-text-executor.js';
import type { QueryExecutor } from '../query/executor.js';
import { quoteIdentifier } from '../query/identifiers.js';
import type { ConnectionService } from './connection.service.js';

const SHOW_CREATE: Record<SchemaObjectKind, string> = {
  table: 'TABLE',
  view: 'VIEW',
  procedure: 'PROCEDURE',
  function: 'FUNCTION',
  trigger: 'TRIGGER',
};

/** Result column holding the statement, per kind (MySQL names them differently). */
const DDL_COLUMN: Record<SchemaObjectKind, string> = {
  table: 'Create Table',
  view: 'Create View',
  procedure: 'Create Procedure',
  function: 'Create Function',
  trigger: 'SQL Original Statement',
};

/**
 * "You may not see this" errors. The object exists (it is in the schema the server
 * read), so these mean the account lacks SHOW VIEW / routine / trigger privileges.
 */
const PRIVILEGE_ERRNOS = new Set([1044, 1142, 1143, 1227, 1370]);

/** Finds an object in the introspected schema; exact name first, then case-insensitively. */
function resolveName(schema: DatabaseSchema, kind: SchemaObjectKind, name: string): string | null {
  const names: string[] =
    kind === 'table' || kind === 'view'
      ? schema.tables.filter((t) => t.type === kind).map((t) => t.name)
      : kind === 'trigger'
        ? schema.triggers.map((t) => t.name)
        : schema.routines.filter((r) => r.type === kind).map((r) => r.name);
  if (names.includes(name)) return name;
  const lower = name.toLowerCase();
  return names.find((n) => n.toLowerCase() === lower) ?? null;
}

/**
 * Read-only actions on one schema object. Every name is checked against the schema
 * JARVIS introspected before it is quoted into SQL, so only objects that exist can
 * be addressed.
 */
export class SchemaObjectService {
  constructor(
    private readonly connections: ConnectionService,
    private readonly manager: ConnectionManager,
    private readonly executor: QueryExecutor,
    private readonly engineExecutor?: EngineTextExecutor,
  ) {}

  async ddl(
    connectionId: string,
    database: string,
    kind: SchemaObjectKind,
    name: string,
  ): Promise<ObjectDdlResponse> {
    const schema = await this.connections.cachedSchema(connectionId, database);
    const resolved = resolveName(schema, kind, name);
    if (!resolved) throw AppError.notFound(`No ${kind} named "${name}" in ${database}`);

    const engine = this.manager.engine(connectionId);
    if (engine === 'clickhouse') {
      try {
        const rows = await clickhouseSelect(
          this.manager.getClickHouse(connectionId),
          `SHOW CREATE TABLE ${chQuote(database)}.${chQuote(resolved)}`,
        );
        const ddl = rows[0] ? String(Object.values(rows[0])[0] ?? '') : null;
        return { kind, name: resolved, ddl };
      } catch (error) {
        throw toClickHouseQueryError(error);
      }
    }
    if (engine === 'elasticsearch') {
      try {
        const ddl = await elasticDefinition(this.manager.getElastic(connectionId), resolved);
        return { kind, name: resolved, ddl };
      } catch (error) {
        throw toElasticQueryError(error);
      }
    }
    if (engine !== 'mysql') {
      const table = schema.tables.find((t) => t.name === resolved);
      try {
        const ddl =
          engine === 'postgres'
            ? await pgObjectDdl(this.manager.getPg(connectionId), database, kind, resolved, table)
            : await cqlObjectDdl(
                this.manager.getCassandra(connectionId),
                database,
                kind,
                resolved,
                table,
              );
        return { kind, name: resolved, ddl };
      } catch (error) {
        throw engine === 'postgres' ? toPgQueryError(error) : toCassandraQueryError(error);
      }
    }

    const sql = `SHOW CREATE ${SHOW_CREATE[kind]} ${quoteIdentifier(database)}.${quoteIdentifier(resolved)}`;
    let rows: RowDataPacket[];
    try {
      [rows] = await this.manager.getPool(connectionId).query<RowDataPacket[]>(sql);
    } catch (error) {
      const errno = (error as { errno?: unknown } | null)?.errno;
      if (typeof errno === 'number' && PRIVILEGE_ERRNOS.has(errno)) {
        return { kind, name: resolved, ddl: null };
      }
      throw toQueryError(error);
    }
    const value: unknown = rows[0]?.[DDL_COLUMN[kind]];
    // Routine bodies come back NULL when the account may not see them.
    return { kind, name: resolved, ddl: value == null ? null : String(value) };
  }

  /** Exact `COUNT(*)`, with the same time limit and kill-on-timeout as the query builder. */
  async countRows(
    connectionId: string,
    database: string,
    table: string,
    signal?: { onAbort: (cancel: () => void) => void },
  ): Promise<RowCountResponse> {
    const schema = await this.connections.cachedSchema(connectionId, database);
    const resolved = resolveName(schema, 'table', table) ?? resolveName(schema, 'view', table);
    if (!resolved) throw AppError.notFound(`No table or view named "${table}" in ${database}`);

    const executionId = randomUUID();
    const engine = this.manager.engine(connectionId);
    if (engine === 'cassandra') throw notSupported(engine, 'Exact row counts');
    if (engine === 'clickhouse') {
      if (!this.engineExecutor) throw notSupported(engine, 'Exact row counts');
      const executor = this.engineExecutor;
      signal?.onAbort(() => void executor.cancel(executionId));
      const result = await executor.executeClickHouseSelect({
        executionId,
        connectionId,
        database,
        sql: `SELECT count() FROM ${chQuote(database)}.${chQuote(resolved)}`,
      });
      const cell = result.rows[0]?.[0];
      const n = Number(cell ?? 0);
      return {
        table: resolved,
        rows: Number.isSafeInteger(n) ? n : String(cell),
        durationMs: result.durationMs,
      };
    }
    if (engine === 'elasticsearch') {
      if (!this.engineExecutor) throw notSupported(engine, 'Exact row counts');
      const executor = this.engineExecutor;
      signal?.onAbort(() => void executor.cancel(executionId));
      const { response, durationMs } = await executor.executeElastic<{ count?: number }>({
        executionId,
        connectionId,
        method: 'GET',
        path: `/${encodeURIComponent(resolved)}/_count`,
      });
      return { table: resolved, rows: response.count ?? 0, durationMs };
    }
    if (engine === 'postgres') {
      if (!this.engineExecutor) throw notSupported(engine, 'Exact row counts');
      const executor = this.engineExecutor;
      signal?.onAbort(() => void executor.cancel(executionId));
      const result = await executor.executePgSelect({
        executionId,
        connectionId,
        database,
        sql: `SELECT COUNT(*) FROM ${pgQuote(database)}.${pgQuote(resolved)}`,
        params: [],
      });
      // count(*) is a bigint, which arrives as text.
      const cell = result.rows[0]?.[0];
      const n = Number(cell ?? 0);
      return {
        table: resolved,
        rows: Number.isSafeInteger(n) ? n : String(cell),
        durationMs: result.durationMs,
      };
    }
    signal?.onAbort(() => void this.executor.cancel(executionId));
    const result = await this.executor.execute({
      executionId,
      connectionId,
      sql: `SELECT COUNT(*) FROM ${quoteIdentifier(database)}.${quoteIdentifier(resolved)}`,
      params: [],
    });
    const cell = result.rows[0]?.[0];
    // COUNT(*) is a BIGINT; past 2^53 the driver hands it over as text.
    const asNumber = Number(cell ?? 0);
    const rows = Number.isSafeInteger(asNumber) ? asNumber : String(cell);
    return { table: resolved, rows, durationMs: result.durationMs };
  }
}
