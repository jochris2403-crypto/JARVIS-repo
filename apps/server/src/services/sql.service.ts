import {
  classifySql,
  type DatabaseEngine,
  type SqlClassification,
  maskSql,
  SQL_MAX_ROWS,
  trimSqlStatement,
  type SqlResult,
} from '@jarvis/shared';
import { AppError } from '../errors/app-error.js';
import { consoleRequestReads, consolePathname, parseConsoleRequest } from '../db/elasticsearch.js';
import type { EngineTextExecutor } from '../query/engine-text-executor.js';
import type { QueryExecutor } from '../query/executor.js';
import type { ConnectionService } from './connection.service.js';

/**
 * Typed-SQL use-case: runs one statement the user wrote.
 *
 * Guards, in order: one statement at a time; no transaction control or session
 * settings (each statement runs on a fresh session that is thrown away); anything
 * that is not provably a read needs `confirmWrite` and a connection not marked
 * read-only. On read-only connections MySQL also enforces it (READ ONLY session).
 */
export class SqlService {
  constructor(
    private readonly connections: ConnectionService,
    private readonly executor: QueryExecutor,
    private readonly engineExecutor: EngineTextExecutor,
  ) {}

  async execute(input: {
    connectionId: string;
    database: string;
    sql: string;
    executionId: string;
    confirmWrite: boolean;
  }): Promise<SqlResult> {
    const readOnly = this.connections.isReadOnly(input.connectionId);
    const engine = this.connections.engine(input.connectionId);
    const sql = trimSqlStatement(input.sql);
    const classification = classifyFor(engine, sql);
    const { statement } = classification;

    if (classification.kind === 'empty') {
      throw new AppError('BAD_REQUEST', 'There is no SQL statement to run.');
    }
    // Routine and trigger bodies (and PostgreSQL DO blocks, Cassandra batches) contain semicolons.
    // Elasticsearch requests are JSON or ES|QL, not SQL statements.
    if (
      engine !== 'elasticsearch' &&
      maskSql(sql).multiple &&
      !MAY_CONTAIN_SEMICOLONS[engine].has(statement)
    ) {
      throw new AppError(
        'BAD_REQUEST',
        'Run one statement at a time: select the statement you want and run the selection.',
      );
    }
    if (classification.kind === 'unsupported') {
      throw new AppError('BAD_REQUEST', classification.reason ?? `${statement} is not supported.`);
    }
    if (classification.kind === 'write') {
      if (readOnly) {
        throw new AppError(
          'READ_ONLY',
          `This connection is read-only, so ${statement} statements are not allowed. Edit the connection to allow changes.`,
        );
      }
      if (!input.confirmWrite) {
        throw new AppError(
          'CONFIRMATION_REQUIRED',
          `${statement} changes the database and needs confirmation.`,
          { details: { statement, warnings: classification.warnings } },
        );
      }
    }

    try {
      const run = {
        executionId: input.executionId,
        connectionId: input.connectionId,
        database: input.database,
        sql,
        readOnly,
        maxRows: SQL_MAX_ROWS,
      };
      const result =
        engine === 'mysql'
          ? await this.executor.executeText(run)
          : await this.engineExecutor.executeText({
              ...run,
              reads:
                engine === 'postgres'
                  ? classification.kind === 'read' && CURSOR_STATEMENTS.has(statement)
                  : classification.kind === 'read',
            });
      if (result.kind === 'rows') {
        return { ...result, statement, rowCount: result.rows.length };
      }
      return { ...result, statement, schemaChanged: classification.changesSchema };
    } finally {
      // Even a failed or cancelled DDL statement may have changed something.
      if (classification.changesSchema) {
        this.connections.invalidateSchema(input.connectionId, input.database);
      }
    }
  }

  async cancel(executionId: string): Promise<boolean> {
    if (this.engineExecutor.has(executionId)) return this.engineExecutor.cancel(executionId);
    return this.executor.cancel(executionId);
  }
}

const MAY_CONTAIN_SEMICOLONS: Record<DatabaseEngine, Set<string>> = {
  mysql: new Set(['CREATE']),
  postgres: new Set(['CREATE', 'DO']),
  cassandra: new Set(['BATCH']),
  clickhouse: new Set(),
  elasticsearch: new Set(),
};

/** PostgreSQL statements read through a cursor (others, e.g. SHOW or EXPLAIN, cannot be). */
const CURSOR_STATEMENTS = new Set(['SELECT', 'WITH', 'TABLE', 'VALUES']);

/** Statements Cassandra runs that only read. */
const CQL_READS = new Set(['SELECT', 'DESCRIBE', 'DESC', 'LIST']);
const CQL_SCHEMA = new Set(['CREATE', 'ALTER', 'DROP', 'TRUNCATE']);

/**
 * The MySQL classifier, adjusted per engine: PostgreSQL `SET`, `SHOW` and `USE` messages;
 * Cassandra's batches, `LIST` and `USE` keyspace.
 */
export function classifyFor(engine: DatabaseEngine, sql: string): SqlClassification {
  if (engine === 'elasticsearch') return classifyElastic(sql);
  const base = classifySql(sql);
  if (engine === 'clickhouse') return classifyClickHouse(base);
  if (engine === 'mysql' || base.kind === 'empty') return base;
  const { statement } = base;
  if (engine === 'postgres') {
    if (statement === 'USE') {
      return { ...base, reason: 'Choose the schema in the sidebar instead of USE.' };
    }
    if (statement === 'SET' || statement === 'RESET') {
      return {
        ...base,
        kind: 'unsupported',
        reason:
          'Session settings do not carry over: every statement runs in its own transaction. Use ALTER DATABASE / ALTER ROLE … SET for a lasting setting.',
      };
    }
    if (
      statement === 'DO' ||
      statement === 'COPY' ||
      statement === 'VACUUM' ||
      statement === 'ANALYZE'
    ) {
      return { ...base, kind: 'write', warnings: [] };
    }
    return base;
  }
  // Cassandra (CQL).
  const words: string[] =
    maskSql(sql)
      .code.toUpperCase()
      .match(/[A-Z_][A-Z0-9_]*/g) ?? [];
  if (statement === 'USE') {
    return {
      ...base,
      kind: 'unsupported',
      reason: 'Choose the keyspace in the sidebar instead of USE.',
    };
  }
  if (statement === 'BEGIN' && words.includes('BATCH')) {
    return { kind: 'write', statement: 'BATCH', changesSchema: false, warnings: [] };
  }
  if (CQL_READS.has(statement)) {
    return { kind: 'read', statement, changesSchema: false, warnings: [] };
  }
  const warnings =
    statement === 'DROP' || statement === 'TRUNCATE'
      ? ['This permanently removes data or objects.']
      : [];
  return { kind: 'write', statement, changesSchema: CQL_SCHEMA.has(statement), warnings };
}

/** ClickHouse statements that only read (they return rows). */
const CLICKHOUSE_READS = new Set([
  'SELECT',
  'WITH',
  'SHOW',
  'DESCRIBE',
  'DESC',
  'EXPLAIN',
  'EXISTS',
  'CHECK',
]);
const CLICKHOUSE_SCHEMA = new Set([
  'CREATE',
  'ALTER',
  'DROP',
  'RENAME',
  'TRUNCATE',
  'ATTACH',
  'DETACH',
  'EXCHANGE',
  'UNDROP',
]);

/**
 * ClickHouse: the MySQL classifier's statement word, ClickHouse's rules. Every run is a
 * fresh HTTP session, so `USE` and `SET` would not carry over.
 */
function classifyClickHouse(base: SqlClassification): SqlClassification {
  if (base.kind === 'empty') return base;
  const { statement } = base;
  if (statement === 'USE') {
    return {
      ...base,
      kind: 'unsupported',
      reason: 'Choose the database in the top bar instead of USE.',
    };
  }
  if (statement === 'SET') {
    return {
      ...base,
      kind: 'unsupported',
      reason:
        'Settings do not carry over between statements here: add SETTINGS … to the query instead.',
    };
  }
  if (CLICKHOUSE_READS.has(statement)) {
    return { kind: 'read', statement, changesSchema: false, warnings: [] };
  }
  const warnings =
    statement === 'DROP' || statement === 'TRUNCATE' || statement === 'DELETE'
      ? ['This permanently removes data or objects.']
      : statement === 'ALTER'
        ? [
            'ALTER … UPDATE and ALTER … DELETE run as mutations: they rewrite whole data parts in the background.',
          ]
        : [];
  return { kind: 'write', statement, changesSchema: CLICKHOUSE_SCHEMA.has(statement), warnings };
}

/**
 * Elasticsearch: ES|QL only reads; a console request reads when it is a GET (or a POST to
 * a search-style endpoint) and otherwise writes. The "statement" is the method and path.
 */
function classifyElastic(text: string): SqlClassification {
  if (!text.trim()) return { kind: 'empty', statement: '', changesSchema: false, warnings: [] };
  let request: ReturnType<typeof parseConsoleRequest>;
  try {
    request = parseConsoleRequest(text);
  } catch (error) {
    return {
      kind: 'unsupported',
      statement: 'REQUEST',
      changesSchema: false,
      warnings: [],
      reason: (error as Error).message,
    };
  }
  if (!request) return { kind: 'read', statement: 'ES|QL', changesSchema: false, warnings: [] };
  const statement = `${request.method} ${request.path}`;
  if (consoleRequestReads(request)) {
    return { kind: 'read', statement, changesSchema: false, warnings: [] };
  }
  const pathname = consolePathname(request.path);
  const schema =
    (request.method === 'DELETE' && !/\/_doc\b/.test(pathname)) ||
    (request.method === 'PUT' && !/\/_(doc|create|bulk|update)\b/.test(pathname)) ||
    /\/_(mapping|settings|alias|aliases|rollover|reindex)\b/.test(pathname);
  return {
    kind: 'write',
    statement,
    changesSchema: schema,
    warnings: request.method === 'DELETE' ? ['This permanently removes data or objects.'] : [],
  };
}
