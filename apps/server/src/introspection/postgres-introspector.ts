import type pg from 'pg';
import type {
  ColumnInfo,
  DatabaseInfo,
  DatabaseOverview,
  DatabaseSchema,
  ForeignKeyInfo,
  IndexInfo,
  RoutineInfo,
  TableInfo,
  TriggerInfo,
} from '@jarvis/shared';
import { pgQuote } from '../db/postgres.js';
import { deriveRelationships } from './relationships.js';

/*
 * PostgreSQL metadata, read from the system catalogs (pg_class, pg_attribute,
 * pg_index, pg_constraint…) into the same shapes MySQL's introspection produces.
 * In V.E.R.O.N.I.C.A. a PostgreSQL connection opens one database, and what the
 * app calls a "database" is one of its schemas.
 */

const SYSTEM_SCHEMAS = /^(pg_catalog|information_schema|pg_toast|pg_temp_\d+|pg_toast_temp_\d+)$/;

export async function listPgSchemas(pool: pg.Pool): Promise<DatabaseInfo[]> {
  const { rows } = await pool.query<{ name: string }>(
    `SELECT nspname AS name FROM pg_namespace
      WHERE nspname NOT LIKE 'pg\\_temp\\_%' AND nspname NOT LIKE 'pg\\_toast\\_temp\\_%'
      ORDER BY nspname`,
  );
  return rows.map((r) => ({
    name: r.name,
    charset: null,
    collation: null,
    system: SYSTEM_SCHEMAS.test(r.name),
  }));
}

/**
 * A one-dimensional text array as PostgreSQL writes it, e.g. `{id,"order id",NULL}`
 * (JARVIS's sessions keep every array as text, see db/postgres.ts).
 */
export function parsePgArray(value: unknown): (string | null)[] {
  if (Array.isArray(value)) return value as (string | null)[];
  if (typeof value !== 'string' || value.length < 2 || value === '{}') return [];
  const out: (string | null)[] = [];
  const body = value.slice(1, -1);
  let i = 0;
  while (i < body.length) {
    if (body[i] === '"') {
      let item = '';
      i++;
      while (i < body.length && body[i] !== '"') {
        if (body[i] === '\\') i++;
        item += body[i] ?? '';
        i++;
      }
      out.push(item);
      i += 2; // closing quote and comma
    } else {
      const end = body.indexOf(',', i);
      const item = body.slice(i, end === -1 ? undefined : end);
      out.push(item === 'NULL' ? null : item);
      i = end === -1 ? body.length : end + 1;
    }
  }
  return out;
}

const FK_ACTIONS: Record<string, string> = {
  a: 'NO ACTION',
  r: 'RESTRICT',
  c: 'CASCADE',
  n: 'SET NULL',
  d: 'SET DEFAULT',
};

/** Friendlier names for the base types (`int4` → `integer`); others keep PostgreSQL's name. */
const BASE_TYPES: Record<string, string> = {
  int2: 'smallint',
  int4: 'integer',
  int8: 'bigint',
  float4: 'real',
  float8: 'double precision',
  bool: 'boolean',
  bpchar: 'char',
  varchar: 'varchar',
  timestamptz: 'timestamptz',
  timetz: 'timetz',
};

function baseType(typname: string, typcategory: string): string {
  if (typcategory === 'A') return `${baseType(typname.replace(/^_/, ''), '')}[]`;
  return BASE_TYPES[typname] ?? typname;
}

function sizeParts(columnType: string): {
  length: number | null;
  precision: number | null;
  scale: number | null;
} {
  const m = /\((\d+)(?:\s*,\s*(\d+))?\)/.exec(columnType);
  if (!m) return { length: null, precision: null, scale: null };
  if (/^(character|varchar|char|bit)/.test(columnType)) {
    return { length: Number(m[1]), precision: null, scale: null };
  }
  if (/^numeric/.test(columnType)) {
    return { length: null, precision: Number(m[1]), scale: m[2] ? Number(m[2]) : 0 };
  }
  return { length: null, precision: null, scale: null };
}

interface ClassRow {
  oid: number;
  name: string;
  relkind: string;
  estimate: number;
  data_bytes: string | null;
  index_bytes: string | null;
  comment: string | null;
}

interface ColumnRow {
  table_oid: number;
  attnum: number;
  name: string;
  column_type: string;
  typname: string;
  typcategory: string;
  not_null: boolean;
  default_value: string | null;
  identity: string;
  generated: string;
  comment: string | null;
}

interface IndexRow {
  table_oid: number;
  name: string;
  unique: boolean;
  primary: boolean;
  method: string;
  columns: string;
}

interface ConstraintRow {
  table_oid: number;
  name: string;
  type: 'f' | 'c';
  columns: string | null;
  ref_schema: string | null;
  ref_table: string | null;
  ref_columns: string | null;
  on_update: string;
  on_delete: string;
  definition: string;
}

export async function loadPgSchema(pool: pg.Pool, schema: string): Promise<DatabaseSchema> {
  const [classes, columns, indexes, constraints, routines, triggers] = await Promise.all([
    pool.query<ClassRow>(
      `SELECT c.oid::int AS oid, c.relname AS name, c.relkind,
              c.reltuples::float8 AS estimate,
              CASE WHEN c.relkind IN ('r','p','m') THEN pg_table_size(c.oid)::text END AS data_bytes,
              CASE WHEN c.relkind IN ('r','p','m') THEN pg_indexes_size(c.oid)::text END AS index_bytes,
              obj_description(c.oid, 'pg_class') AS comment
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = $1 AND c.relkind IN ('r','p','v','m','f') AND NOT c.relispartition
        ORDER BY c.relname`,
      [schema],
    ),
    pool.query<ColumnRow>(
      `SELECT a.attrelid::int AS table_oid, a.attnum, a.attname AS name,
              format_type(a.atttypid, a.atttypmod) AS column_type,
              t.typname, t.typcategory, a.attnotnull AS not_null,
              pg_get_expr(d.adbin, d.adrelid) AS default_value,
              a.attidentity::text AS identity, a.attgenerated::text AS generated,
              col_description(a.attrelid, a.attnum) AS comment
         FROM pg_attribute a
         JOIN pg_class c ON c.oid = a.attrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
         JOIN pg_type t ON t.oid = a.atttypid
         LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
        WHERE n.nspname = $1 AND c.relkind IN ('r','p','v','m','f')
          AND a.attnum > 0 AND NOT a.attisdropped
        ORDER BY a.attrelid, a.attnum`,
      [schema],
    ),
    pool.query<IndexRow>(
      `SELECT i.indrelid::int AS table_oid, ic.relname AS name, i.indisunique AS unique,
              i.indisprimary AS primary, am.amname AS method,
              ARRAY(SELECT CASE WHEN k.attnum = 0 THEN NULL ELSE a.attname END
                      FROM unnest(i.indkey::int2[]) WITH ORDINALITY AS k(attnum, ord)
                      LEFT JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.attnum
                     WHERE k.ord <= i.indnkeyatts
                     ORDER BY k.ord) AS columns
         FROM pg_index i
         JOIN pg_class ic ON ic.oid = i.indexrelid
         JOIN pg_class c ON c.oid = i.indrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
         JOIN pg_am am ON am.oid = ic.relam
        WHERE n.nspname = $1
        ORDER BY ic.relname`,
      [schema],
    ),
    pool.query<ConstraintRow>(
      `SELECT con.conrelid::int AS table_oid, con.conname AS name, con.contype::text AS type,
              ARRAY(SELECT a.attname FROM unnest(con.conkey) WITH ORDINALITY AS k(attnum, ord)
                      JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k.attnum
                     ORDER BY k.ord) AS columns,
              rn.nspname AS ref_schema, rc.relname AS ref_table,
              ARRAY(SELECT a.attname FROM unnest(con.confkey) WITH ORDINALITY AS k(attnum, ord)
                      JOIN pg_attribute a ON a.attrelid = con.confrelid AND a.attnum = k.attnum
                     ORDER BY k.ord) AS ref_columns,
              con.confupdtype::text AS on_update, con.confdeltype::text AS on_delete,
              pg_get_constraintdef(con.oid) AS definition
         FROM pg_constraint con
         JOIN pg_class c ON c.oid = con.conrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
         LEFT JOIN pg_class rc ON rc.oid = con.confrelid
         LEFT JOIN pg_namespace rn ON rn.oid = rc.relnamespace
        WHERE n.nspname = $1 AND con.contype IN ('f', 'c')
        ORDER BY con.conname`,
      [schema],
    ),
    pool.query<{
      name: string;
      kind: string;
      args: string;
      returns: string | null;
      volatility: string;
      security_definer: boolean;
      owner: string;
      comment: string | null;
    }>(
      `SELECT p.proname AS name, p.prokind::text AS kind,
              pg_get_function_identity_arguments(p.oid) AS args,
              CASE WHEN p.prokind = 'f' THEN pg_get_function_result(p.oid) END AS returns,
              p.provolatile::text AS volatility, p.prosecdef AS security_definer,
              pg_get_userbyid(p.proowner) AS owner, obj_description(p.oid, 'pg_proc') AS comment
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = $1 AND p.prokind IN ('f', 'p')
        ORDER BY p.proname`,
      [schema],
    ),
    pool.query<{
      name: string;
      table: string;
      timing: string;
      events: string;
      action_order: number | null;
    }>(
      `SELECT trigger_name AS name, event_object_table AS table, action_timing AS timing,
              string_agg(event_manipulation, ' OR ' ORDER BY event_manipulation) AS events,
              min(action_order)::int AS action_order
         FROM information_schema.triggers
        WHERE trigger_schema = $1
        GROUP BY trigger_name, event_object_table, action_timing
        ORDER BY event_object_table, trigger_name`,
      [schema],
    ),
  ]);

  const tables: TableInfo[] = classes.rows.map((c) => {
    const own = indexes.rows.filter((i) => i.table_oid === c.oid);
    const primary = own.find((i) => i.primary);
    const primaryKey = parsePgArray(primary?.columns).filter((n): n is string => n !== null);
    const cols: ColumnInfo[] = columns.rows
      .filter((col) => col.table_oid === c.oid)
      .map((col, index) => {
        const size = sizeParts(col.column_type);
        const serial = /^nextval\(/i.test(col.default_value ?? '');
        const extra = [
          col.identity === 'a' ? 'GENERATED ALWAYS AS IDENTITY' : '',
          col.identity === 'd' ? 'GENERATED BY DEFAULT AS IDENTITY' : '',
          col.generated === 's' ? 'GENERATED ALWAYS AS (…) STORED' : '',
        ]
          .filter(Boolean)
          .join(' ');
        return {
          name: col.name,
          position: index + 1,
          dataType: baseType(col.typname, col.typcategory),
          columnType: col.column_type,
          nullable: !col.not_null,
          defaultValue: col.generated === 's' ? null : col.default_value,
          isPrimaryKey: primaryKey.includes(col.name),
          autoIncrement: serial || col.identity !== '',
          generated: col.generated === 's',
          extra,
          comment: col.comment ?? '',
          charMaxLength: size.length,
          numericPrecision: size.precision,
          numericScale: size.scale,
        };
      });
    const own_constraints = constraints.rows.filter((k) => k.table_oid === c.oid);
    const foreignKeys: ForeignKeyInfo[] = own_constraints
      .filter((k) => k.type === 'f')
      .map((k) => ({
        name: k.name,
        columns: parsePgArray(k.columns).filter((n): n is string => n !== null),
        referencedSchema: k.ref_schema ?? schema,
        referencedTable: k.ref_table ?? '',
        referencedColumns: parsePgArray(k.ref_columns).filter((n): n is string => n !== null),
        onUpdate: FK_ACTIONS[k.on_update] ?? 'NO ACTION',
        onDelete: FK_ACTIONS[k.on_delete] ?? 'NO ACTION',
      }));
    const indexInfo: IndexInfo[] = own.map((i) => ({
      name: i.name,
      unique: i.unique,
      primary: i.primary,
      type: i.method.toUpperCase(),
      columns: parsePgArray(i.columns).map((name) => ({ name, subPart: null })),
    }));
    return {
      name: c.name,
      type: c.relkind === 'v' || c.relkind === 'm' ? 'view' : 'table',
      engine:
        c.relkind === 'p'
          ? 'partitioned'
          : c.relkind === 'm'
            ? 'materialized view'
            : c.relkind === 'f'
              ? 'foreign table'
              : null,
      // -1 means "never analysed".
      rowEstimate: c.estimate >= 0 ? Math.round(c.estimate) : null,
      dataBytes: c.data_bytes === null ? null : Number(c.data_bytes),
      indexBytes: c.index_bytes === null ? null : Number(c.index_bytes),
      collation: null,
      comment: c.comment ?? '',
      createdAt: null,
      updatedAt: null,
      autoIncrement: null,
      columns: cols,
      primaryKey,
      indexes: indexInfo,
      foreignKeys,
      checks: own_constraints
        .filter((k) => k.type === 'c')
        .map((k) => ({
          name: k.name,
          clause: k.definition.replace(/^CHECK\s*/i, ''),
          enforced: true,
        })),
    };
  });

  const routineInfo: RoutineInfo[] = routines.rows.map((r) => ({
    name: r.name,
    type: r.kind === 'p' ? 'procedure' : 'function',
    parameters: splitArguments(r.args).map((arg, i) => {
      const m = /^(?:(IN|OUT|INOUT|VARIADIC)\s+)?(?:("[^"]+"|\w+)\s+)?(.+)$/i.exec(arg);
      const mode = (m?.[1]?.toUpperCase() ?? 'IN') as 'IN' | 'OUT' | 'INOUT' | 'VARIADIC';
      return {
        name: m?.[2]?.replace(/"/g, '') ?? `$${i + 1}`,
        mode: mode === 'VARIADIC' ? 'IN' : mode,
        dataType: m?.[3] ?? arg,
      };
    }),
    returns: r.returns,
    deterministic: r.volatility === 'i',
    dataAccess: r.volatility === 'i' ? 'IMMUTABLE' : r.volatility === 's' ? 'STABLE' : 'VOLATILE',
    securityType: r.security_definer ? 'DEFINER' : 'INVOKER',
    definer: r.owner,
    comment: r.comment ?? '',
    createdAt: null,
    modifiedAt: null,
  }));

  const triggerInfo: TriggerInfo[] = triggers.rows.map((t) => ({
    name: t.name,
    table: t.table,
    timing: t.timing,
    event: t.events,
    actionOrder: t.action_order,
    definer: '',
    createdAt: null,
  }));

  return {
    database: schema,
    tables,
    relationships: deriveRelationships(tables),
    routines: routineInfo,
    triggers: triggerInfo,
    loadedAt: new Date().toISOString(),
  };
}

/** Splits `a integer, b text[]` at top-level commas (types may contain commas: numeric(10,2)). */
function splitArguments(args: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let current = '';
  for (const ch of args) {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === ',' && depth === 0) {
      out.push(current.trim());
      current = '';
    } else current += ch;
  }
  if (current.trim()) out.push(current.trim());
  return out;
}

/** Overview of one schema and its server, in the shape MySQL's overview uses. */
export async function loadPgOverview(pool: pg.Pool, schema: string): Promise<DatabaseOverview> {
  const unavailable: DatabaseOverview['unavailable'] = [];
  const server = await pool
    .query<{
      version: string;
      full: string;
      uptime: number | null;
      encoding: string;
      collation: string;
    }>(
      `SELECT current_setting('server_version') AS version, version() AS full,
              extract(epoch FROM now() - pg_postmaster_start_time())::float8 AS uptime,
              pg_encoding_to_char(d.encoding) AS encoding, d.datcollate AS collation
         FROM pg_database d WHERE d.datname = current_database()`,
    )
    .then((r) => r.rows[0]);
  const sizes = await pool
    .query<{ data: string | null; index: string | null }>(
      `SELECT sum(pg_table_size(c.oid))::text AS data, sum(pg_indexes_size(c.oid))::text AS index
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = $1 AND c.relkind IN ('r','p','m')`,
      [schema],
    )
    .then((r) => r.rows[0])
    .catch(() => {
      unavailable.push('sizes');
      return null;
    });
  const stats = await pool
    .query<Record<string, string | null>>(
      `SELECT numbackends::text AS "Connections to this database",
              xact_commit::text AS "Transactions committed", xact_rollback::text AS "Transactions rolled back",
              CASE WHEN blks_hit + blks_read > 0
                   THEN round(100.0 * blks_hit / (blks_hit + blks_read), 2)::text || '%' END AS "Buffer cache hit rate",
              tup_returned::text AS "Rows returned", tup_inserted::text AS "Rows inserted",
              tup_updated::text AS "Rows updated", tup_deleted::text AS "Rows deleted",
              deadlocks::text AS "Deadlocks", pg_size_pretty(pg_database_size(datname)) AS "Database size"
         FROM pg_stat_database WHERE datname = current_database()`,
    )
    .then((r) => r.rows[0] ?? {})
    .catch(() => {
      unavailable.push('status');
      return {};
    });
  const settings = await pool
    .query<{ name: string; value: string }>(
      `SELECT name, setting || COALESCE(unit, '') AS value FROM pg_settings
        WHERE name IN ('max_connections','shared_buffers','work_mem','maintenance_work_mem',
                       'effective_cache_size','TimeZone','default_transaction_isolation',
                       'statement_timeout','wal_level','max_wal_size','server_encoding')
        ORDER BY name`,
    )
    .then((r) => r.rows)
    .catch(() => {
      unavailable.push('variables');
      return [];
    });
  return {
    database: schema,
    server: {
      version: server ? `PostgreSQL ${server.version}` : null,
      versionComment: server?.full ?? null,
      uptimeSeconds: server?.uptime != null ? Math.round(server.uptime) : null,
    },
    charset: server?.encoding ?? null,
    collation: server?.collation ?? null,
    sizes: sizes
      ? { dataBytes: Number(sizes.data ?? 0), indexBytes: Number(sizes.index ?? 0), freeBytes: 0 }
      : null,
    columnCollations: [],
    eventCount: null,
    status: Object.entries(stats)
      .filter(([, v]) => v !== null)
      .map(([name, value]) => ({ name, value: String(value) })),
    variables: settings,
    unavailable,
    loadedAt: new Date().toISOString(),
  };
}

/** A CREATE statement for a table or view, rebuilt from the catalogs (PostgreSQL has no SHOW CREATE). */
export async function pgObjectDdl(
  pool: pg.Pool,
  schema: string,
  kind: 'table' | 'view' | 'procedure' | 'function' | 'trigger',
  name: string,
  table?: TableInfo,
): Promise<string | null> {
  const qualified = `${pgQuote(schema)}.${pgQuote(name)}`;
  if (kind === 'view') {
    const { rows } = await pool.query<{ def: string | null; mat: boolean }>(
      `SELECT pg_get_viewdef(c.oid, true) AS def, c.relkind = 'm' AS mat
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = $1 AND c.relname = $2`,
      [schema, name],
    );
    const row = rows[0];
    if (!row?.def) return null;
    return `CREATE ${row.mat ? 'MATERIALIZED ' : ''}VIEW ${qualified} AS\n${row.def.trim()}`;
  }
  if (kind === 'function' || kind === 'procedure') {
    const { rows } = await pool.query<{ def: string }>(
      `SELECT pg_get_functiondef(p.oid) AS def FROM pg_proc p
         JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = $1 AND p.proname = $2`,
      [schema, name],
    );
    return rows.length ? rows.map((r) => r.def.trim()).join('\n\n') : null;
  }
  if (kind === 'trigger') {
    const { rows } = await pool.query<{ def: string }>(
      `SELECT pg_get_triggerdef(t.oid, true) AS def FROM pg_trigger t
         JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = $1 AND t.tgname = $2 AND NOT t.tgisinternal`,
      [schema, name],
    );
    return rows[0]?.def ?? null;
  }
  if (!table) return null;
  const lines = table.columns.map((c) => {
    const parts = [`  ${pgQuote(c.name)} ${c.columnType}`];
    if (c.extra) parts.push(c.extra.replace(' AS (…) STORED', ''));
    else if (c.defaultValue !== null) parts.push(`DEFAULT ${c.defaultValue}`);
    if (!c.nullable) parts.push('NOT NULL');
    return parts.join(' ');
  });
  const { rows } = await pool.query<{ def: string; name: string }>(
    `SELECT con.conname AS name, pg_get_constraintdef(con.oid) AS def
       FROM pg_constraint con JOIN pg_class c ON c.oid = con.conrelid
       JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = $1 AND c.relname = $2
      ORDER BY CASE con.contype WHEN 'p' THEN 0 WHEN 'u' THEN 1 WHEN 'c' THEN 2 ELSE 3 END, con.conname`,
    [schema, name],
  );
  for (const r of rows) lines.push(`  CONSTRAINT ${pgQuote(r.name)} ${r.def}`);
  const ddl = [`CREATE TABLE ${qualified} (\n${lines.join(',\n')}\n);`];
  const idx = await pool.query<{ def: string }>(
    `SELECT pg_get_indexdef(i.indexrelid) AS def FROM pg_index i
       JOIN pg_class c ON c.oid = i.indrelid JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = $1 AND c.relname = $2
        AND NOT EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conindid = i.indexrelid)`,
    [schema, name],
  );
  for (const r of idx.rows) ddl.push(`${r.def};`);
  if (table.comment)
    ddl.push(`COMMENT ON TABLE ${qualified} IS '${table.comment.replace(/'/g, "''")}';`);
  return ddl.join('\n');
}
