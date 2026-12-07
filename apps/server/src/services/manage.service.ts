import { randomUUID } from 'node:crypto';
import mysql, { type RowDataPacket } from 'mysql2/promise';
import {
  classifySql,
  maskSql,
  trimSqlStatement,
  type CharsetList,
  type DatabaseInfo,
  type DatabaseSchema,
  type ManageApplyResult,
  type ManagedDatabase,
  type ManageOperation,
  type ManagePreview,
  type ManageRisk,
  type anyManageOperationSchema,
  type manageOperationSchema,
  getEngine,
  isCqlManageOperation,
  isPgManageOperation,
  type ParsedCqlManageOperation,
  type ParsedPgManageOperation,
} from '@jarvis/shared';
import type { z } from 'zod';
import type { ConnectionManager } from '../db/connection-manager.js';
import { toQueryError } from '../db/mysql-errors.js';
import { AppError } from '../errors/app-error.js';
import type { QueryExecutor } from '../query/executor.js';
import { quoteIdentifier } from '../query/identifiers.js';
import { CassandraManageService } from './cassandra-manage.service.js';
import type { ConnectionService } from './connection.service.js';
import { PgManageService } from './pg-manage.service.js';

/** The operation after zod defaults are applied (what the controller hands over). */
export type ParsedManageOperation = z.output<typeof manageOperationSchema>;
/** Any engine's operation, as the manage endpoints accept it. */
export type ParsedAnyManageOperation = z.output<typeof anyManageOperationSchema>;
type Op<A extends ManageOperation['action']> = Extract<ParsedManageOperation, { action: A }>;

const SYSTEM_SCHEMAS = new Set(['information_schema', 'mysql', 'performance_schema', 'sys']);
/** Session default for statements that address only fully qualified names. Every account may USE it. */
const NEUTRAL_DATABASE = 'information_schema';

/** What a change will do, plus how to run it. */
interface Plan extends ManagePreview {
  /** Default database for the session that runs the statement. */
  context: string;
  /** Name of the object the change leaves behind (or removed). */
  name: string;
}

/** The privilege each action needs, named when MySQL refuses it. */
const REQUIRED_PRIVILEGE: Record<ManageOperation['action'], string> = {
  createDatabase: 'CREATE',
  dropDatabase: 'DROP',
  truncateTable: 'DROP',
  copyTable: 'CREATE (and SELECT on the source table)',
  createView: 'CREATE VIEW (and SELECT on every table the view reads)',
  renameView: 'ALTER and DROP on the view, CREATE and INSERT on the new name',
  dropView: 'DROP',
  createRoutine: 'CREATE ROUTINE',
  dropRoutine: 'ALTER ROUTINE',
  createTrigger: 'TRIGGER',
  dropTrigger: 'TRIGGER',
};

/** "Access denied" errnos: database, table/command, global privilege, routine. */
const PRIVILEGE_ERRNOS = new Set([1044, 1142, 1227, 1370]);

const q = quoteIdentifier;
const qualified = (database: string, name: string) => `${q(database)}.${q(name)}`;
const plural = (n: number, one: string, many = `${one}s`) =>
  `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
const num = (value: unknown): number => {
  const n = Number(value ?? 0);
  return Number.isFinite(n) ? n : 0;
};
const numOrNull = (value: unknown): number | null => (value == null ? null : num(value));

/** Exact name first, then case-insensitively (servers with `lower_case_table_names`). */
function resolve(names: readonly string[], name: string): string | null {
  if (names.includes(name)) return name;
  const lower = name.toLowerCase();
  return names.find((n) => n.toLowerCase() === lower) ?? null;
}

const has = (names: readonly string[], name: string) => resolve(names, name) !== null;

/**
 * A view's SELECT must be exactly one read-only query. It is the only user-written
 * SQL in a view definition, and is placed after `AS` only once it passes.
 */
export function validateViewSelect(select: string): string {
  const sql = trimSqlStatement(select);
  const classification = classifySql(sql);
  if (classification.kind === 'empty') throw bad('Enter the SELECT statement the view shows.');
  if (maskSql(sql).multiple) {
    throw bad('A view is defined by exactly one SELECT statement; remove the other statements.');
  }
  if (
    classification.kind !== 'read' ||
    (classification.statement !== 'SELECT' && classification.statement !== 'WITH')
  ) {
    throw bad(
      `A view must be defined by a read-only SELECT, not ${classification.statement || 'this statement'}.`,
    );
  }
  return sql;
}

/**
 * A routine or trigger body: one statement, or a `[label:] BEGIN … END [label]` block
 * (which may contain several). DELIMITER is a client command and never valid here.
 * With `multipleStatements` off, MySQL also rejects anything after the body.
 */
export function validateBody(body: string, what: string): string {
  const sql = trimSqlStatement(body);
  const { code, multiple } = maskSql(sql);
  if (code.trim() === '') throw bad(`Enter the ${what} body.`);
  if (/(^|\n)\s*DELIMITER\b/i.test(code)) {
    throw bad(
      'DELIMITER is a mysql command-line client command. Write only the body; JARVIS sends the statement as one piece.',
    );
  }
  const words = code.toUpperCase().match(/[A-Z_][A-Z0-9_$]*/g) ?? [];
  const isBlock = words[0] === 'BEGIN' || (words[1] === 'BEGIN' && /^\s*[^\s:]+\s*:/.test(code));
  if (isBlock) {
    const last = words.at(-1);
    const beforeLast = words.at(-2);
    if (last !== 'END' && beforeLast !== 'END') {
      throw bad(`The ${what} body starts with BEGIN, so it must finish with END.`);
    }
  } else if (multiple) {
    throw bad(`Wrap several statements in BEGIN … END to use them as the ${what} body.`);
  }
  return sql;
}

function bad(message: string): AppError {
  return new AppError('VALIDATION_FAILED', message);
}

function conflict(message: string): AppError {
  return new AppError('CONFLICT', message);
}

/**
 * Database Management use-cases: create, rename and drop databases, views,
 * routines and triggers; truncate and copy tables.
 *
 * Every change is planned from a structured request: names are resolved against
 * what the server actually holds and then quoted, literals are escaped, and
 * user-written SQL appears only where MySQL requires a body, after validation.
 * The same plan backs the preview and the apply, so what is shown is what runs.
 */
export class ManageService {
  /** Keyspaces and CQL objects: Cassandra connections are planned and run there. */
  readonly cassandra: CassandraManageService;
  /** Schemas, tables and other objects: PostgreSQL connections are planned and run there. */
  readonly postgres: PgManageService;

  constructor(
    private readonly connections: ConnectionService,
    private readonly manager: ConnectionManager,
    private readonly executor: QueryExecutor,
  ) {
    this.cassandra = new CassandraManageService(connections, manager);
    this.postgres = new PgManageService(connections, manager);
  }

  /** Databases with the statistics information_schema makes visible to this account. */
  async databases(connectionId: string): Promise<ManagedDatabase[]> {
    const defaultDatabase = this.connectionDefault(connectionId);
    const [tables, routines, triggers] = await Promise.all([
      this.query(
        connectionId,
        `SELECT s.SCHEMA_NAME AS name,
                s.DEFAULT_CHARACTER_SET_NAME AS charset,
                s.DEFAULT_COLLATION_NAME AS collation,
                COUNT(CASE WHEN t.TABLE_TYPE = 'BASE TABLE' THEN 1 END) AS tableCount,
                COUNT(CASE WHEN t.TABLE_TYPE = 'VIEW' THEN 1 END) AS viewCount,
                SUM(t.DATA_LENGTH) AS dataBytes,
                SUM(t.INDEX_LENGTH) AS indexBytes
           FROM information_schema.SCHEMATA s
           LEFT JOIN information_schema.TABLES t ON t.TABLE_SCHEMA = s.SCHEMA_NAME
          GROUP BY s.SCHEMA_NAME, s.DEFAULT_CHARACTER_SET_NAME, s.DEFAULT_COLLATION_NAME
          ORDER BY s.SCHEMA_NAME`,
      ),
      this.query(
        connectionId,
        `SELECT ROUTINE_SCHEMA AS name, COUNT(*) AS n
           FROM information_schema.ROUTINES GROUP BY ROUTINE_SCHEMA`,
      ),
      this.query(
        connectionId,
        `SELECT TRIGGER_SCHEMA AS name, COUNT(*) AS n
           FROM information_schema.TRIGGERS GROUP BY TRIGGER_SCHEMA`,
      ),
    ]);
    const counts = (rows: RowDataPacket[]) =>
      new Map(rows.map((r) => [String(r.name), num(r.n)] as const));
    const routineCounts = counts(routines);
    const triggerCounts = counts(triggers);
    return tables.map((row) => {
      const name = String(row.name);
      return {
        name,
        charset: row.charset == null ? null : String(row.charset),
        collation: row.collation == null ? null : String(row.collation),
        system: SYSTEM_SCHEMAS.has(name.toLowerCase()),
        tables: num(row.tableCount),
        views: num(row.viewCount),
        routines: routineCounts.get(name) ?? 0,
        triggers: triggerCounts.get(name) ?? 0,
        dataBytes: numOrNull(row.dataBytes),
        indexBytes: numOrNull(row.indexBytes),
        connectionDefault: defaultDatabase !== null && name === defaultDatabase,
      };
    });
  }

  /** Character sets and collations the server offers, for the create-database form. */
  async charsets(connectionId: string): Promise<CharsetList> {
    const [charsets, collations, defaults] = await Promise.all([
      this.query(
        connectionId,
        `SELECT CHARACTER_SET_NAME AS name, DESCRIPTION AS description,
                DEFAULT_COLLATE_NAME AS defaultCollation
           FROM information_schema.CHARACTER_SETS ORDER BY CHARACTER_SET_NAME`,
      ),
      this.query(
        connectionId,
        `SELECT COLLATION_NAME AS name, CHARACTER_SET_NAME AS charset, IS_DEFAULT AS isDefault
           FROM information_schema.COLLATIONS ORDER BY COLLATION_NAME`,
      ),
      this.query(
        connectionId,
        'SELECT @@character_set_server AS charset, @@collation_server AS collation',
      ),
    ]);
    return {
      defaultCharset: defaults[0]?.charset == null ? null : String(defaults[0].charset),
      defaultCollation: defaults[0]?.collation == null ? null : String(defaults[0].collation),
      charsets: charsets.map((r) => ({
        name: String(r.name),
        description: String(r.description ?? ''),
        defaultCollation: String(r.defaultCollation ?? ''),
      })),
      collations: collations
        .filter((r) => r.charset != null)
        .map((r) => ({
          name: String(r.name),
          charset: String(r.charset),
          isDefault: String(r.isDefault ?? '').toLowerCase() === 'yes',
        })),
    };
  }

  /** The statements a change would run, its risk and its consequences. Runs nothing. */
  async preview(connectionId: string, request: ParsedAnyManageOperation): Promise<ManagePreview> {
    const operation = this.forEngine(connectionId, request);
    if (operation.engine === 'cassandra')
      return this.cassandra.preview(connectionId, operation.operation);
    if (operation.engine === 'postgres')
      return this.postgres.preview(connectionId, operation.operation);
    return this.previewMysql(connectionId, operation.operation);
  }

  private async previewMysql(
    connectionId: string,
    operation: ParsedManageOperation,
  ): Promise<ManagePreview> {
    this.assertWritable(connectionId);
    const { context: _context, name: _name, ...preview } = await this.plan(connectionId, operation);
    return preview;
  }

  /** Runs a change the user has confirmed. The SQL is planned again from the request. */
  async apply(
    connectionId: string,
    request: ParsedAnyManageOperation,
    confirmation: { confirm: boolean; confirmText?: string; expectedStatements?: string[] },
  ): Promise<ManageApplyResult> {
    const operation = this.forEngine(connectionId, request);
    if (operation.engine === 'cassandra')
      return this.cassandra.apply(connectionId, operation.operation, confirmation);
    if (operation.engine === 'postgres')
      return this.postgres.apply(connectionId, operation.operation, confirmation);
    return this.applyMysql(connectionId, operation.operation, confirmation);
  }

  /**
   * Each action belongs to one engine: Cassandra actions run on Cassandra
   * connections only, PostgreSQL actions on PostgreSQL ones, and MySQL's on
   * neither. Checked before anything else.
   */
  private forEngine(
    connectionId: string,
    operation: ParsedAnyManageOperation,
  ):
    | { engine: 'cassandra'; operation: ParsedCqlManageOperation }
    | { engine: 'postgres'; operation: ParsedPgManageOperation }
    | { engine: 'mysql'; operation: ParsedManageOperation } {
    let engine;
    try {
      engine = this.connections.engine(connectionId);
    } catch (error) {
      // Not connected: MySQL actions keep their own order of checks (read-only first).
      if (!isCqlManageOperation(operation) && !isPgManageOperation(operation))
        return { engine: 'mysql', operation: operation as ParsedManageOperation };
      throw error;
    }
    if (isPgManageOperation(operation)) {
      if (engine !== 'postgres') {
        throw new AppError(
          'BAD_REQUEST',
          `${operation.action} is a PostgreSQL operation; this is a ${getEngine(engine).label} connection.`,
        );
      }
      return { engine: 'postgres', operation: operation as ParsedPgManageOperation };
    }
    if (engine === 'postgres') {
      throw new AppError(
        'BAD_REQUEST',
        `${operation.action} is a ${isCqlManageOperation(operation) ? 'Cassandra' : 'MySQL'} operation; this is a PostgreSQL connection. Use the schema and pg… actions instead.`,
      );
    }
    if (isCqlManageOperation(operation)) {
      if (engine !== 'cassandra') {
        throw new AppError(
          'BAD_REQUEST',
          `${operation.action} is a Cassandra operation; this is a ${getEngine(engine).label} connection.`,
        );
      }
      return { engine: 'cassandra', operation: operation as ParsedCqlManageOperation };
    }
    if (engine === 'cassandra') {
      throw new AppError(
        'BAD_REQUEST',
        `${operation.action} is a MySQL operation; this is a Cassandra connection. Use the keyspace and CQL table actions instead.`,
      );
    }
    return { engine: 'mysql', operation: operation as ParsedManageOperation };
  }

  private async applyMysql(
    connectionId: string,
    operation: ParsedManageOperation,
    confirmation: { confirm: boolean; confirmText?: string },
  ): Promise<ManageApplyResult> {
    this.assertWritable(connectionId);
    const plan = await this.plan(connectionId, operation);
    if (!confirmation.confirm) {
      throw new AppError('CONFIRMATION_REQUIRED', `${plan.summary} Confirm to continue.`, {
        details: { risk: plan.risk, statements: plan.statements },
      });
    }
    if (plan.typedConfirmation !== null && confirmation.confirmText !== plan.typedConfirmation) {
      throw new AppError(
        'CONFIRMATION_REQUIRED',
        `Type "${plan.typedConfirmation}" to confirm this change.`,
        { details: { typedConfirmation: plan.typedConfirmation } },
      );
    }

    const started = performance.now();
    let warningCount = 0;
    try {
      for (const sql of plan.statements) {
        const result = await this.executor.executeText({
          executionId: randomUUID(),
          connectionId,
          database: plan.context,
          sql,
          readOnly: false,
          maxRows: 1,
        });
        if (result.kind === 'ok') warningCount += result.warningCount;
      }
    } catch (error) {
      throw explain(error, operation.action);
    } finally {
      // Even a failed DDL statement may have changed something.
      this.connections.invalidateSchema(connectionId, plan.database);
    }
    return {
      action: operation.action,
      statements: plan.statements,
      database: plan.database,
      name: plan.name,
      warningCount,
      durationMs: Math.round(performance.now() - started),
    };
  }

  // -------------------------------------------------------------------------
  // Planning
  // -------------------------------------------------------------------------

  private plan(id: string, op: ParsedManageOperation): Promise<Plan> {
    switch (op.action) {
      case 'createDatabase':
        return this.planCreateDatabase(id, op);
      case 'dropDatabase':
        return this.planDropDatabase(id, op);
      case 'truncateTable':
        return this.planTruncate(id, op);
      case 'copyTable':
        return this.planCopyTable(id, op);
      case 'createView':
        return this.planCreateView(id, op);
      case 'renameView':
        return this.planRenameView(id, op);
      case 'dropView':
        return this.planDropView(id, op);
      case 'createRoutine':
        return this.planCreateRoutine(id, op);
      case 'dropRoutine':
        return this.planDropRoutine(id, op);
      case 'createTrigger':
        return this.planCreateTrigger(id, op);
      case 'dropTrigger':
        return this.planDropTrigger(id, op);
    }
  }

  private async planCreateDatabase(id: string, op: Op<'createDatabase'>): Promise<Plan> {
    const databases = await this.connections.databases(id);
    const existing = resolve(
      databases.map((d) => d.name),
      op.name,
    );
    if (existing) throw conflict(`A database named "${existing}" already exists.`);

    let sql = `CREATE DATABASE ${q(op.name)}`;
    if (op.charset || op.collation) {
      const { charsets, collations } = await this.charsets(id);
      let charset: string | undefined;
      if (op.charset) {
        charset = charsets.find((c) => c.name.toLowerCase() === op.charset!.toLowerCase())?.name;
        if (!charset) throw bad(`This server has no character set "${op.charset}".`);
        sql += ` CHARACTER SET ${charset}`;
      }
      if (op.collation) {
        const collation = collations.find(
          (c) => c.name.toLowerCase() === op.collation!.toLowerCase(),
        );
        if (!collation) throw bad(`This server has no collation "${op.collation}".`);
        if (charset && collation.charset !== charset) {
          throw bad(`Collation ${collation.name} belongs to ${collation.charset}, not ${charset}.`);
        }
        sql += ` COLLATE ${collation.name}`;
      }
    }
    return {
      action: op.action,
      statements: [sql],
      risk: 'safe',
      summary: `Creates an empty database ${op.name}.`,
      consequences: [],
      typedConfirmation: null,
      database: op.name,
      context: NEUTRAL_DATABASE,
      name: op.name,
    };
  }

  private async planDropDatabase(id: string, op: Op<'dropDatabase'>): Promise<Plan> {
    // Checked by name first: an account may not even see `mysql`, but it is never dropped.
    const database = SYSTEM_SCHEMAS.has(op.name.toLowerCase())
      ? { name: op.name, system: true }
      : await this.resolveDatabase(id, op.name);
    if (database.system) {
      throw new AppError(
        'FORBIDDEN',
        `${database.name} is one of MySQL's own system databases and cannot be dropped from JARVIS.`,
      );
    }
    if (database.name === this.connectionDefault(id)) {
      throw new AppError(
        'FORBIDDEN',
        `${database.name} is this connection's default database: without it the connection could not open new sessions. Change the connection's default database first.`,
      );
    }
    const stats = (await this.databases(id)).find((d) => d.name === database.name);
    const consequences: string[] = [];
    if (stats) {
      const objects = [
        stats.tables && plural(stats.tables, 'table'),
        stats.views && plural(stats.views, 'view'),
        stats.routines && plural(stats.routines, 'stored routine'),
        stats.triggers && plural(stats.triggers, 'trigger'),
      ].filter(Boolean);
      consequences.push(
        objects.length > 0
          ? `Permanently deletes ${objects.join(', ')} and every row in those tables.`
          : 'The database looks empty, but anything in it you cannot see is deleted too.',
      );
    } else {
      consequences.push('Permanently deletes every table, view, routine and trigger in it.');
    }
    consequences.push(
      'This cannot be undone: MySQL does not keep a copy. Make a backup first if you may need the data.',
      'Accounts keep their grants on this database name, and applications using it will fail.',
    );
    return {
      action: op.action,
      statements: [`DROP DATABASE ${q(database.name)}`],
      risk: 'destructive',
      summary: `Drops the database ${database.name} and everything in it.`,
      consequences,
      typedConfirmation: database.name,
      database: database.name,
      context: NEUTRAL_DATABASE,
      name: database.name,
    };
  }

  private async planTruncate(id: string, op: Op<'truncateTable'>): Promise<Plan> {
    const { database, schema } = await this.schemaFor(id, op.database);
    const table = this.resolveTable(schema, op.table, 'table');
    const info = schema.tables.find((t) => t.name === table)!;
    const referencedBy = [
      ...new Set(
        schema.relationships
          .filter((r) => r.toTable === table && r.toSchema === database && r.fromTable !== table)
          .map((r) => r.fromTable),
      ),
    ];
    const consequences = [
      info.rowEstimate
        ? `Permanently deletes every row (about ${info.rowEstimate.toLocaleString('en-US')} by MySQL's estimate).`
        : 'Permanently deletes every row.',
      'TRUNCATE cannot be rolled back, and DELETE triggers do not run.',
    ];
    if (info.autoIncrement !== null) consequences.push('The AUTO_INCREMENT counter restarts.');
    if (referencedBy.length > 0) {
      consequences.unshift(
        `MySQL refuses to truncate a table other tables reference by foreign key (${referencedBy.join(', ')}). Delete the rows instead, or drop those foreign keys first.`,
      );
    }
    return {
      action: op.action,
      statements: [`TRUNCATE TABLE ${qualified(database, table)}`],
      risk: 'destructive',
      summary: `Deletes all rows from ${table}; the table itself stays.`,
      consequences,
      typedConfirmation: table,
      database,
      context: database,
      name: table,
    };
  }

  private async planCopyTable(id: string, op: Op<'copyTable'>): Promise<Plan> {
    const { database, schema } = await this.schemaFor(id, op.database);
    const table = this.resolveTable(schema, op.table, 'table');
    this.assertTableNameFree(schema, op.newName);
    const info = schema.tables.find((t) => t.name === table)!;
    const consequences = [
      `Copies the columns, indexes, defaults and table options of ${table}. No rows are copied.`,
    ];
    if (info.foreignKeys.length > 0) {
      consequences.push(
        `Foreign keys are not copied (${table} has ${plural(info.foreignKeys.length, 'foreign key')}).`,
      );
    }
    if (schema.triggers.some((t) => t.table === table)) {
      consequences.push(`Triggers on ${table} are not copied.`);
    }
    return {
      action: op.action,
      statements: [
        `CREATE TABLE ${qualified(database, op.newName)} LIKE ${qualified(database, table)}`,
      ],
      risk: 'safe',
      summary: `Creates an empty table ${op.newName} with the structure of ${table}.`,
      consequences,
      typedConfirmation: null,
      database,
      context: database,
      name: op.newName,
    };
  }

  private async planCreateView(id: string, op: Op<'createView'>): Promise<Plan> {
    const { database, schema } = await this.schemaFor(id, op.database);
    const select = validateViewSelect(op.select);
    const existing = schema.tables.find(
      (t) => t.name === op.name || t.name.toLowerCase() === op.name.toLowerCase(),
    );
    let risk: ManageRisk = 'safe';
    const consequences: string[] = [];
    if (existing?.type === 'table') {
      throw conflict(`${existing.name} is a table; a view cannot have the same name.`);
    }
    if (existing && !op.orReplace) {
      throw conflict(
        `A view named "${existing.name}" already exists. Choose "or replace" to redefine it.`,
      );
    }
    if (existing) {
      risk = 'caution';
      consequences.push(
        `Replaces the current definition of ${existing.name}. Objects that use it see the new columns immediately.`,
      );
    }
    if (
      op.algorithm === 'MERGE' &&
      /\b(GROUP|DISTINCT|UNION|LIMIT|HAVING)\b/i.test(maskSql(select).code)
    ) {
      consequences.push(
        'MySQL cannot MERGE a view with GROUP BY, DISTINCT, UNION, LIMIT or HAVING; it will use TEMPTABLE and warn.',
      );
    }
    let sql = `CREATE${op.orReplace ? ' OR REPLACE' : ''}`;
    if (op.algorithm !== 'UNDEFINED') sql += ` ALGORITHM = ${op.algorithm}`;
    if (op.security !== 'DEFINER') sql += ` SQL SECURITY ${op.security}`;
    // The body goes on its own line so a trailing `--` comment cannot swallow a clause after it.
    sql += ` VIEW ${qualified(database, op.name)} AS\n${select}`;
    if (op.checkOption !== 'NONE') sql += `\nWITH ${op.checkOption} CHECK OPTION`;
    return {
      action: op.action,
      statements: [sql],
      risk,
      summary: existing
        ? `Redefines the view ${existing.name}.`
        : `Creates the view ${op.name} in ${database}.`,
      consequences,
      typedConfirmation: null,
      database,
      // Unqualified table names in the SELECT resolve against the session's database.
      context: database,
      name: op.name,
    };
  }

  private async planRenameView(id: string, op: Op<'renameView'>): Promise<Plan> {
    const { database, schema } = await this.schemaFor(id, op.database);
    const view = this.resolveTable(schema, op.name, 'view');
    if (op.newName !== view) this.assertTableNameFree(schema, op.newName, view);
    return {
      action: op.action,
      statements: [
        `RENAME TABLE ${qualified(database, view)} TO ${qualified(database, op.newName)}`,
      ],
      risk: 'caution',
      summary: `Renames the view ${view} to ${op.newName}.`,
      consequences: [
        `Other views, routines, triggers and applications that refer to ${view} stop working until they are updated.`,
      ],
      typedConfirmation: null,
      database,
      context: database,
      name: op.newName,
    };
  }

  private async planDropView(id: string, op: Op<'dropView'>): Promise<Plan> {
    const { database, schema } = await this.schemaFor(id, op.database);
    const view = this.resolveTable(schema, op.name, 'view');
    return {
      action: op.action,
      statements: [`DROP VIEW ${qualified(database, view)}`],
      risk: 'destructive',
      summary: `Drops the view ${view}.`,
      consequences: [
        'No table data is deleted: a view stores only its query.',
        `Its definition is lost, and anything that selects from ${view} fails afterwards.`,
      ],
      typedConfirmation: null,
      database,
      context: database,
      name: view,
    };
  }

  private async planCreateRoutine(id: string, op: Op<'createRoutine'>): Promise<Plan> {
    const { database, schema } = await this.schemaFor(id, op.database);
    const isFunction = op.kind === 'function';
    const label = isFunction ? 'function' : 'procedure';
    const existing = resolve(
      schema.routines.filter((r) => r.type === op.kind).map((r) => r.name),
      op.name,
    );
    if (existing) throw conflict(`A ${label} named "${existing}" already exists in ${database}.`);
    if (isFunction && !op.returns) throw bad('A function needs a return type.');
    if (!isFunction && op.returns)
      throw bad('Procedures do not return a value; remove the return type.');
    const seen = new Set<string>();
    for (const p of op.parameters) {
      const key = p.name.toLowerCase();
      if (seen.has(key)) throw bad(`Parameter "${p.name}" is declared twice.`);
      seen.add(key);
    }
    const body = validateBody(op.body, label);
    const normalise = (type: string) => type.trim().replace(/\s+/g, ' ').toUpperCase();

    const parameters = op.parameters
      .map((p) => `${isFunction ? '' : `${p.mode} `}${q(p.name)} ${normalise(p.type)}`)
      .join(', ');
    const lines = [
      `CREATE ${op.kind.toUpperCase()} ${qualified(database, op.name)}(${parameters})`,
    ];
    if (isFunction) lines.push(`RETURNS ${normalise(op.returns!)}`);
    if (op.comment) lines.push(`COMMENT ${mysql.escape(op.comment)}`);
    lines.push(op.deterministic ? 'DETERMINISTIC' : 'NOT DETERMINISTIC');
    lines.push(op.dataAccess);
    lines.push(`SQL SECURITY ${op.security}`);
    lines.push(body);

    const consequences: string[] = [];
    if (isFunction && (await this.binlogRestricted(id))) {
      consequences.push(
        'Binary logging is on and log_bin_trust_function_creators is off: MySQL creates functions only for accounts with SUPER (or SET_USER_ID).',
      );
      if (!op.deterministic && op.dataAccess !== 'NO SQL' && op.dataAccess !== 'READS SQL DATA') {
        consequences.push(
          'MySQL also refuses it unless it is declared DETERMINISTIC, NO SQL or READS SQL DATA.',
        );
      }
    }
    return {
      action: op.action,
      statements: [lines.join('\n')],
      risk: 'safe',
      summary: `Creates the ${label} ${op.name} in ${database}.`,
      consequences,
      typedConfirmation: null,
      database,
      context: database,
      name: op.name,
    };
  }

  private async planDropRoutine(id: string, op: Op<'dropRoutine'>): Promise<Plan> {
    const { database, schema } = await this.schemaFor(id, op.database);
    const label = op.kind === 'function' ? 'function' : 'procedure';
    const routine = resolve(
      schema.routines.filter((r) => r.type === op.kind).map((r) => r.name),
      op.name,
    );
    if (!routine) throw AppError.notFound(`No ${label} named "${op.name}" in ${database}.`);
    return {
      action: op.action,
      statements: [`DROP ${op.kind.toUpperCase()} ${qualified(database, routine)}`],
      risk: 'destructive',
      summary: `Drops the ${label} ${routine}.`,
      consequences: [
        `Its definition is lost. Views, triggers, routines and applications that ${op.kind === 'function' ? 'call' : 'CALL'} ${routine} fail afterwards.`,
      ],
      typedConfirmation: null,
      database,
      context: database,
      name: routine,
    };
  }

  private async planCreateTrigger(id: string, op: Op<'createTrigger'>): Promise<Plan> {
    const { database, schema } = await this.schemaFor(id, op.database);
    const table = this.resolveTable(schema, op.table, 'table');
    const existing = resolve(
      schema.triggers.map((t) => t.name),
      op.name,
    );
    if (existing) throw conflict(`A trigger named "${existing}" already exists in ${database}.`);
    const body = validateBody(op.body, 'trigger');
    const consequences = [
      `Runs for every row ${op.event === 'INSERT' ? 'inserted into' : op.event === 'UPDATE' ? 'updated in' : 'deleted from'} ${table}, ${op.timing === 'BEFORE' ? 'before' : 'after'} the change. An error in it makes that statement fail.`,
    ];
    if (await this.binlogRestricted(id)) {
      consequences.push(
        'Binary logging is on and log_bin_trust_function_creators is off: MySQL creates triggers only for accounts with SUPER (or SET_USER_ID).',
      );
    }
    const siblings = schema.triggers.filter(
      (t) => t.table === table && t.timing === op.timing && t.event === op.event,
    );
    if (siblings.length > 0) {
      consequences.push(
        `Runs after the existing ${op.timing} ${op.event} ${siblings.length === 1 ? 'trigger' : 'triggers'} on ${table} (${siblings.map((t) => t.name).join(', ')}).`,
      );
    }
    return {
      action: op.action,
      statements: [
        `CREATE TRIGGER ${qualified(database, op.name)} ${op.timing} ${op.event} ON ${qualified(database, table)} FOR EACH ROW\n${body}`,
      ],
      risk: 'caution',
      summary: `Creates the trigger ${op.name} on ${table} (${op.timing} ${op.event}).`,
      consequences,
      typedConfirmation: null,
      database,
      context: database,
      name: op.name,
    };
  }

  private async planDropTrigger(id: string, op: Op<'dropTrigger'>): Promise<Plan> {
    const { database, schema } = await this.schemaFor(id, op.database);
    const name = resolve(
      schema.triggers.map((t) => t.name),
      op.name,
    );
    if (!name) throw AppError.notFound(`No trigger named "${op.name}" in ${database}.`);
    const trigger = schema.triggers.find((t) => t.name === name)!;
    return {
      action: op.action,
      statements: [`DROP TRIGGER ${qualified(database, name)}`],
      risk: 'destructive',
      summary: `Drops the trigger ${name} on ${trigger.table}.`,
      consequences: [
        `${trigger.timing} ${trigger.event} on ${trigger.table} no longer runs it. Its definition is lost; table data is not changed.`,
      ],
      typedConfirmation: null,
      database,
      context: database,
      name,
    };
  }

  // -------------------------------------------------------------------------
  // Helpers
  // -------------------------------------------------------------------------

  private assertWritable(id: string): void {
    if (this.connections.isReadOnly(id)) {
      throw new AppError(
        'READ_ONLY',
        'This connection is read-only, so it cannot change database objects. Edit the connection to allow changes.',
      );
    }
  }

  /** Binary logging on without log_bin_trust_function_creators: functions and triggers need SUPER. */
  private async binlogRestricted(id: string): Promise<boolean> {
    const [row] = await this.query(
      id,
      'SELECT @@log_bin AS logBin, @@log_bin_trust_function_creators AS trusted',
    );
    return num(row?.logBin) === 1 && num(row?.trusted) === 0;
  }

  private connectionDefault(id: string): string | null {
    return this.connections.list().find((p) => p.id === id)?.database ?? null;
  }

  private async resolveDatabase(id: string, name: string): Promise<DatabaseInfo> {
    const databases = await this.connections.databases(id);
    const resolved = resolve(
      databases.map((d) => d.name),
      name,
    );
    if (!resolved) throw AppError.notFound(`No database named "${name}" on this server.`);
    return databases.find((d) => d.name === resolved)!;
  }

  private async schemaFor(
    id: string,
    name: string,
  ): Promise<{ database: string; schema: DatabaseSchema }> {
    if (SYSTEM_SCHEMAS.has(name.toLowerCase())) {
      throw new AppError(
        'FORBIDDEN',
        `${name} is a MySQL system database; JARVIS does not change it.`,
      );
    }
    const { name: database, system } = await this.resolveDatabase(id, name);
    if (system) {
      throw new AppError(
        'FORBIDDEN',
        `${database} is a MySQL system database; JARVIS does not change it.`,
      );
    }
    return { database, schema: await this.connections.cachedSchema(id, database) };
  }

  private resolveTable(schema: DatabaseSchema, name: string, type: 'table' | 'view'): string {
    const resolved = resolve(
      schema.tables.filter((t) => t.type === type).map((t) => t.name),
      name,
    );
    if (!resolved) throw AppError.notFound(`No ${type} named "${name}" in ${schema.database}.`);
    return resolved;
  }

  /** Tables and views share one namespace. */
  private assertTableNameFree(schema: DatabaseSchema, name: string, except?: string): void {
    const others = schema.tables.map((t) => t.name).filter((n) => n !== except);
    if (has(others, name)) {
      const clash = resolve(others, name)!;
      const kind = schema.tables.find((t) => t.name === clash)?.type ?? 'table';
      throw conflict(`A ${kind} named "${clash}" already exists in ${schema.database}.`);
    }
  }

  private async query(id: string, sql: string): Promise<RowDataPacket[]> {
    try {
      const [rows] = await this.manager.getPool(id).query<RowDataPacket[]>(sql);
      return rows;
    } catch (error) {
      throw toQueryError(error);
    }
  }
}

/** Adds what the user can do about a refused change, keeping MySQL's own message. */
function explain(error: unknown, action: ManageOperation['action']): AppError {
  const appError = toQueryError(error);
  if (appError.code !== 'DB_QUERY_FAILED') return appError;
  const details = (appError.details ?? {}) as { errno?: number | null };
  const errno = details.errno ?? null;
  let hint: string | null = null;
  if (errno !== null && PRIVILEGE_ERRNOS.has(errno)) {
    hint = `This needs the ${REQUIRED_PRIVILEGE[action]} privilege; ask an administrator to grant it to the account JARVIS connects as.`;
  } else if (errno === 1418) {
    hint =
      'Binary logging is on, so MySQL accepts only functions declared DETERMINISTIC, NO SQL or READS SQL DATA (unless an administrator enables log_bin_trust_function_creators).';
  } else if (errno === 1419) {
    hint =
      'Binary logging is on, so creating this needs the SUPER (or SET_USER_ID) privilege, or an administrator enabling log_bin_trust_function_creators.';
  } else if (errno === 1701) {
    hint = 'Delete the rows instead, or drop the foreign keys that reference this table first.';
  }
  if (!hint) return appError;
  return new AppError('DB_QUERY_FAILED', `${appError.message} — ${hint}`, {
    details: { ...details, requiredPrivilege: REQUIRED_PRIVILEGE[action] },
    cause: error,
  });
}
