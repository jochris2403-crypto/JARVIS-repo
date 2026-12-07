import type { ClickHouseClient } from '@clickhouse/client';
import type {
  ColumnInfo,
  DatabaseInfo,
  DatabaseOverview,
  DatabaseSchema,
  IndexInfo,
  TableInfo,
} from '@jarvis/shared';
import { clickhouseSelect } from '../db/clickhouse.js';
import { AppError } from '../errors/app-error.js';

/** ClickHouse's own databases. */
const SYSTEM_DATABASES = new Set(['system', 'INFORMATION_SCHEMA', 'information_schema']);

/** Engines whose "table" is really a stored query. */
const VIEW_ENGINES = new Set(['View', 'MaterializedView', 'LiveView', 'WindowView']);

const num = (value: unknown): number | null => {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};
const text = (value: unknown): string => (value == null ? '' : String(value));

export async function listClickHouseDatabases(client: ClickHouseClient): Promise<DatabaseInfo[]> {
  const rows = await clickhouseSelect(
    client,
    'SELECT name, engine FROM system.databases ORDER BY name',
  );
  return rows.map((r) => ({
    name: text(r.name),
    charset: null,
    // The database engine (Atomic, Replicated, MySQL…) stands where MySQL shows a collation.
    collation: text(r.engine) || null,
    system: SYSTEM_DATABASES.has(text(r.name)),
  }));
}

/** The base type without wrappers: `Nullable(LowCardinality(String))` → `String`. */
export function baseType(type: string): string {
  let t = type.trim();
  for (;;) {
    const m = /^(Nullable|LowCardinality)\((.*)\)$/.exec(t);
    if (!m) break;
    t = m[2]!.trim();
  }
  const paren = t.indexOf('(');
  return paren === -1 ? t : t.slice(0, paren);
}

function precisionOf(type: string): { precision: number | null; scale: number | null } {
  const m = /Decimal(?:32|64|128|256)?\((\d+)(?:,\s*(\d+))?\)/.exec(type);
  if (!m) return { precision: null, scale: null };
  return { precision: Number(m[1]), scale: m[2] === undefined ? 0 : Number(m[2]) };
}

export async function loadClickHouseSchema(
  client: ClickHouseClient,
  database: string,
): Promise<DatabaseSchema> {
  const exists = await clickhouseSelect(
    client,
    'SELECT count() AS n FROM system.databases WHERE name = {db:String}',
    { db: database },
  );
  if (num(exists[0]?.n) === 0) throw AppError.notFound(`Database "${database}" not found`);

  const [tables, columns, indexes] = await Promise.all([
    clickhouseSelect(
      client,
      `SELECT name, engine, total_rows, total_bytes, comment, metadata_modification_time,
              sorting_key, primary_key, partition_key
         FROM system.tables
        WHERE database = {db:String} AND NOT is_temporary
        ORDER BY name`,
      { db: database },
    ),
    clickhouseSelect(
      client,
      `SELECT table, name, position, type, default_kind, default_expression, comment,
              is_in_primary_key, is_in_sorting_key, is_in_partition_key
         FROM system.columns
        WHERE database = {db:String}
        ORDER BY table, position`,
      { db: database },
    ),
    // Data-skipping indexes (minmax, set, bloom_filter…). Older servers lack the table.
    clickhouseSelect(
      client,
      `SELECT table, name, type, expr FROM system.data_skipping_indices
        WHERE database = {db:String} ORDER BY table, name`,
      { db: database },
    ).catch(() => [] as Record<string, unknown>[]),
  ]);

  const columnsByTable = new Map<string, ColumnInfo[]>();
  for (const c of columns) {
    const type = text(c.type);
    const kind = text(c.default_kind);
    const extra = [
      num(c.is_in_partition_key) ? 'PARTITION KEY' : '',
      num(c.is_in_sorting_key) && !num(c.is_in_primary_key) ? 'SORTING KEY' : '',
      kind === 'MATERIALIZED' || kind === 'ALIAS' || kind === 'EPHEMERAL' ? kind : '',
    ]
      .filter(Boolean)
      .join(', ');
    const { precision, scale } = precisionOf(type);
    const list = columnsByTable.get(text(c.table)) ?? [];
    list.push({
      name: text(c.name),
      position: num(c.position) ?? list.length + 1,
      dataType: baseType(type),
      columnType: type,
      nullable: type.startsWith('Nullable('),
      defaultValue: kind === 'DEFAULT' ? text(c.default_expression) : null,
      isPrimaryKey: num(c.is_in_primary_key) === 1,
      autoIncrement: false,
      generated: kind === 'MATERIALIZED' || kind === 'ALIAS',
      extra,
      comment: text(c.comment),
      charMaxLength: fixedLength(type),
      numericPrecision: precision,
      numericScale: scale,
    });
    columnsByTable.set(text(c.table), list);
  }

  const indexesByTable = new Map<string, IndexInfo[]>();
  for (const ix of indexes) {
    const list = indexesByTable.get(text(ix.table)) ?? [];
    const expr = text(ix.expr);
    list.push({
      name: text(ix.name),
      unique: false,
      primary: false,
      type: text(ix.type).toUpperCase(),
      // A skipping index covers an expression; a plain column name is shown as the column.
      columns: [
        {
          name: /^`?[A-Za-z_][A-Za-z0-9_]*`?$/.test(expr) ? expr.replace(/`/g, '') : null,
          subPart: null,
        },
      ],
    });
    indexesByTable.set(text(ix.table), list);
  }

  const result: TableInfo[] = tables.map((t) => {
    const name = text(t.name);
    const engine = text(t.engine);
    const cols = columnsByTable.get(name) ?? [];
    const primaryKey = cols.filter((c) => c.isPrimaryKey).map((c) => c.name);
    const sortingKey = text(t.sorting_key);
    const indexList: IndexInfo[] = [];
    if (sortingKey) {
      indexList.push({
        name: 'PRIMARY',
        unique: false,
        primary: true,
        type: 'SORTING KEY',
        columns: primaryKey.map((c) => ({ name: c, subPart: null })),
      });
    }
    indexList.push(...(indexesByTable.get(name) ?? []));
    return {
      name,
      type: VIEW_ENGINES.has(engine) ? 'view' : 'table',
      engine: engine || null,
      rowEstimate: num(t.total_rows),
      dataBytes: num(t.total_bytes),
      indexBytes: null,
      collation: null,
      comment: text(t.comment),
      createdAt: null,
      updatedAt: text(t.metadata_modification_time) || null,
      autoIncrement: null,
      columns: cols,
      primaryKey,
      indexes: indexList,
      foreignKeys: [],
      checks: [],
    };
  });

  return {
    database,
    tables: result,
    relationships: [],
    routines: [],
    triggers: [],
    loadedAt: new Date().toISOString(),
  };
}

function fixedLength(type: string): number | null {
  const m = /FixedString\((\d+)\)/.exec(type);
  return m ? Number(m[1]) : null;
}

/** Server and database facts for the Overview dashboard. */
export async function loadClickHouseOverview(
  client: ClickHouseClient,
  database: string,
): Promise<DatabaseOverview> {
  const unavailable: DatabaseOverview['unavailable'] = [];
  const db = await clickhouseSelect(
    client,
    'SELECT engine, comment FROM system.databases WHERE name = {db:String}',
    { db: database },
  );
  if (db.length === 0) throw AppError.notFound(`Database "${database}" not found`);
  const [server] = await clickhouseSelect(
    client,
    "SELECT version() AS version, uptime() AS uptime, getSetting('max_memory_usage') AS mem, timezone() AS tz",
  );
  const sizes = await clickhouseSelect(
    client,
    `SELECT sum(data_compressed_bytes) AS compressed, sum(data_uncompressed_bytes) AS uncompressed,
            sum(bytes_on_disk) AS disk, sum(rows) AS rows, count() AS parts
       FROM system.parts WHERE database = {db:String} AND active`,
    { db: database },
  ).catch(() => {
    unavailable.push('sizes');
    return null;
  });
  const status = await clickhouseSelect(
    client,
    `SELECT metric AS name, toString(value) AS value FROM system.metrics
      WHERE metric IN ('Query', 'Merge', 'TCPConnection', 'HTTPConnection', 'MemoryTracking',
                       'BackgroundMergesAndMutationsPoolTask', 'ReadonlyReplica')
     UNION ALL
     SELECT event AS name, toString(value) AS value FROM system.events
      WHERE event IN ('Query', 'SelectQuery', 'InsertQuery', 'FailedQuery', 'InsertedRows', 'MergedRows')`,
  ).catch(() => {
    unavailable.push('status');
    return [];
  });
  const variables = await clickhouseSelect(
    client,
    `SELECT name, value FROM system.settings
      WHERE name IN ('max_memory_usage', 'max_execution_time', 'max_threads', 'readonly',
                     'max_result_rows', 'join_algorithm', 'allow_experimental_analyzer')
      ORDER BY name`,
  ).catch(() => {
    unavailable.push('variables');
    return [];
  });
  const s = sizes?.[0];
  const disk = num(s?.disk);
  const compressed = num(s?.compressed);
  const uncompressed = num(s?.uncompressed);
  return {
    database,
    server: {
      version: server ? `ClickHouse ${text(server.version)}` : null,
      versionComment: server ? `Time zone ${text(server.tz)}` : null,
      uptimeSeconds: num(server?.uptime),
    },
    charset: null,
    collation: text(db[0]?.engine) || null,
    sizes: s
      ? {
          dataBytes: disk ?? 0,
          indexBytes: 0,
          // Space the compression saves.
          freeBytes: Math.max(0, (uncompressed ?? 0) - (compressed ?? 0)),
        }
      : null,
    columnCollations: [],
    eventCount: null,
    status: status.map((r) => ({ name: text(r.name), value: text(r.value) })),
    variables: [
      ...(s
        ? [
            { name: 'active_parts', value: text(s.parts) },
            { name: 'rows', value: text(s.rows) },
            {
              name: 'compression_ratio',
              value:
                compressed && uncompressed ? (uncompressed / compressed).toFixed(2) + '×' : '—',
            },
          ]
        : []),
      ...variables.map((r) => ({ name: text(r.name), value: text(r.value) })),
    ],
    unavailable,
    loadedAt: new Date().toISOString(),
  };
}
