import mysql, { type PoolConnection, type RowDataPacket } from 'mysql2/promise';
import {
  getEngine,
  rowIdentity,
  type ColumnInfo,
  type DatabaseSchema,
  type PreviewStatement,
  type RowChange,
  type RowChangeFailure,
  type RowChangesApplyResult,
  type RowChangesPreview,
  type RowKey,
  type TableInfo,
  type WriteValue,
} from '@jarvis/shared';
import type { ConnectionManager } from '../db/connection-manager.js';
import { toQueryError } from '../db/mysql-errors.js';
import { AppError } from '../errors/app-error.js';
import type { Logger } from '../lib/logger.js';
import { DEFAULT_QUERY_TIMEOUT_MS } from '../query/executor.js';
import { quoteIdentifier } from '../query/identifiers.js';
import type { ConnectionService } from './connection.service.js';
import { PgPlanner, PgRowChangesRunner, pgTableWarnings } from './pg-row-changes.js';

/** Where a bound value goes while a statement is built. NUL cannot occur in a quoted identifier. */
export const SLOT = '\0';
const KILL_GRACE_MS = 1_000;
/** Engines whose changes a ROLLBACK undoes. */
const TRANSACTIONAL_ENGINES = new Set(['innodb', 'ndb', 'ndbcluster']);
/** Longest value shown in the readable statement. */
const DISPLAY_TEXT_LIMIT = 200;
const DISPLAY_BINARY_LIMIT = 32;

export type Param = string | number | boolean | Buffer | null;

/** A statement with `\0` where each bound value goes. */
export interface Built {
  template: string;
  params: Param[];
}

export interface PlannedChange {
  change: RowChange;
  index: number;
  statement: Built;
  /** COUNT(*) of the rows an update/delete addresses; null for inserts. */
  count: Built | null;
  requestedRows: number;
  warnings: string[];
  /** For inserts: unique keys fully given, to check for an existing row. */
  duplicateChecks: { label: string; count: Built }[];
  /** Child tables reached through foreign keys (deletes, or updates of referenced columns). */
  cascades: { table: string; constraint: string; action: string; count: Built }[];
  /** PostgreSQL: the count that also locks the rows (it cannot lock under an aggregate). */
  lockCount?: Built;
}

/** What measuring a plan needs from an engine. */
export interface MeasureOps {
  count: (built: Built) => Promise<number>;
  sqlFor: (built: Built) => string;
  displayFor: (built: Built) => string;
  /** Who refuses a change a foreign key restricts, e.g. "MySQL". */
  engineLabel: string;
}

interface Session {
  connectionId: string;
  threadId: number;
  cancelled: boolean;
  timedOut: boolean;
}

/** MySQL errors on a write, said in terms of the change. */
const WRITE_ERRORS: Record<number, string> = {
  1062: 'A row with the same unique key already exists.',
  1451: 'Other rows reference this row through a foreign key, so MySQL refused the change.',
  1452: 'The value does not match any row in the referenced table (foreign key).',
  1048: 'A NOT NULL column was given NULL.',
  1406: 'A value is too long for its column.',
  1264: 'A number is out of range for its column.',
  1366: 'A value is not valid for its column type.',
  1292: 'A date, time or number is not valid for its column.',
  3819: 'A CHECK constraint failed.',
};

/** Interruptions and lock timeouts, which withSession reports as such. */
const PASS_THROUGH_ERRNOS = new Set([1317, 1205, 3024]);

const sqlFor = (built: Built) => built.template.replaceAll(SLOT, '?');

function displayLiteral(param: Param): string {
  if (Buffer.isBuffer(param)) {
    const shown = param.subarray(0, DISPLAY_BINARY_LIMIT).toString('hex');
    return param.length > DISPLAY_BINARY_LIMIT
      ? `X'${shown}…' /* ${param.length} bytes */`
      : `X'${shown}'`;
  }
  if (typeof param === 'string' && param.length > DISPLAY_TEXT_LIMIT) {
    return `${mysql.escape(param.slice(0, DISPLAY_TEXT_LIMIT))}… /* ${param.length} characters */`;
  }
  return mysql.escape(param);
}

/** The statement with values inlined, for people to read. Never executed. */
function displayFor(built: Built): string {
  let i = 0;
  return built.template.replace(/\0/g, () => displayLiteral(built.params[i++] ?? null));
}

export function findByName<T extends { name: string }>(items: T[], name: string): T | undefined {
  const lower = name.toLowerCase();
  return items.find((i) => i.name === name) ?? items.find((i) => i.name.toLowerCase() === lower);
}

export function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

export function describeChange(change: RowChange, index: number): string {
  const what =
    change.kind === 'insert' ? 'insert' : `${change.kind} of ${plural(change.keys.length, 'row')}`;
  return `Change ${index + 1} (${what})`;
}

/**
 * Inserts, updates and deletes rows of one table (PROMPT.md §10, §14).
 *
 * Every table and column name is resolved against the introspected schema before it is
 * quoted into SQL, and every value is a bound parameter. Rows are addressed by their
 * identifying key (`rowIdentity`). Preview counts what each statement will touch;
 * apply runs the whole batch in one transaction, re-counting first, and rolls back on
 * any difference or error. Both run on a dedicated session with the query time limit,
 * which is destroyed afterwards so no transaction or session setting can leak.
 */
export class RowChangesService {
  private readonly running = new Map<string, Session>();
  /** PostgreSQL's dialect and sessions; other engines are refused in plan(). */
  private readonly pg: PgRowChangesRunner;

  constructor(
    private readonly connections: ConnectionService,
    private readonly manager: ConnectionManager,
    private readonly logger: Logger,
    private readonly timeoutMs: number = DEFAULT_QUERY_TIMEOUT_MS,
  ) {
    this.pg = new PgRowChangesRunner((id) => manager.getPg(id), logger, timeoutMs);
  }

  async preview(input: {
    connectionId: string;
    database: string;
    table: string;
    changes: RowChange[];
    executionId: string;
  }): Promise<RowChangesPreview> {
    const { table, schema, plans, engine } = await this.plan(input);
    const started = performance.now();
    if (engine === 'postgres') {
      const statements = await this.pg.preview({ ...input, plans });
      return {
        table: table.name,
        statements,
        warnings: pgTableWarnings(table, schema),
        durationMs: Math.round(performance.now() - started),
      };
    }
    const statements = await this.withSession(input.connectionId, input.executionId, (conn) =>
      measurePlans(plans, {
        count: (built) => countRows(conn, built),
        sqlFor,
        displayFor,
        engineLabel: 'MySQL',
      }),
    );
    return {
      table: table.name,
      statements,
      warnings: tableWarnings(table, schema),
      durationMs: Math.round(performance.now() - started),
    };
  }

  async apply(input: {
    connectionId: string;
    database: string;
    table: string;
    changes: RowChange[];
    expected: number[];
    confirm: boolean;
    executionId: string;
  }): Promise<RowChangesApplyResult> {
    const { table, plans, engine } = await this.plan(input);
    if (!input.confirm) {
      throw new AppError(
        'CONFIRMATION_REQUIRED',
        'Review the changes and confirm them before they are applied.',
      );
    }
    const started = performance.now();
    const results =
      engine === 'postgres'
        ? await this.pg.apply({ ...input, plans })
        : await this.withSession(input.connectionId, input.executionId, async (conn) => {
            await conn.query('START TRANSACTION');
            try {
              const done: RowChangesApplyResult['results'] = [];
              for (const plan of plans) {
                done.push(await this.applyOne(conn, plan, input.expected[plan.index]!));
              }
              await conn.query('COMMIT');
              return done;
            } catch (error) {
              // The session is destroyed afterwards too, which would also roll back.
              await conn.query('ROLLBACK').catch(() => undefined);
              throw error;
            }
          });
    this.logger.info('Row changes applied', {
      connectionId: input.connectionId,
      table: table.name,
      changes: plans.length,
    });
    return { table: table.name, results, durationMs: Math.round(performance.now() - started) };
  }

  /** Stops a running preview or apply (the transaction rolls back). */
  async cancel(executionId: string): Promise<boolean> {
    if (this.pg.has(executionId)) return this.pg.cancel(executionId);
    const session = this.running.get(executionId);
    if (!session) return false;
    session.cancelled = true;
    await this.kill(executionId, session);
    return true;
  }

  // ── Planning: validate against the schema and build the SQL ──

  private async plan(input: {
    connectionId: string;
    database: string;
    table: string;
    changes: RowChange[];
  }): Promise<{
    table: TableInfo;
    schema: DatabaseSchema;
    plans: PlannedChange[];
    engine: 'mysql' | 'postgres';
  }> {
    if (this.connections.isReadOnly(input.connectionId)) {
      throw new AppError(
        'READ_ONLY',
        'This connection is read-only, so rows cannot be changed. Edit the connection to allow changes.',
      );
    }
    // Each engine plans in its own dialect; Cassandra rows are edited with CQL for now.
    const engine = this.connections.engine(input.connectionId);
    if (engine !== 'mysql' && engine !== 'postgres') {
      throw new AppError(
        'BAD_REQUEST',
        `Editing rows is available for MySQL and PostgreSQL connections, not ${getEngine(engine).label} yet.`,
      );
    }
    const schema = await this.connections.cachedSchema(input.connectionId, input.database);
    const table = findByName(schema.tables, input.table);
    if (!table) throw AppError.notFound(`No table named "${input.table}" in ${input.database}`);
    if (table.type !== 'table') {
      throw new AppError('BAD_REQUEST', `${table.name} is a view; its rows cannot be edited here.`);
    }
    const ids = new Set<string>();
    for (const change of input.changes) {
      if (ids.has(change.id)) throw new AppError('BAD_REQUEST', 'Change ids must be unique.');
      ids.add(change.id);
    }
    const planner =
      engine === 'postgres'
        ? new PgPlanner(schema, table, input.database)
        : new Planner(schema, table, input.database);
    const plans = input.changes.map((change, index) => planner.plan(change, index));
    return { table, schema, plans, engine };
  }

  // ── Apply ──

  private async applyOne(
    conn: PoolConnection,
    plan: PlannedChange,
    expected: number,
  ): Promise<RowChangesApplyResult['results'][number]> {
    const failure = (extra: Partial<RowChangeFailure> = {}): RowChangeFailure => ({
      changeId: plan.change.id,
      changeIndex: plan.index,
      ...extra,
    });
    const label = describeChange(plan.change, plan.index);
    try {
      if (plan.count) {
        // Locks the rows until COMMIT, so nothing can change them between check and write.
        const actual = await countRows(conn, {
          template: `${plan.count.template} FOR UPDATE`,
          params: plan.count.params,
        });
        if (actual !== expected) {
          throw new AppError(
            'CONFLICT',
            `${label}: the preview found ${plural(expected, 'matching row')}, now there ${actual === 1 ? 'is' : 'are'} ${actual}. The data changed in the meantime; nothing was saved. Review the changes again.`,
            { details: failure({ expected, actual }) },
          );
        }
      } else if (expected !== 1) {
        throw new AppError('BAD_REQUEST', `${label}: an insert always adds one row.`, {
          details: failure({ expected, actual: 1 }),
        });
      }
      const [header] = await conn.execute(sqlFor(plan.statement), plan.statement.params);
      const ok = header as {
        affectedRows?: number;
        changedRows?: number;
        insertId?: number | string;
        info?: string;
      };
      return {
        changeId: plan.change.id,
        kind: plan.change.kind,
        affectedRows: ok.affectedRows ?? 0,
        changedRows:
          plan.change.kind === 'update' &&
          typeof ok.changedRows === 'number' &&
          /Changed:/.test(ok.info ?? '')
            ? ok.changedRows
            : null,
        insertId: plan.change.kind === 'insert' && ok.insertId ? ok.insertId : null,
      };
    } catch (error) {
      if (error instanceof AppError) throw error;
      const e = error as { errno?: number; code?: string; sqlMessage?: string };
      if (e.errno !== undefined && PASS_THROUGH_ERRNOS.has(e.errno)) throw error;
      if (e.code && !e.sqlMessage) throw error;
      const hint = (e.errno !== undefined && WRITE_ERRORS[e.errno]) || '';
      throw new AppError(
        'DB_QUERY_FAILED',
        `${label} failed: ${hint ? `${hint} ` : ''}MySQL said: ${e.sqlMessage ?? 'error'}. Nothing was saved.`,
        { details: failure({ mysqlCode: e.code ?? null }), cause: error },
      );
    }
  }

  // ── Session with time limit and cancellation (mirrors QueryExecutor) ──

  private async withSession<T>(
    connectionId: string,
    executionId: string,
    work: (conn: PoolConnection) => Promise<T>,
  ): Promise<T> {
    if (this.running.has(executionId)) {
      throw new AppError('CONFLICT', 'These changes are already being processed.');
    }
    const pool = this.manager.getPool(connectionId);
    let conn: PoolConnection;
    try {
      conn = await pool.getConnection();
    } catch (error) {
      throw toQueryError(error);
    }
    const session: Session = {
      connectionId,
      threadId: conn.threadId,
      cancelled: false,
      timedOut: false,
    };
    try {
      // Integers computed here, never user input. Lock waits give up before the time limit.
      const ms = Math.floor(this.timeoutMs);
      await conn.query(`SET SESSION max_execution_time = ${ms}`);
      await conn.query(
        `SET SESSION innodb_lock_wait_timeout = ${Math.max(1, Math.floor(ms / 1000))}`,
      );
    } catch (error) {
      conn.destroy();
      throw toQueryError(error);
    }

    this.running.set(executionId, session);
    const timer = setTimeout(() => {
      session.timedOut = true;
      void this.kill(executionId, session);
    }, this.timeoutMs + KILL_GRACE_MS);
    try {
      const result = await work(conn);
      if (session.cancelled) throw cancelledError();
      if (session.timedOut) throw this.timeoutError();
      return result;
    } catch (error) {
      if (session.cancelled) throw cancelledError();
      const code = (error as { code?: string }).code;
      if (session.timedOut || code === 'ER_QUERY_TIMEOUT') throw this.timeoutError();
      if (code === 'ER_LOCK_WAIT_TIMEOUT') {
        throw new AppError(
          'QUERY_TIMEOUT',
          'Another session is holding a lock on these rows. Nothing was saved; try again shortly.',
        );
      }
      throw toQueryError(error);
    } finally {
      clearTimeout(timer);
      this.running.delete(executionId);
      // Never back to the pool: the session settings and any open transaction die with it.
      conn.destroy();
    }
  }

  private async kill(executionId: string, session: Session): Promise<void> {
    if (this.running.get(executionId) !== session || !Number.isSafeInteger(session.threadId))
      return;
    try {
      // The thread id is an integer from the driver, never user input.
      await this.manager.getPool(session.connectionId).query(`KILL QUERY ${session.threadId}`);
    } catch (error) {
      this.logger.warn('Could not stop row changes', { executionId, error });
    }
  }

  private timeoutError(): AppError {
    return new AppError(
      'QUERY_TIMEOUT',
      `The changes were stopped after ${Math.round(this.timeoutMs / 1000)} seconds and rolled back.`,
    );
  }
}

export function cancelledError(): AppError {
  return new AppError('QUERY_CANCELLED', 'Cancelled. Nothing was saved.');
}

/**
 * Preview: counts what each planned statement will touch right now, and explains it.
 * Shared by the engines; only how a count runs and how SQL reads differ.
 */
export async function measurePlans(
  plans: PlannedChange[],
  ops: MeasureOps,
): Promise<PreviewStatement[]> {
  const statements: PreviewStatement[] = [];
  for (const plan of plans) {
    const warnings = [...plan.warnings];
    let matchedRows = 1;
    if (plan.count) {
      matchedRows = await ops.count(plan.count);
      if (matchedRows === 0) {
        warnings.push(
          plan.requestedRows === 1
            ? 'No row matches this key any more: it was changed or deleted since it was loaded. Nothing will be changed.'
            : 'None of these rows exist any more: nothing will be changed.',
        );
      } else if (matchedRows < plan.requestedRows) {
        warnings.push(
          `Only ${matchedRows} of ${plan.requestedRows} rows still exist; the others were changed or deleted since they were loaded.`,
        );
      } else if (matchedRows > plan.requestedRows) {
        warnings.push(`Matches ${matchedRows} rows, more than the ${plan.requestedRows} chosen.`);
      }
    }
    for (const check of plan.duplicateChecks) {
      if ((await ops.count(check.count)) > 0) {
        warnings.push(
          `A row with ${check.label} already exists: the insert will fail (duplicate key).`,
        );
      }
    }
    const cascades: PreviewStatement['cascades'] = [];
    for (const cascade of plan.cascades) {
      const rows = await ops.count(cascade.count);
      if (rows === 0) continue;
      cascades.push({
        table: cascade.table,
        constraint: cascade.constraint,
        action: cascade.action,
        rows,
      });
      const target = `${plural(rows, 'row')} in ${cascade.table}`;
      if (cascade.action === 'CASCADE') {
        warnings.push(
          plan.change.kind === 'delete'
            ? `Also deletes ${target} (${cascade.constraint} ON DELETE CASCADE), and anything that cascades from them.`
            : `Also updates ${target} (${cascade.constraint} ON UPDATE CASCADE).`,
        );
      } else if (cascade.action === 'SET NULL' || cascade.action === 'SET DEFAULT') {
        warnings.push(
          `Sets the foreign key of ${target} to ${cascade.action.slice(4)} (${cascade.constraint}).`,
        );
      } else {
        warnings.push(
          `${target} reference ${rows === 1 ? 'this row' : 'these rows'} (${cascade.constraint}, ${cascade.action}): ${ops.engineLabel} will refuse the change.`,
        );
      }
    }
    statements.push({
      changeId: plan.change.id,
      kind: plan.change.kind,
      sql: ops.sqlFor(plan.statement),
      displaySql: ops.displayFor(plan.statement),
      requestedRows: plan.requestedRows,
      matchedRows,
      cascades,
      warnings,
    });
  }
  return statements;
}

async function countRows(conn: PoolConnection, built: Built): Promise<number> {
  const [rows] = await conn.execute<RowDataPacket[]>(
    { sql: sqlFor(built), rowsAsArray: true },
    built.params,
  );
  return Number((rows[0] as unknown as unknown[] | undefined)?.[0] ?? 0);
}

function tableWarnings(table: TableInfo, schema: DatabaseSchema): string[] {
  const warnings: string[] = [];
  if (table.engine && !TRANSACTIONAL_ENGINES.has(table.engine.toLowerCase())) {
    warnings.push(
      `${table.name} uses the ${table.engine} engine, which has no transactions: if a change fails, the changes before it stay saved.`,
    );
  }
  const triggers = schema.triggers.filter((t) => t.table === table.name);
  if (triggers.length > 0) {
    warnings.push(
      `${plural(triggers.length, 'trigger')} on ${table.name} (${triggers.map((t) => t.name).join(', ')}) will also run.`,
    );
  }
  return warnings;
}

/** Builds the statements for one table's changes from names checked against the schema. */
class Planner {
  private readonly qualified: string;
  private readonly identity: string[] | null;

  constructor(
    private readonly schema: DatabaseSchema,
    private readonly table: TableInfo,
    private readonly database: string,
  ) {
    this.qualified = `${quoteIdentifier(database)}.${quoteIdentifier(table.name)}`;
    this.identity = rowIdentity(table);
  }

  plan(change: RowChange, index: number): PlannedChange {
    const label = describeChange(change, index);
    const base = { change, index, warnings: [] as string[], duplicateChecks: [], cascades: [] };
    if (change.kind === 'insert') {
      const values = this.resolveValues(change.values, label);
      const columns = values.map(([c]) => quoteIdentifier(c.name)).join(', ');
      const params: Param[] = [];
      const slots = values.map(([, v]) => this.slot(v, params)).join(', ');
      const plan: PlannedChange = {
        ...base,
        statement: {
          template: `INSERT INTO ${this.qualified} (${columns}) VALUES (${slots})`,
          params,
        },
        count: null,
        requestedRows: 1,
        duplicateChecks: this.duplicateChecks(values),
      };
      for (const column of this.table.columns) {
        const given = values.find(([c]) => c.name === column.name)?.[1];
        const usesDefault = given === undefined || isDefault(given);
        if (
          usesDefault &&
          !column.nullable &&
          column.defaultValue === null &&
          !column.autoIncrement &&
          !column.generated
        ) {
          plan.warnings.push(`${column.name} is NOT NULL and has no default: give it a value.`);
        }
      }
      return plan;
    }

    const identity = this.identity;
    if (!identity) {
      throw new AppError(
        'BAD_REQUEST',
        `${this.table.name} has no primary key or NOT NULL unique key, so its rows cannot be addressed one by one.`,
      );
    }
    const keys = this.resolveKeys(change.keys, identity, label);
    const where = this.keyWhere(identity, keys);
    const count: Built = {
      template: `SELECT COUNT(*) FROM ${this.qualified} WHERE ${where.template}`,
      params: where.params,
    };
    // LIMIT: even a wrong key can never touch more rows than were chosen.
    const limit = ` LIMIT ${keys.length}`;
    if (change.kind === 'delete') {
      return {
        ...base,
        statement: {
          template: `DELETE FROM ${this.qualified} WHERE ${where.template}${limit}`,
          params: where.params,
        },
        count,
        requestedRows: keys.length,
        cascades: this.cascades('delete', where, null),
      };
    }
    const values = this.resolveValues(change.values, label);
    if (values.length === 0) throw new AppError('BAD_REQUEST', `${label}: nothing to change.`);
    const params: Param[] = [];
    const sets = values
      .map(([column, value]) => `${quoteIdentifier(column.name)} = ${this.slot(value, params)}`)
      .join(', ');
    const changed = new Set(values.map(([c]) => c.name));
    return {
      ...base,
      statement: {
        template: `UPDATE ${this.qualified} SET ${sets} WHERE ${where.template}${limit}`,
        params: [...params, ...where.params],
      },
      count,
      requestedRows: keys.length,
      cascades: this.cascades('update', where, changed),
    };
  }

  private resolveValues(
    values: Record<string, WriteValue>,
    label: string,
  ): [ColumnInfo, WriteValue][] {
    const seen = new Set<string>();
    return Object.entries(values).map(([name, value]) => {
      const column = findByName(this.table.columns, name);
      if (!column) throw AppError.notFound(`${label}: ${this.table.name} has no column "${name}".`);
      if (seen.has(column.name))
        throw new AppError('BAD_REQUEST', `${label}: ${column.name} is given twice.`);
      seen.add(column.name);
      if (column.generated) {
        throw new AppError(
          'BAD_REQUEST',
          `${label}: ${column.name} is a generated column and cannot be written.`,
        );
      }
      if (value === null && !column.nullable) {
        throw new AppError('BAD_REQUEST', `${label}: ${column.name} cannot be NULL.`);
      }
      return [column, value];
    });
  }

  private resolveKeys(keys: RowKey[], identity: string[], label: string): KeyParams[] {
    const unique = new Map<string, KeyParams>();
    for (const key of keys) {
      const entries = Object.entries(key);
      if (entries.length !== identity.length) {
        throw new AppError(
          'BAD_REQUEST',
          `${label}: rows are identified by ${identity.join(', ')}.`,
        );
      }
      const values = identity.map((name) => {
        const entry =
          entries.find(([k]) => k === name) ??
          entries.find(([k]) => k.toLowerCase() === name.toLowerCase());
        if (!entry)
          throw new AppError('BAD_REQUEST', `${label}: the key needs ${identity.join(', ')}.`);
        const value = entry[1];
        return typeof value === 'boolean' ? Number(value) : value;
      });
      unique.set(JSON.stringify(values), values);
    }
    return [...unique.values()];
  }

  /** `k IN (…)` for one key column, `(a, b) IN ((…), …)` for a composite key. */
  private keyWhere(identity: string[], keys: KeyParams[]): Built {
    const params = keys.flat();
    if (identity.length === 1) {
      return {
        template: `${quoteIdentifier(identity[0]!)} IN (${keys.map(() => SLOT).join(', ')})`,
        params,
      };
    }
    const tuple = `(${identity.map(() => SLOT).join(', ')})`;
    return {
      template: `(${identity.map(quoteIdentifier).join(', ')}) IN (${keys.map(() => tuple).join(', ')})`,
      params,
    };
  }

  /** `DEFAULT` is a keyword, not a value; everything else is a bound parameter. */
  private slot(value: WriteValue, params: Param[]): string {
    if (isDefault(value)) return 'DEFAULT';
    params.push(toParam(value));
    return SLOT;
  }

  /** For an insert: every unique key whose columns are all given, to look for an existing row. */
  private duplicateChecks(values: [ColumnInfo, WriteValue][]): PlannedChange['duplicateChecks'] {
    const given = new Map(
      values.filter(([, v]) => v !== null && !isDefault(v)).map(([c, v]) => [c.name, v]),
    );
    const checks: PlannedChange['duplicateChecks'] = [];
    for (const index of this.table.indexes) {
      if (!index.unique || index.columns.some((p) => p.name === null || p.subPart !== null))
        continue;
      const names = index.columns.map((p) => p.name!);
      if (!names.every((n) => given.has(n))) continue;
      const params = names.map((n) => toParam(given.get(n)!));
      checks.push({
        label: names.map((n, i) => `${n} = ${displayLiteral(params[i]!)}`).join(', '),
        count: {
          template: `SELECT COUNT(*) FROM ${this.qualified} WHERE ${names.map((n) => `${quoteIdentifier(n)} = ${SLOT}`).join(' AND ')}`,
          params,
        },
      });
    }
    return checks;
  }

  /**
   * Foreign keys in this database that point at the affected rows. For updates only those
   * whose referenced columns are being changed matter.
   */
  private cascades(
    event: 'delete' | 'update',
    where: Built,
    changed: Set<string> | null,
  ): PlannedChange['cascades'] {
    const found: PlannedChange['cascades'] = [];
    for (const child of this.schema.tables) {
      for (const fk of child.foreignKeys) {
        if (fk.referencedSchema !== this.database || fk.referencedTable !== this.table.name)
          continue;
        if (changed && !fk.referencedColumns.some((c) => changed.has(c))) continue;
        const childCols = fk.columns.map(quoteIdentifier).join(', ');
        const parentCols = fk.referencedColumns.map(quoteIdentifier).join(', ');
        const tuple = (cols: string, n: number) => (n > 1 ? `(${cols})` : cols);
        found.push({
          table: child.name,
          constraint: fk.name,
          action: (event === 'delete' ? fk.onDelete : fk.onUpdate).toUpperCase(),
          count: {
            template: `SELECT COUNT(*) FROM ${quoteIdentifier(this.database)}.${quoteIdentifier(child.name)} WHERE ${tuple(childCols, fk.columns.length)} IN (SELECT ${parentCols} FROM ${this.qualified} WHERE ${where.template})`,
            params: where.params,
          },
        });
      }
    }
    return found;
  }
}

type KeyParams = (string | number)[];

export function isDefault(value: WriteValue): value is { default: true } {
  return typeof value === 'object' && value !== null && 'default' in value;
}

function toParam(value: Exclude<WriteValue, { default: true }> | WriteValue): Param {
  if (value === null) return null;
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (typeof value === 'object') {
    if ('hex' in value) return Buffer.from(value.hex, 'hex');
    throw new AppError('BAD_REQUEST', 'DEFAULT can only be used as a whole value.');
  }
  return value;
}
