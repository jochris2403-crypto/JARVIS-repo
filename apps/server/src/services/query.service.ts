import type { CompiledQuery, CqlIndexDescription, QueryResult, QuerySpec } from '@jarvis/shared';
import { compileQuery } from '../query/compiler.js';
import { compileCqlQuery, type CompiledCql } from '../query/cql-compiler.js';
import type { EngineTextExecutor } from '../query/engine-text-executor.js';
import type { QueryExecutor } from '../query/executor.js';
import { compilePgQuery } from '../query/pg-compiler.js';
import { compileClickHouseQuery } from '../query/clickhouse-compiler.js';
import type { ConnectionManager } from '../db/connection-manager.js';
import { toCassandraQueryError } from '../db/cassandra.js';
import { AppError } from '../errors/app-error.js';
import type { ConnectionService } from './connection.service.js';
import { readIndexTarget } from './cassandra-manage.service.js';

/** Visual-query use-cases: compile a QuerySpec for preview, run it, cancel it. */
export class QueryService {
  constructor(
    private readonly connections: ConnectionService,
    private readonly executor: QueryExecutor,
    private readonly engineExecutor: EngineTextExecutor,
    /** Cassandra: reads the indexes of the queried table (the schema summary drops their kind). */
    private readonly manager?: ConnectionManager,
  ) {}

  /** Compiles against the schema the server last read for this database. */
  async compile(connectionId: string, database: string, spec: QuerySpec): Promise<CompiledQuery> {
    const schema = await this.connections.cachedSchema(connectionId, database);
    const engine = this.connections.engine(connectionId);
    if (engine === 'cassandra') {
      const { sql, params, displaySql } = await this.compileCql(connectionId, database, spec);
      return { sql, params, displaySql };
    }
    if (spec.cql) {
      throw new AppError('BAD_REQUEST', 'CQL options (cql) apply to Cassandra connections only.');
    }
    // Lets the compiler explain, rather than the server reject, features the server lacks.
    const serverVersion = this.connections.list().find((p) => p.id === connectionId)?.serverVersion;
    if (engine === 'postgres') return compilePgQuery(spec, schema, { serverVersion });
    if (engine === 'clickhouse') return compileClickHouseQuery(spec, schema, { serverVersion });
    if (engine === 'elasticsearch') {
      throw new AppError(
        'BAD_REQUEST',
        'Elasticsearch has no visual query builder: browse an index in Discover or write ES|QL.',
      );
    }
    return compileQuery(spec, schema, { serverVersion });
  }

  private async compileCql(
    connectionId: string,
    keyspace: string,
    spec: QuerySpec,
  ): Promise<CompiledCql> {
    const schema = await this.connections.cachedSchema(connectionId, keyspace);
    const indexes = schema.tables.some((t) => t.name === spec.from.table)
      ? await this.cqlIndexes(connectionId, keyspace, spec.from.table)
      : [];
    return compileCqlQuery(spec, schema, indexes);
  }

  /** The table's indexes with their class and target (as the Manage workspace reads them). */
  private async cqlIndexes(
    connectionId: string,
    keyspace: string,
    table: string,
  ): Promise<CqlIndexDescription[]> {
    if (!this.manager) return [];
    try {
      const result = await this.manager
        .getCassandra(connectionId)
        .execute(
          'SELECT index_name, options FROM system_schema.indexes WHERE keyspace_name = ? AND table_name = ?',
          [keyspace, table],
          { prepare: true },
        );
      return result.rows.map((r) => {
        const options = (r.get('options') as Record<string, string> | null) ?? {};
        const { column, target } = readIndexTarget(options.target ?? '');
        return {
          name: String(r.get('index_name')),
          table,
          column,
          target,
          className: options.class_name ?? null,
        };
      });
    } catch (error) {
      throw toCassandraQueryError(error);
    }
  }

  async execute(
    connectionId: string,
    database: string,
    spec: QuerySpec,
    executionId: string,
    pageState?: string,
  ): Promise<QueryResult> {
    const engine = this.connections.engine(connectionId);
    if (engine === 'cassandra') {
      const compiled = await this.compileCql(connectionId, database, spec);
      const result = await this.engineExecutor.executeCassandraSelect({
        executionId,
        connectionId,
        cql: compiled.sql,
        values: compiled.values,
        pageSize: compiled.pageSize,
        pageState,
      });
      return {
        sql: compiled.sql,
        displaySql: compiled.displaySql,
        columns: result.columns,
        rows: result.rows,
        rowCount: result.rows.length,
        durationMs: result.durationMs,
        limit: spec.limit,
        offset: 0,
        pageState: result.pageState,
      };
    }
    if (pageState) {
      throw new AppError('BAD_REQUEST', 'pageState applies to Cassandra connections only.');
    }
    const compiled = await this.compile(connectionId, database, spec);
    const run = { executionId, connectionId, sql: compiled.sql, params: compiled.params };
    const result =
      engine === 'postgres'
        ? await this.engineExecutor.executePgSelect({ ...run, database })
        : engine === 'clickhouse'
          ? await this.engineExecutor.executeClickHouseSelect({
              executionId,
              connectionId,
              database,
              sql: compiled.sql,
            })
          : await this.executor.execute(run);
    return {
      sql: compiled.sql,
      displaySql: compiled.displaySql,
      columns: result.columns,
      rows: result.rows,
      rowCount: result.rows.length,
      durationMs: result.durationMs,
      limit: spec.limit,
      offset: spec.offset,
    };
  }

  cancel(executionId: string): Promise<boolean> {
    if (this.engineExecutor.has(executionId)) return this.engineExecutor.cancel(executionId);
    return this.executor.cancel(executionId);
  }
}
