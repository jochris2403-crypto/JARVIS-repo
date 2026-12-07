import type pg from 'pg';
import {
  rowIdentity,
  type ColumnInfo,
  type DatabaseSchema,
  type PreviewStatement,
  type RowChange,
  type RowChangeFailure,
  type RowChangesApplyResult,
  type RowKey,
  type TableInfo,
  type WriteValue,
} from '@jarvis/shared';
import { pgLiteral, pgQuote, toPgQueryError } from '../db/postgres.js';
import { AppError } from '../errors/app-error.js';
import type { Logger } from '../lib/logger.js';
import {
  SLOT,
  cancelledError,
  describeChange,
  findByName,
  isDefault,
  measurePlans,
  plural,
  type Built,
  type Param,
  type PlannedChange,
} from './row-changes.service.js';

/*
 * Row editing for PostgreSQL: the same preview/apply contract as MySQL's
 * (row-changes.service.ts), in PostgreSQL's dialect. Statements use `$n` parameters
 * and `"` quoting, the table is always schema-qualified, and the transaction sets its
 * search path, statement time limit and lock wait limit with SET LOCAL, so nothing
 * outlives it. PostgreSQL has no LIMIT on UPDATE/DELETE: instead every write's row
 * count is checked against the count the user confirmed, and a difference rolls back.
 */

const KILL_GRACE_MS = 1_000;
const DISPLAY_TEXT_LIMIT = 200;
const DISPLAY_BINARY_LIMIT = 32;

/** SQLSTATEs on a write, said in terms of the change. */
const WRITE_ERRORS: Record<string, string> = {
  '23505': 'A row with the same unique key already exists.',
  '23503':
    'The change breaks a foreign key: either the value matches no row in the referenced table, or other rows still reference this row.',
  '23502': 'A NOT NULL column was given NULL.',
  '22001': 'A value is too long for its column.',
  '22003': 'A number is out of range for its column.',
  '22P02': 'A value is not valid for its column type.',
  '22007': 'A date or time is not valid for its column.',
  '22008': 'A date or time is out of range for its column.',
  '23514': 'A CHECK constraint failed.',
  '428C9': 'An identity or generated column cannot be given a value.',
  '22P05': 'A value cannot be stored in this database’s encoding.',
};

/** Timeouts, cancels, lock waits and deadlocks, which the session reports as such. */
const PASS_THROUGH = new Set(['57014', '55P03', '40P01', '57P01']);

/** `$1, $2…` in order of the slots. */
export const pgSqlFor = (built: Built) => {
  let i = 0;
  return built.template.replace(/\0/g, () => `$${++i}`);
};

function displayLiteral(param: Param): string {
  if (Buffer.isBuffer(param)) {
    const shown = param.subarray(0, DISPLAY_BINARY_LIMIT).toString('hex');
    return param.length > DISPLAY_BINARY_LIMIT
      ? `'\\x${shown}…'::bytea /* ${param.length} bytes */`
      : `'\\x${shown}'::bytea`;
  }
  if (typeof param === 'string' && param.length > DISPLAY_TEXT_LIMIT) {
    return `${pgLiteral(param.slice(0, DISPLAY_TEXT_LIMIT))}… /* ${param.length} characters */`;
  }
  return pgLiteral(param);
}

/** The statement with values inlined, for people to read. Never executed. */
export function pgDisplayFor(built: Built): string {
  let i = 0;
  return built.template.replace(/\0/g, () => displayLiteral(built.params[i++] ?? null));
}

const isAlwaysIdentity = (column: ColumnInfo) => /GENERATED ALWAYS AS IDENTITY/.test(column.extra);
const isBoolean = (column: ColumnInfo) => column.dataType === 'boolean';
const isBytea = (column: ColumnInfo) => column.dataType === 'bytea';

/** PostgreSQL warnings about the whole batch. */
export function pgTableWarnings(table: TableInfo, schema: DatabaseSchema): string[] {
  const warnings: string[] = [];
  if (table.engine === 'foreign table') {
    warnings.push(
      `${table.name} is a foreign table: whether a rollback undoes changes depends on its foreign server.`,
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

type KeyParams = (string | number | boolean)[];

/** Builds PostgreSQL statements for one table's changes from names checked against the schema. */
export class PgPlanner {
  private readonly qualified: string;
  private readonly identity: string[] | null;

  constructor(
    private readonly schema: DatabaseSchema,
    private readonly table: TableInfo,
    private readonly database: string,
  ) {
    this.qualified = `${pgQuote(database)}.${pgQuote(table.name)}`;
    this.identity = rowIdentity(table);
  }

  plan(change: RowChange, index: number): PlannedChange {
    const label = describeChange(change, index);
    const base = { change, index, warnings: [] as string[], duplicateChecks: [], cascades: [] };
    if (change.kind === 'insert') {
      const values = this.resolveValues(change.values, label);
      // The generated key, reported like MySQL's insert id.
      const serials = this.table.columns.filter((c) => c.autoIncrement);
      const returning = serials.length === 1 ? ` RETURNING ${pgQuote(serials[0]!.name)}` : '';
      const params: Param[] = [];
      const template =
        values.length === 0
          ? `INSERT INTO ${this.qualified} DEFAULT VALUES${returning}`
          : `INSERT INTO ${this.qualified} (${values.map(([c]) => pgQuote(c.name)).join(', ')}) VALUES (${values.map(([c, v]) => this.slot(c, v, params)).join(', ')})${returning}`;
      const plan: PlannedChange = {
        ...base,
        statement: { template, params },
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
      // Never ctid: it changes whenever a row is updated or the table is vacuumed full.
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
    // PostgreSQL cannot lock rows under an aggregate, so the locking count wraps a SELECT.
    const lockCount: Built = {
      template: `SELECT COUNT(*) FROM (SELECT 1 FROM ${this.qualified} WHERE ${where.template} FOR UPDATE) AS locked`,
      params: where.params,
    };
    if (change.kind === 'delete') {
      return {
        ...base,
        statement: {
          template: `DELETE FROM ${this.qualified} WHERE ${where.template}`,
          params: where.params,
        },
        count,
        lockCount,
        requestedRows: keys.length,
        cascades: this.cascades('delete', where, null),
      };
    }
    const values = this.resolveValues(change.values, label);
    if (values.length === 0) throw new AppError('BAD_REQUEST', `${label}: nothing to change.`);
    const params: Param[] = [];
    const sets = values
      .map(([column, value]) => `${pgQuote(column.name)} = ${this.slot(column, value, params)}`)
      .join(', ');
    const changed = new Set(values.map(([c]) => c.name));
    return {
      ...base,
      statement: {
        template: `UPDATE ${this.qualified} SET ${sets} WHERE ${where.template}`,
        params: [...params, ...where.params],
      },
      count,
      lockCount,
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
      if (isAlwaysIdentity(column) && !isDefault(value)) {
        throw new AppError(
          'BAD_REQUEST',
          `${label}: ${column.name} is an identity column (GENERATED ALWAYS): PostgreSQL assigns its values, so it can only be set to DEFAULT.`,
        );
      }
      if (value === null && !column.nullable) {
        throw new AppError('BAD_REQUEST', `${label}: ${column.name} cannot be NULL.`);
      }
      if (value !== null && typeof value === 'object' && 'hex' in value && !isBytea(column)) {
        throw new AppError(
          'BAD_REQUEST',
          `${label}: ${column.name} is not a bytea column, so it cannot take binary data.`,
        );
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
        const column = findByName(this.table.columns, name);
        const value = entry[1];
        // Booleans stay booleans for boolean keys; elsewhere they mean 1 and 0.
        return typeof value === 'boolean' && column && !isBoolean(column) ? Number(value) : value;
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
        template: `${pgQuote(identity[0]!)} IN (${keys.map(() => SLOT).join(', ')})`,
        params,
      };
    }
    const tuple = `(${identity.map(() => SLOT).join(', ')})`;
    return {
      template: `(${identity.map(pgQuote).join(', ')}) IN (${keys.map(() => tuple).join(', ')})`,
      params,
    };
  }

  /** `DEFAULT` is a keyword, not a value; everything else is a bound parameter. */
  private slot(column: ColumnInfo, value: WriteValue, params: Param[]): string {
    if (isDefault(value)) return 'DEFAULT';
    params.push(toPgParam(column, value));
    return SLOT;
  }

  /** For an insert: every unique key whose columns are all given, to look for an existing row. */
  private duplicateChecks(values: [ColumnInfo, WriteValue][]): PlannedChange['duplicateChecks'] {
    const given = new Map(
      values.filter(([, v]) => v !== null && !isDefault(v)).map(([c, v]) => [c.name, [c, v]]),
    );
    const checks: PlannedChange['duplicateChecks'] = [];
    for (const index of this.table.indexes) {
      if (!index.unique || index.columns.some((p) => p.name === null || p.subPart !== null))
        continue;
      const names = index.columns.map((p) => p.name!);
      if (!names.every((n) => given.has(n))) continue;
      const params = names.map((n) => {
        const [column, value] = given.get(n)! as [ColumnInfo, WriteValue];
        return toPgParam(column, value);
      });
      checks.push({
        label: names.map((n, i) => `${n} = ${displayLiteral(params[i]!)}`).join(', '),
        count: {
          template: `SELECT COUNT(*) FROM ${this.qualified} WHERE ${names.map((n) => `${pgQuote(n)} = ${SLOT}`).join(' AND ')}`,
          params,
        },
      });
    }
    return checks;
  }

  /** Foreign keys in this schema that point at the affected rows. */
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
        const childCols = fk.columns.map(pgQuote).join(', ');
        const parentCols = fk.referencedColumns.map(pgQuote).join(', ');
        const tuple = (cols: string, n: number) => (n > 1 ? `(${cols})` : cols);
        found.push({
          table: child.name,
          constraint: fk.name,
          action: (event === 'delete' ? fk.onDelete : fk.onUpdate).toUpperCase(),
          count: {
            template: `SELECT COUNT(*) FROM ${pgQuote(this.database)}.${pgQuote(child.name)} WHERE ${tuple(childCols, fk.columns.length)} IN (SELECT ${parentCols} FROM ${this.qualified} WHERE ${where.template})`,
            params: where.params,
          },
        });
      }
    }
    return found;
  }
}

/**
 * A write value as a bound parameter. Parameters go untyped, so PostgreSQL reads each as
 * its column's type: text carries numerics, timestamps (with or without zone), uuids,
 * enums, json/jsonb and array literals (`{a,b}`) exactly as typed.
 */
export function toPgParam(column: ColumnInfo, value: WriteValue): Param {
  if (value === null) return null;
  if (typeof value === 'object') {
    if ('hex' in value) return Buffer.from(value.hex, 'hex');
    throw new AppError('BAD_REQUEST', 'DEFAULT can only be used as a whole value.');
  }
  if (isBoolean(column)) {
    if (typeof value === 'boolean') return value;
    // The browser's boolean control sends 1 / 0, as for MySQL's TINYINT(1).
    if (value === 1 || value === 0) return value === 1;
    return value;
  }
  if (typeof value === 'boolean') return value ? 1 : 0;
  return value;
}

interface PgSession {
  connectionId: string;
  pid: number | null;
  cancelled: boolean;
  timedOut: boolean;
}

/** Runs PostgreSQL previews and applies on dedicated sessions. */
export class PgRowChangesRunner {
  private readonly running = new Map<string, PgSession>();

  constructor(
    private readonly pool: (connectionId: string) => pg.Pool,
    private readonly logger: Logger,
    private readonly timeoutMs: number,
  ) {}

  has(executionId: string): boolean {
    return this.running.has(executionId);
  }

  async preview(input: {
    connectionId: string;
    database: string;
    executionId: string;
    plans: PlannedChange[];
  }): Promise<PreviewStatement[]> {
    // Counting only reads: a read-only transaction, rolled back.
    return this.withSession(input, 'read', (client, session) =>
      measurePlans(input.plans, {
        count: (built) => this.count(client, session, built),
        sqlFor: pgSqlFor,
        displayFor: pgDisplayFor,
        engineLabel: 'PostgreSQL',
      }),
    );
  }

  async apply(input: {
    connectionId: string;
    database: string;
    executionId: string;
    plans: PlannedChange[];
    expected: number[];
  }): Promise<RowChangesApplyResult['results']> {
    return this.withSession(input, 'write', async (client, session) => {
      const done: RowChangesApplyResult['results'] = [];
      for (const plan of input.plans) {
        done.push(await this.applyOne(client, session, plan, input.expected[plan.index]!));
      }
      return done;
    });
  }

  /** Stops a running preview or apply (the transaction rolls back). */
  async cancel(executionId: string): Promise<boolean> {
    const session = this.running.get(executionId);
    if (!session) return false;
    session.cancelled = true;
    await this.kill(executionId, session);
    return true;
  }

  private async count(client: pg.PoolClient, session: PgSession, built: Built): Promise<number> {
    if (session.cancelled) throw cancelledError();
    const { rows } = await client.query({
      text: pgSqlFor(built),
      values: built.params,
      rowMode: 'array',
    });
    return Number((rows[0] as unknown[] | undefined)?.[0] ?? 0);
  }

  private async applyOne(
    client: pg.PoolClient,
    session: PgSession,
    plan: PlannedChange,
    expected: number,
  ): Promise<RowChangesApplyResult['results'][number]> {
    const failure = (extra: Partial<RowChangeFailure> = {}): RowChangeFailure => ({
      changeId: plan.change.id,
      changeIndex: plan.index,
      ...extra,
    });
    const label = describeChange(plan.change, plan.index);
    const conflict = (actual: number, after: boolean) =>
      new AppError(
        'CONFLICT',
        after
          ? `${label}: the preview found ${plural(expected, 'matching row')}, but the statement changed ${actual}. Nothing was saved. Review the changes again.`
          : `${label}: the preview found ${plural(expected, 'matching row')}, now there ${actual === 1 ? 'is' : 'are'} ${actual}. The data changed in the meantime; nothing was saved. Review the changes again.`,
        { details: failure({ expected, actual }) },
      );
    try {
      if (plan.lockCount) {
        // Locks the rows until COMMIT, so nothing can change them between check and write.
        const actual = await this.count(client, session, plan.lockCount);
        if (actual !== expected) throw conflict(actual, false);
        // MySQL's LIMIT bounds a write to the rows chosen; here a key that matches more
        // (e.g. a partial unique index) is refused instead, even if the preview showed it.
        if (actual > plan.requestedRows) {
          throw new AppError(
            'CONFLICT',
            `${label}: the key matches ${plural(actual, 'row')}, more than the ${plan.requestedRows} chosen. Nothing was saved.`,
            { details: failure({ expected: plan.requestedRows, actual }) },
          );
        }
      } else if (expected !== 1) {
        throw new AppError('BAD_REQUEST', `${label}: an insert always adds one row.`, {
          details: failure({ expected, actual: 1 }),
        });
      }
      if (session.cancelled) throw cancelledError();
      const result = await client.query({
        text: pgSqlFor(plan.statement),
        values: plan.statement.params,
        rowMode: 'array',
      });
      const affected = result.rowCount ?? 0;
      // No LIMIT in PostgreSQL's UPDATE/DELETE: a write that reached other rows than
      // the locked ones is refused here instead, and the whole batch rolls back.
      if (plan.lockCount && affected !== expected) throw conflict(affected, true);
      const returned = plan.change.kind === 'insert' ? (result.rows[0] as unknown[])?.[0] : null;
      return {
        changeId: plan.change.id,
        kind: plan.change.kind,
        affectedRows: affected,
        // PostgreSQL counts matched rows only; it does not say which values changed.
        changedRows: null,
        insertId: typeof returned === 'number' || typeof returned === 'string' ? returned : null,
      };
    } catch (error) {
      if (error instanceof AppError) throw error;
      const e = error as { code?: string; message?: string; detail?: string; column?: string };
      if (!e.code || PASS_THROUGH.has(e.code) || !/^[0-9A-Z]{5}$/.test(e.code)) throw error;
      const hint = WRITE_ERRORS[e.code] ?? '';
      const detail = e.detail ? ` ${e.detail}` : '';
      throw new AppError(
        'DB_QUERY_FAILED',
        `${label} failed: ${hint ? `${hint} ` : ''}PostgreSQL said: ${e.message ?? 'error'}.${detail} Nothing was saved.`,
        { details: failure({ mysqlCode: null, sqlState: e.code }), cause: error },
      );
    }
  }

  // ── Session with time limits and cancellation ──

  private async withSession<T>(
    input: { connectionId: string; database: string; executionId: string },
    mode: 'read' | 'write',
    work: (client: pg.PoolClient, session: PgSession) => Promise<T>,
  ): Promise<T> {
    if (this.running.has(input.executionId)) {
      throw new AppError('CONFLICT', 'These changes are already being processed.');
    }
    let client: pg.PoolClient;
    try {
      client = await this.pool(input.connectionId).connect();
    } catch (error) {
      throw toPgQueryError(error);
    }
    const pid = (client as unknown as { processID?: number }).processID ?? null;
    const session: PgSession = {
      connectionId: input.connectionId,
      pid,
      cancelled: false,
      timedOut: false,
    };
    this.running.set(input.executionId, session);
    const timer = setTimeout(() => {
      session.timedOut = true;
      void this.kill(input.executionId, session);
    }, this.timeoutMs + KILL_GRACE_MS);
    try {
      // Integers computed here, never user input. Lock waits give up before the time limit.
      const ms = Math.max(1, Math.floor(this.timeoutMs));
      await client.query(mode === 'read' ? 'BEGIN READ ONLY' : 'BEGIN');
      await client.query(`SET LOCAL search_path TO ${pgQuote(input.database)}, public`);
      await client.query(`SET LOCAL statement_timeout = ${ms}`);
      await client.query(`SET LOCAL lock_timeout = ${Math.max(1, Math.floor(ms * 0.9))}`);
      const result = await work(client, session);
      if (session.cancelled) throw cancelledError();
      if (session.timedOut) throw this.timeoutError();
      await client.query(mode === 'read' ? 'ROLLBACK' : 'COMMIT');
      return result;
    } catch (error) {
      // The session is discarded too, which would also roll back.
      await client.query('ROLLBACK').catch(() => undefined);
      if (session.cancelled) throw cancelledError();
      const code = (error as { code?: string }).code;
      if (session.timedOut || (code === '57014' && /statement timeout/i.test(String(error)))) {
        throw this.timeoutError();
      }
      if (code === '55P03') {
        throw new AppError(
          'QUERY_TIMEOUT',
          'Another session is holding a lock on these rows. Nothing was saved; try again shortly.',
        );
      }
      if (error instanceof AppError) throw error;
      throw toPgQueryError(error);
    } finally {
      clearTimeout(timer);
      this.running.delete(input.executionId);
      // Never back to the pool: nothing from this transaction can leak into another use.
      client.release(true);
    }
  }

  private async kill(executionId: string, session: PgSession): Promise<void> {
    if (this.running.get(executionId) !== session || !Number.isSafeInteger(session.pid)) return;
    try {
      // The pid comes from the driver, never from the request; it is bound as a value anyway.
      await this.pool(session.connectionId).query('SELECT pg_cancel_backend($1)', [session.pid]);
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
