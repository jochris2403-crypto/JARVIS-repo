import type pg from 'pg';
import {
  isPgSystemSchema,
  PG_SECURITY,
  PG_VOLATILITY,
  type ManageApplyResult,
  type ManagePreview,
  type ParsedPgManageOperation,
  type PgConstraintInfo,
  type PgFunctionInfo,
  type PgIndexInfo,
  type PgManagedSchema,
  type PgSchemaList,
  type PgSchemaObjects,
  type PgTableInfo,
  type PgTriggerInfo,
  type PgViewInfo,
} from '@jarvis/shared';
import type { ConnectionManager } from '../db/connection-manager.js';
import { pgQuote, toPgQueryError } from '../db/postgres.js';
import { AppError } from '../errors/app-error.js';
import { planPgChange, type PgPlan, type PgPlanContext } from '../query/pg-ddl.js';
import type { ConnectionService } from './connection.service.js';

/** How long a change waits for another session's lock before giving up. */
const LOCK_TIMEOUT = '30s';
/** Upper bound for one change (a rewrite of a large table can take a while). */
const STATEMENT_TIMEOUT_MS = 30 * 60_000;

type Row = Record<string, unknown>;

const str = (v: unknown): string => (v == null ? '' : String(v));
const num = (v: unknown): number => {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
};
const numOrNull = (v: unknown): number | null => (v == null ? null : num(v));
const json = <T>(v: unknown): T => (typeof v === 'string' ? (JSON.parse(v) as T) : (v as T));

const FK_ACTION: Record<string, string> = {
  a: 'NO ACTION',
  r: 'RESTRICT',
  c: 'CASCADE',
  n: 'SET NULL',
  d: 'SET DEFAULT',
};
const CONSTRAINT_KIND: Record<string, PgConstraintInfo['kind']> = {
  p: 'primary',
  u: 'unique',
  c: 'check',
  f: 'foreign',
  x: 'exclusion',
};
const VOLATILITY: Record<string, (typeof PG_VOLATILITY)[number]> = {
  i: 'IMMUTABLE',
  s: 'STABLE',
  v: 'VOLATILE',
};
const FUNCTION_KIND: Record<string, PgFunctionInfo['kind']> = {
  f: 'function',
  p: 'procedure',
  a: 'aggregate',
  w: 'window',
};

/** Trigger timing, events and level from pg_trigger.tgtype's bits. */
export function readTriggerType(
  tgtype: number,
): Pick<PgTriggerInfo, 'timing' | 'events' | 'forEach'> {
  const events: string[] = [];
  if (tgtype & 4) events.push('INSERT');
  if (tgtype & 16) events.push('UPDATE');
  if (tgtype & 8) events.push('DELETE');
  if (tgtype & 32) events.push('TRUNCATE');
  return {
    timing: tgtype & 64 ? 'INSTEAD OF' : tgtype & 2 ? 'BEFORE' : 'AFTER',
    events,
    forEach: tgtype & 1 ? 'ROW' : 'STATEMENT',
  };
}

/**
 * PostgreSQL schemas and their objects: list them, preview and apply DDL (the
 * Table Structure and Database Management workspaces for PostgreSQL connections).
 * Plans come from the pure planner in query/pg-ddl.ts, re-made from a fresh read
 * of the catalogs on apply, and run in one transaction.
 */
export class PgManageService {
  constructor(
    private readonly connections: ConnectionService,
    private readonly manager: ConnectionManager,
  ) {}

  async schemas(connectionId: string): Promise<PgSchemaList> {
    const pool = this.pool(connectionId);
    const [info, schemas, roles] = await Promise.all([
      this.info(pool),
      this.listSchemas(pool),
      this.roles(pool),
    ]);
    return { ...info, schemas, roles };
  }

  async objects(connectionId: string, schema: string): Promise<PgSchemaObjects> {
    const objects = await this.loadObjects(this.pool(connectionId), schema);
    if (!objects) throw AppError.notFound(`No schema named "${schema}" in this database.`);
    return objects;
  }

  async preview(connectionId: string, op: ParsedPgManageOperation): Promise<ManagePreview> {
    this.assertWritable(connectionId);
    const {
      name: _name,
      transactional: _transactional,
      ...preview
    } = await this.plan(connectionId, op);
    return preview;
  }

  async apply(
    connectionId: string,
    op: ParsedPgManageOperation,
    confirmation: { confirm: boolean; confirmText?: string; expectedStatements?: string[] },
  ): Promise<ManageApplyResult> {
    this.assertWritable(connectionId);
    const plan = await this.plan(connectionId, op);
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
    if (
      confirmation.expectedStatements &&
      JSON.stringify(confirmation.expectedStatements) !== JSON.stringify(plan.statements)
    ) {
      throw new AppError(
        'CONFLICT',
        'The database has changed since this preview, so the SQL would now be different. Review the new preview and apply again.',
        { details: { statements: plan.statements } },
      );
    }

    const started = performance.now();
    let warningCount = 0;
    try {
      warningCount = await this.run(connectionId, plan, 'database' in op ? op.database : 'public');
    } finally {
      // Even a failed (rolled back) change may have been partly applied outside a transaction.
      this.connections.invalidateSchema(connectionId, plan.database);
      if (op.action === 'renameSchema' || op.action === 'dropSchema') {
        this.connections.invalidateSchema(connectionId, op.name);
      }
    }
    return {
      action: op.action,
      statements: plan.statements,
      database: plan.database,
      name: plan.name,
      warningCount,
      durationMs: Math.round(performance.now() - started),
    };
  }

  // -------------------------------------------------------------------------

  /**
   * Runs the plan's statements on one session: in a transaction (all or nothing)
   * unless PostgreSQL refuses that (CONCURRENTLY), with bounded lock waits and
   * standard strings, which the planner's literals rely on.
   */
  private async run(connectionId: string, plan: PgPlan, schema: string): Promise<number> {
    const pool = this.pool(connectionId);
    let client: pg.PoolClient;
    try {
      client = await pool.connect();
    } catch (error) {
      throw toPgQueryError(error);
    }
    let warnings = 0;
    const onNotice = (notice: { severity?: string }) => {
      if (notice.severity === 'WARNING') warnings++;
    };
    client.on('notice', onNotice);
    let discard = false;
    let ran = 0;
    const local = plan.transactional ? 'LOCAL ' : '';
    const settings = [
      `SET ${local}lock_timeout = '${LOCK_TIMEOUT}'`,
      `SET ${local}statement_timeout = ${STATEMENT_TIMEOUT_MS}`,
      `SET ${local}standard_conforming_strings = on`,
      `SET ${local}search_path TO ${pgQuote(schema)}, public`,
    ];
    try {
      if (plan.transactional) {
        await client.query('BEGIN');
        try {
          for (const s of settings) await client.query(s);
          for (const text of plan.statements) {
            // The extended protocol carries exactly one statement.
            await client.query({ text, queryMode: 'extended' } as pg.QueryConfig);
            ran++;
          }
          await client.query('COMMIT');
        } catch (error) {
          await client.query('ROLLBACK').catch(() => {
            discard = true;
          });
          throw explain(error, ran, plan.statements.length, true);
        }
      } else {
        // Session settings stay with this session, so it is closed afterwards.
        discard = true;
        try {
          for (const s of settings) await client.query(s);
          for (const text of plan.statements) {
            await client.query({ text, queryMode: 'extended' } as pg.QueryConfig);
            ran++;
          }
        } catch (error) {
          throw explain(error, ran, plan.statements.length, false);
        }
      }
    } finally {
      client.off('notice', onNotice);
      client.release(discard);
    }
    return warnings;
  }

  private async plan(connectionId: string, op: ParsedPgManageOperation): Promise<PgPlan> {
    const pool = this.pool(connectionId);
    const schema = 'database' in op ? op.database : null;
    const [info, schemas, roles, objects] = await Promise.all([
      this.info(pool),
      this.listSchemas(pool),
      op.action === 'createSchema' ? this.roles(pool) : Promise.resolve([]),
      schema !== null && !isPgSystemSchema(schema)
        ? this.loadObjects(pool, schema)
        : Promise.resolve(null),
    ]);
    const ctx: PgPlanContext = {
      database: info.database,
      currentUser: info.currentUser,
      serverVersion: info.serverVersion,
      schemas,
      roles,
      objects,
    };
    if (
      op.action === 'pgAddForeignKey' &&
      op.referencedSchema !== undefined &&
      op.referencedSchema !== op.database &&
      !isPgSystemSchema(op.referencedSchema)
    ) {
      ctx.referenced = await this.loadObjects(pool, op.referencedSchema);
    }
    return planPgChange(op, ctx);
  }

  private assertWritable(id: string): void {
    if (this.connections.isReadOnly(id)) {
      throw new AppError(
        'READ_ONLY',
        'This connection is read-only, so it cannot change schemas, tables or other objects. Edit the connection to allow changes.',
      );
    }
  }

  private pool(id: string): pg.Pool {
    return this.manager.getPg(id);
  }

  private async rows(pool: pg.Pool, sql: string, params: unknown[] = []): Promise<Row[]> {
    try {
      return (await pool.query<Row>(sql, params)).rows;
    } catch (error) {
      throw toPgQueryError(error);
    }
  }

  private async info(pool: pg.Pool) {
    const [row] = await this.rows(
      pool,
      "SELECT current_database() AS db, current_user AS usr, current_setting('server_version_num') AS version",
    );
    return {
      database: str(row?.db),
      currentUser: str(row?.usr),
      serverVersion: num(row?.version),
    };
  }

  private async roles(pool: pg.Pool): Promise<string[]> {
    const rows = await this.rows(
      pool,
      "SELECT rolname FROM pg_roles WHERE rolname NOT LIKE 'pg\\_%' ORDER BY rolname",
    );
    return rows.map((r) => str(r.rolname));
  }

  private async listSchemas(pool: pg.Pool): Promise<PgManagedSchema[]> {
    const rows = await this.rows(
      pool,
      `SELECT n.nspname AS name, pg_get_userbyid(n.nspowner) AS owner,
              (SELECT count(*) FROM pg_class c WHERE c.relnamespace = n.oid AND c.relkind IN ('r','p')) AS tables,
              (SELECT count(*) FROM pg_class c WHERE c.relnamespace = n.oid AND c.relkind = 'v') AS views,
              (SELECT count(*) FROM pg_class c WHERE c.relnamespace = n.oid AND c.relkind = 'm') AS matviews,
              (SELECT count(*) FROM pg_class c WHERE c.relnamespace = n.oid AND c.relkind = 'S') AS sequences,
              (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = n.oid) AS functions,
              (SELECT count(*) FROM pg_type t WHERE t.typnamespace = n.oid AND t.typtype IN ('e','d')) AS types,
              (SELECT sum(pg_total_relation_size(c.oid)) FROM pg_class c
                WHERE c.relnamespace = n.oid AND c.relkind IN ('r','m')) AS total_bytes
         FROM pg_namespace n
        WHERE n.nspname NOT LIKE 'pg\\_temp\\_%' AND n.nspname NOT LIKE 'pg\\_toast\\_temp\\_%'
        ORDER BY n.nspname`,
    );
    return rows.map((r) => {
      const name = str(r.name);
      return {
        name,
        owner: str(r.owner),
        system: isPgSystemSchema(name),
        tables: num(r.tables),
        views: num(r.views),
        materializedViews: num(r.matviews),
        functions: num(r.functions),
        sequences: num(r.sequences),
        types: num(r.types),
        totalBytes: numOrNull(r.total_bytes),
      };
    });
  }

  /** Everything the planner and the workspaces need about one schema; null if it does not exist. */
  private async loadObjects(pool: pg.Pool, schema: string): Promise<PgSchemaObjects | null> {
    const [ns] = await this.rows(
      pool,
      'SELECT oid, pg_get_userbyid(nspowner) AS owner FROM pg_namespace WHERE nspname = $1',
      [schema],
    );
    if (!ns) return null;
    const oid = ns.oid;
    const [
      relations,
      columns,
      constraints,
      indexes,
      triggers,
      referencing,
      functions,
      sequences,
      enums,
      domains,
    ] = await Promise.all([
      this.rows(
        pool,
        `SELECT c.oid, c.relname, c.relkind, pg_get_userbyid(c.relowner) AS owner,
                  obj_description(c.oid, 'pg_class') AS comment, c.reltuples, c.relispopulated,
                  CASE WHEN c.relkind IN ('r','m') THEN pg_total_relation_size(c.oid) END AS total_bytes,
                  CASE WHEN c.relkind IN ('v','m') THEN pg_get_viewdef(c.oid, true) END AS definition
             FROM pg_class c
            WHERE c.relnamespace = $1 AND c.relkind IN ('r','p','v','m')
            ORDER BY c.relname`,
        [oid],
      ),
      this.rows(
        pool,
        `SELECT a.attrelid, a.attname, a.attnum, format_type(a.atttypid, a.atttypmod) AS type,
                  NOT a.attnotnull AS nullable, pg_get_expr(d.adbin, d.adrelid) AS def,
                  a.attidentity, a.attgenerated, col_description(a.attrelid, a.attnum) AS comment
             FROM pg_attribute a
             JOIN pg_class c ON c.oid = a.attrelid
             LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
            WHERE c.relnamespace = $1 AND c.relkind IN ('r','p','v','m')
              AND a.attnum > 0 AND NOT a.attisdropped
            ORDER BY a.attrelid, a.attnum`,
        [oid],
      ),
      this.rows(
        pool,
        `SELECT con.conrelid, con.conname, con.contype, pg_get_constraintdef(con.oid) AS definition,
                  to_json(ARRAY(SELECT a.attname FROM unnest(con.conkey) WITH ORDINALITY k(n, o)
                                  JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k.n
                                 ORDER BY k.o)) AS cols,
                  rn.nspname AS ref_schema, rc.relname AS ref_table,
                  to_json(ARRAY(SELECT a.attname FROM unnest(con.confkey) WITH ORDINALITY k(n, o)
                                  JOIN pg_attribute a ON a.attrelid = con.confrelid AND a.attnum = k.n
                                 ORDER BY k.o)) AS ref_cols,
                  con.confdeltype, con.confupdtype, con.condeferrable, con.condeferred
             FROM pg_constraint con
             JOIN pg_class c ON c.oid = con.conrelid
             LEFT JOIN pg_class rc ON rc.oid = con.confrelid
             LEFT JOIN pg_namespace rn ON rn.oid = rc.relnamespace
            WHERE c.relnamespace = $1 AND con.contype IN ('p','u','c','f','x')
            ORDER BY con.conname`,
        [oid],
      ),
      this.rows(
        pool,
        `SELECT i.indrelid, ic.relname, i.indisunique, i.indisprimary, i.indisvalid, am.amname,
                  pg_get_indexdef(i.indexrelid) AS definition, i.indpred IS NOT NULL AS partial,
                  con.conname, pg_relation_size(i.indexrelid) AS bytes,
                  to_json(ARRAY(SELECT a.attname FROM generate_series(0, i.indnkeyatts - 1) s(n)
                                  LEFT JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = i.indkey[s.n]
                                 ORDER BY s.n)) AS cols
             FROM pg_index i
             JOIN pg_class ic ON ic.oid = i.indexrelid
             JOIN pg_class c ON c.oid = i.indrelid
             JOIN pg_am am ON am.oid = ic.relam
             LEFT JOIN pg_constraint con ON con.conindid = i.indexrelid AND con.conrelid = i.indrelid
                                         AND con.contype IN ('p','u','x')
            WHERE c.relnamespace = $1
            ORDER BY ic.relname`,
        [oid],
      ),
      this.rows(
        pool,
        `SELECT t.tgrelid, t.tgname, t.tgtype, p.proname, t.tgenabled <> 'D' AS enabled,
                  pg_get_triggerdef(t.oid, true) AS definition
             FROM pg_trigger t
             JOIN pg_class c ON c.oid = t.tgrelid
             JOIN pg_proc p ON p.oid = t.tgfoid
            WHERE c.relnamespace = $1 AND NOT t.tgisinternal
            ORDER BY t.tgname`,
        [oid],
      ),
      this.rows(
        pool,
        `SELECT DISTINCT con.confrelid, rn.nspname || '.' || rc.relname AS source
             FROM pg_constraint con
             JOIN pg_class c ON c.oid = con.confrelid
             JOIN pg_class rc ON rc.oid = con.conrelid
             JOIN pg_namespace rn ON rn.oid = rc.relnamespace
            WHERE con.contype = 'f' AND c.relnamespace = $1`,
        [oid],
      ),
      this.rows(
        pool,
        `SELECT p.proname, p.prokind, pg_get_function_identity_arguments(p.oid) AS ident,
                  pg_get_function_arguments(p.oid) AS args,
                  CASE WHEN p.prokind IN ('f','w') THEN pg_get_function_result(p.oid) END AS returns,
                  l.lanname, p.provolatile, p.prosecdef, pg_get_userbyid(p.proowner) AS owner
             FROM pg_proc p
             JOIN pg_language l ON l.oid = p.prolang
            WHERE p.pronamespace = $1
            ORDER BY p.proname, ident`,
        [oid],
      ),
      this.rows(
        pool,
        `SELECT c.relname, format_type(s.seqtypid, NULL) AS type, s.seqstart, s.seqincrement,
                  s.seqmin, s.seqmax, s.seqcache, s.seqcycle, dep.deptype,
                  oc.relname AS owner_table, a.attname AS owner_column
             FROM pg_sequence s
             JOIN pg_class c ON c.oid = s.seqrelid
             LEFT JOIN pg_depend dep ON dep.objid = c.oid AND dep.classid = 'pg_class'::regclass
                                    AND dep.refclassid = 'pg_class'::regclass AND dep.deptype IN ('a','i')
             LEFT JOIN pg_class oc ON oc.oid = dep.refobjid
             LEFT JOIN pg_attribute a ON a.attrelid = dep.refobjid AND a.attnum = dep.refobjsubid
            WHERE c.relnamespace = $1
            ORDER BY c.relname`,
        [oid],
      ),
      this.rows(
        pool,
        `SELECT t.typname,
                  to_json(ARRAY(SELECT e.enumlabel FROM pg_enum e WHERE e.enumtypid = t.oid
                                 ORDER BY e.enumsortorder)) AS vals
             FROM pg_type t WHERE t.typnamespace = $1 AND t.typtype = 'e' ORDER BY t.typname`,
        [oid],
      ),
      this.rows(
        pool,
        `SELECT t.typname, format_type(t.typbasetype, t.typtypmod) AS base
             FROM pg_type t WHERE t.typnamespace = $1 AND t.typtype = 'd' ORDER BY t.typname`,
        [oid],
      ),
    ]);

    const by = <T>(rows: Row[], key: string, map: (r: Row) => T) => {
      const out = new Map<string, T[]>();
      for (const r of rows) {
        const k = str(r[key]);
        const list = out.get(k) ?? [];
        list.push(map(r));
        out.set(k, list);
      }
      return out;
    };
    const columnsOf = by(columns, 'attrelid', (r) => ({
      name: str(r.attname),
      position: num(r.attnum),
      type: str(r.type),
      nullable: r.nullable === true,
      default: r.attgenerated === 's' || r.def == null ? null : str(r.def),
      identity:
        r.attidentity === 'a'
          ? ('ALWAYS' as const)
          : r.attidentity === 'd'
            ? ('BY DEFAULT' as const)
            : null,
      generated: r.attgenerated === 's',
      comment: str(r.comment),
    }));
    const constraintsOf = by(constraints, 'conrelid', (r): PgConstraintInfo => {
      const kind = CONSTRAINT_KIND[str(r.contype)]!;
      return {
        name: str(r.conname),
        kind,
        columns: json<string[] | null>(r.cols) ?? [],
        definition: str(r.definition),
        referencedSchema: r.ref_schema == null ? null : str(r.ref_schema),
        referencedTable: r.ref_table == null ? null : str(r.ref_table),
        referencedColumns: json<string[] | null>(r.ref_cols) ?? [],
        onDelete: kind === 'foreign' ? (FK_ACTION[str(r.confdeltype)] ?? null) : null,
        onUpdate: kind === 'foreign' ? (FK_ACTION[str(r.confupdtype)] ?? null) : null,
        deferrable: r.condeferrable === true,
        deferred: r.condeferred === true,
      };
    });
    const indexesOf = by(indexes, 'indrelid', (r): PgIndexInfo => ({
      name: str(r.relname),
      unique: r.indisunique === true,
      primary: r.indisprimary === true,
      constraint: r.conname == null ? null : str(r.conname),
      method: str(r.amname),
      columns: json<(string | null)[] | null>(r.cols) ?? [],
      partial: r.partial === true,
      valid: r.indisvalid !== false,
      definition: str(r.definition),
      bytes: numOrNull(r.bytes),
    }));
    const triggersOf = by(triggers, 'tgrelid', (r): PgTriggerInfo => ({
      name: str(r.tgname),
      ...readTriggerType(num(r.tgtype)),
      function: str(r.proname),
      enabled: r.enabled !== false,
      definition: str(r.definition),
    }));
    const referencedBy = by(referencing, 'confrelid', (r) => str(r.source));

    const tables: PgTableInfo[] = [];
    const views: PgViewInfo[] = [];
    for (const r of relations) {
      const key = str(r.oid);
      const kind = str(r.relkind);
      const tuples = r.reltuples == null ? null : num(r.reltuples);
      if (kind === 'r' || kind === 'p') {
        tables.push({
          name: str(r.relname),
          kind: kind === 'p' ? 'partitioned' : 'table',
          owner: str(r.owner),
          comment: str(r.comment),
          rowEstimate: tuples === null || tuples < 0 ? null : tuples,
          totalBytes: numOrNull(r.total_bytes),
          columns: columnsOf.get(key) ?? [],
          constraints: constraintsOf.get(key) ?? [],
          indexes: indexesOf.get(key) ?? [],
          triggers: triggersOf.get(key) ?? [],
          referencedBy: (referencedBy.get(key) ?? []).sort(),
        });
      } else {
        const viewIndexes = indexesOf.get(key) ?? [];
        views.push({
          name: str(r.relname),
          materialized: kind === 'm',
          definition: str(r.definition),
          comment: str(r.comment),
          populated: r.relispopulated !== false,
          hasUniqueIndex: viewIndexes.some(
            (i) => i.unique && !i.partial && i.valid && i.columns.every((c) => c !== null),
          ),
          columns: (columnsOf.get(key) ?? []).map((c) => ({ name: c.name, type: c.type })),
          indexes: viewIndexes,
        });
      }
    }

    return {
      schema,
      system: isPgSystemSchema(schema),
      owner: str(ns.owner),
      tables,
      views,
      functions: functions.map((r) => ({
        name: str(r.proname),
        kind: FUNCTION_KIND[str(r.prokind)] ?? 'function',
        identityArguments: str(r.ident),
        arguments: str(r.args),
        returns: r.returns == null ? null : str(r.returns),
        language: str(r.lanname),
        volatility: VOLATILITY[str(r.provolatile)] ?? 'VOLATILE',
        security: r.prosecdef === true ? PG_SECURITY[1] : PG_SECURITY[0],
        owner: str(r.owner),
      })),
      sequences: sequences.map((r) => ({
        name: str(r.relname),
        dataType: str(r.type),
        start: str(r.seqstart),
        increment: str(r.seqincrement),
        minValue: str(r.seqmin),
        maxValue: str(r.seqmax),
        cache: str(r.seqcache),
        cycle: r.seqcycle === true,
        ownedBy: r.owner_table == null ? null : `${str(r.owner_table)}.${str(r.owner_column)}`,
        identity: r.deptype === 'i',
      })),
      enums: enums.map((r) => ({
        name: str(r.typname),
        values: json<string[] | null>(r.vals) ?? [],
      })),
      domains: domains.map((r) => ({ name: str(r.typname), baseType: str(r.base) })),
    };
  }
}

/** Hints for what PostgreSQL refused, keeping its own message. */
const HINTS: Record<string, string> = {
  '42501':
    'The account JARVIS connects as lacks the privilege for this (it must own the object, or have CREATE on the schema). Ask an administrator, or connect as the owner.',
  '2BP01':
    'Other objects depend on it. Choose CASCADE to drop them too, or drop or change them first.',
  '55P03':
    'Another session holds a lock on the table. Try again when it has finished (JARVIS waits 30 seconds).',
  '23505': 'Existing rows have duplicate values, so the unique rule cannot be added.',
  '23502': 'Existing rows hold NULL there.',
  '23514': 'Existing rows do not satisfy the check.',
  '23503': 'Existing rows point at rows that do not exist.',
  '22P02': 'Some values cannot be converted to the new type.',
  '42804': 'The values (or the default) cannot be converted to the new type automatically.',
  '42846': 'PostgreSQL has no cast between these types.',
  '0A000': 'PostgreSQL does not support this here.',
  '42P07': 'An object with that name already exists.',
  '42723': 'A function with these argument types already exists; choose “Replace if it exists”.',
  '25001': 'This cannot run inside a transaction.',
};

export function explain(
  error: unknown,
  ran: number,
  total: number,
  transactional: boolean,
): AppError {
  const appError = toPgQueryError(error);
  const code = (appError.details as { code?: string } | undefined)?.code;
  const hint = code ? HINTS[code] : undefined;
  const progress =
    total > 1
      ? transactional
        ? ` (statement ${ran + 1} of ${total}; nothing was applied — the change ran in one transaction)`
        : ran > 0
          ? ` (statement ${ran + 1} of ${total}; the earlier ones were applied)`
          : ''
      : '';
  if (!hint && !progress) return appError;
  return new AppError(appError.code, `${appError.message}${progress}${hint ? ` — ${hint}` : ''}`, {
    details: appError.details,
    cause: error,
  });
}
