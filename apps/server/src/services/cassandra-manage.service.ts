import type cassandra from 'cassandra-driver';
import {
  CQL_INDEX_TARGETS,
  isCassandraSystemKeyspace,
  type CassandraClusterInfo,
  type CassandraReplicationInfo,
  type CqlColumnInfo,
  type CqlIndexTarget,
  type CqlKeyspaceObjects,
  type CqlTableInfo,
  type ManageApplyResult,
  type ManagedKeyspace,
  type ManagedKeyspaceList,
  type ManagePreview,
  type ParsedCqlManageOperation,
} from '@jarvis/shared';
import { toCassandraQueryError } from '../db/cassandra.js';
import type { ConnectionManager } from '../db/connection-manager.js';
import { AppError } from '../errors/app-error.js';
import {
  majorVersion,
  planCqlChange,
  type CqlPlan,
  type CqlPlanContext,
} from '../query/cql-ddl.js';
import type { ConnectionService } from './connection.service.js';

/** DDL and TRUNCATE wait for every replica (and schema agreement); allow them longer than reads. */
const DDL_TIMEOUT_MS = 120_000;

type Row = cassandra.types.Row;

const str = (row: Row, column: string): string => {
  const v = row.get(column);
  return v == null ? '' : String(v);
};
const num = (row: Row, column: string): number => {
  const n = Number(row.get(column) ?? 0);
  return Number.isFinite(n) ? n : 0;
};
const shortClass = (name: string) => name.replace(/^.*\./, '');

export function readReplication(raw: Record<string, string> | null): CassandraReplicationInfo {
  const map = raw ?? {};
  const strategy = shortClass(map.class ?? '');
  const dataCenters: Record<string, number> = {};
  let replicationFactor: number | null = null;
  for (const [key, value] of Object.entries(map)) {
    if (key === 'class') continue;
    if (key === 'replication_factor') replicationFactor = Number(value);
    else dataCenters[key] = Number(value);
  }
  return {
    strategy,
    replicationFactor: strategy === 'SimpleStrategy' ? replicationFactor : null,
    dataCenters,
  };
}

/** `values(tags)` → values of tags; `"Name"` → Name. */
export function readIndexTarget(target: string): { column: string; target: CqlIndexTarget } {
  const m = /^(keys|values|entries|full)\((.*)\)$/.exec(target.trim());
  const unquote = (s: string) => (/^".*"$/.test(s) ? s.slice(1, -1).replace(/""/g, '"') : s);
  if (m && (CQL_INDEX_TARGETS as readonly string[]).includes(m[1]!)) {
    return { column: unquote(m[2]!.trim()), target: m[1] as CqlIndexTarget };
  }
  return { column: unquote(target.trim()), target: 'value' };
}

const KIND_ORDER: Record<CqlColumnInfo['kind'], number> = {
  partition_key: 0,
  clustering: 1,
  static: 2,
  regular: 3,
};

/**
 * Cassandra keyspaces and their objects: list, preview and apply DDL (the
 * Database Management workspace for Cassandra connections). Plans come from the
 * pure planner in query/cql-ddl.ts and are re-made from a fresh read on apply.
 */
export class CassandraManageService {
  constructor(
    private readonly connections: ConnectionService,
    private readonly manager: ConnectionManager,
  ) {}

  async keyspaces(connectionId: string): Promise<ManagedKeyspaceList> {
    const client = this.client(connectionId);
    const [keyspaces, cluster] = await Promise.all([
      this.listKeyspaces(client),
      this.cluster(client),
    ]);
    return { keyspaces, cluster };
  }

  async objects(connectionId: string, keyspace: string): Promise<CqlKeyspaceObjects> {
    const client = this.client(connectionId);
    const keyspaces = await this.listKeyspaces(client);
    if (!keyspaces.some((k) => k.name === keyspace)) {
      throw AppError.notFound(`No keyspace named "${keyspace}" on this cluster.`);
    }
    return this.loadObjects(client, keyspace);
  }

  async preview(connectionId: string, op: ParsedCqlManageOperation): Promise<ManagePreview> {
    this.assertWritable(connectionId);
    const { name: _name, ...preview } = await this.plan(connectionId, op);
    return preview;
  }

  async apply(
    connectionId: string,
    op: ParsedCqlManageOperation,
    confirmation: { confirm: boolean; confirmText?: string },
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
    const client = this.client(connectionId);
    const started = performance.now();
    let warningCount = 0;
    let ran = 0;
    try {
      for (const cql of plan.statements) {
        const result = await client.execute(cql, [], { readTimeout: DDL_TIMEOUT_MS });
        warningCount += result.info?.warnings?.length ?? 0;
        ran++;
      }
    } catch (error) {
      throw explain(error, ran, plan.statements.length);
    } finally {
      // Even a failed statement may have changed something.
      this.connections.invalidateSchema(connectionId, plan.database);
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

  private async plan(connectionId: string, op: ParsedCqlManageOperation): Promise<CqlPlan> {
    const client = this.client(connectionId);
    const [keyspaces, cluster] = await Promise.all([
      this.listKeyspaces(client),
      this.cluster(client),
    ]);
    const keyspace = 'database' in op ? op.database : null;
    const ctx: CqlPlanContext = {
      cluster,
      keyspaces,
      objects:
        keyspace !== null &&
        !isCassandraSystemKeyspace(keyspace) &&
        keyspaces.some((k) => k.name === keyspace)
          ? await this.loadObjects(client, keyspace)
          : null,
    };
    return planCqlChange(op, ctx);
  }

  private assertWritable(id: string): void {
    if (this.connections.isReadOnly(id)) {
      throw new AppError(
        'READ_ONLY',
        'This connection is read-only, so it cannot change keyspaces or tables. Edit the connection to allow changes.',
      );
    }
  }

  private client(id: string): cassandra.Client {
    return this.manager.getCassandra(id);
  }

  private async rows(
    client: cassandra.Client,
    cql: string,
    params: unknown[] = [],
  ): Promise<Row[]> {
    try {
      return (await client.execute(cql, params, { prepare: params.length > 0 })).rows;
    } catch (error) {
      throw toCassandraQueryError(error);
    }
  }

  private async listKeyspaces(client: cassandra.Client): Promise<ManagedKeyspace[]> {
    const counted = async (cql: string) =>
      this.rows(client, cql)
        .catch(() => [] as Row[])
        .then((rows) => {
          const counts = new Map<string, number>();
          for (const r of rows) {
            const ks = str(r, 'keyspace_name');
            counts.set(ks, (counts.get(ks) ?? 0) + 1);
          }
          return counts;
        });
    const [keyspaces, tables, views, types, functions, aggregates] = await Promise.all([
      this.rows(
        client,
        'SELECT keyspace_name, replication, durable_writes FROM system_schema.keyspaces',
      ),
      counted('SELECT keyspace_name FROM system_schema.tables'),
      counted('SELECT keyspace_name FROM system_schema.views'),
      counted('SELECT keyspace_name FROM system_schema.types'),
      counted('SELECT keyspace_name FROM system_schema.functions'),
      counted('SELECT keyspace_name FROM system_schema.aggregates'),
    ]);
    return keyspaces
      .map((r) => {
        const name = str(r, 'keyspace_name');
        return {
          name,
          replication: readReplication(r.get('replication') as Record<string, string> | null),
          durableWrites: r.get('durable_writes') !== false,
          system: isCassandraSystemKeyspace(name),
          tables: tables.get(name) ?? 0,
          views: views.get(name) ?? 0,
          types: types.get(name) ?? 0,
          functions: functions.get(name) ?? 0,
          aggregates: aggregates.get(name) ?? 0,
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  private async cluster(client: cassandra.Client): Promise<CassandraClusterInfo> {
    const [local, peers, settings] = await Promise.all([
      this.rows(client, 'SELECT release_version, data_center FROM system.local'),
      this.rows(client, 'SELECT data_center FROM system.peers').catch(() => [] as Row[]),
      // system_views exists from Cassandra 4; the setting names changed in 4.1.
      this.rows(
        client,
        "SELECT name, value FROM system_views.settings WHERE name IN ('materialized_views_enabled', 'enable_materialized_views', 'user_defined_functions_enabled', 'enable_user_defined_functions')",
      ).catch(() => [] as Row[]),
    ]);
    const nodes = new Map<string, number>();
    for (const r of [...local, ...peers]) {
      const dc = str(r, 'data_center');
      if (dc) nodes.set(dc, (nodes.get(dc) ?? 0) + 1);
    }
    const setting = (...names: string[]): boolean | null => {
      const row = settings.find((r) => names.includes(str(r, 'name')));
      return row ? str(row, 'value').toLowerCase() === 'true' : null;
    };
    const releaseVersion = local[0] ? str(local[0], 'release_version') || null : null;
    return {
      releaseVersion,
      dataCenters: [...nodes]
        .map(([name, n]) => ({ name, nodes: n }))
        .sort((a, b) => a.name.localeCompare(b.name)),
      materializedViewsEnabled: setting('materialized_views_enabled', 'enable_materialized_views'),
      userDefinedFunctionsEnabled: setting(
        'user_defined_functions_enabled',
        'enable_user_defined_functions',
      ),
      saiAvailable: (majorVersion(releaseVersion) ?? 0) >= 5,
    };
  }

  private async loadObjects(
    client: cassandra.Client,
    keyspace: string,
  ): Promise<CqlKeyspaceObjects> {
    const where = 'WHERE keyspace_name = ?';
    const [tables, views, columns, indexes, types, functions, aggregates] = await Promise.all([
      this.rows(
        client,
        `SELECT table_name, comment, default_time_to_live, gc_grace_seconds, compaction, compression FROM system_schema.tables ${where}`,
        [keyspace],
      ),
      this.rows(
        client,
        `SELECT view_name, base_table_name, where_clause, include_all_columns, comment, default_time_to_live, gc_grace_seconds, compaction, compression FROM system_schema.views ${where}`,
        [keyspace],
      ),
      this.rows(
        client,
        `SELECT table_name, column_name, kind, position, clustering_order, type FROM system_schema.columns ${where}`,
        [keyspace],
      ),
      this.rows(
        client,
        `SELECT table_name, index_name, options FROM system_schema.indexes ${where}`,
        [keyspace],
      ),
      this.rows(
        client,
        `SELECT type_name, field_names, field_types FROM system_schema.types ${where}`,
        [keyspace],
      ).catch(() => [] as Row[]),
      this.rows(
        client,
        `SELECT function_name, argument_types, return_type, language FROM system_schema.functions ${where}`,
        [keyspace],
      ).catch(() => [] as Row[]),
      this.rows(
        client,
        `SELECT aggregate_name, argument_types, return_type FROM system_schema.aggregates ${where}`,
        [keyspace],
      ).catch(() => [] as Row[]),
    ]);

    const columnsOf = (table: string): CqlColumnInfo[] =>
      columns
        .filter((r) => str(r, 'table_name') === table)
        .map((r) => {
          const kind = str(r, 'kind') as CqlColumnInfo['kind'];
          const order = str(r, 'clustering_order').toUpperCase();
          return {
            name: str(r, 'column_name'),
            type: str(r, 'type'),
            kind,
            position: kind === 'partition_key' || kind === 'clustering' ? num(r, 'position') : -1,
            order: kind === 'clustering' ? (order === 'DESC' ? 'DESC' : 'ASC') : null,
          } satisfies CqlColumnInfo;
        })
        .sort(
          (a, b) =>
            KIND_ORDER[a.kind] - KIND_ORDER[b.kind] ||
            (a.position >= 0 ? a.position - b.position : a.name.localeCompare(b.name)),
        );
    const tableInfo = (r: Row, nameColumn: string): CqlTableInfo => {
      const name = str(r, nameColumn);
      const compaction = (r.get('compaction') as Record<string, string> | null) ?? {};
      const compression = (r.get('compression') as Record<string, string> | null) ?? {};
      return {
        name,
        comment: str(r, 'comment'),
        columns: columnsOf(name),
        defaultTimeToLive: num(r, 'default_time_to_live'),
        gcGraceSeconds: num(r, 'gc_grace_seconds'),
        compaction: compaction.class ? shortClass(compaction.class) : null,
        compression: compression.enabled !== 'false',
      };
    };
    const byName = <T extends { name: string }>(a: T, b: T) => a.name.localeCompare(b.name);
    return {
      keyspace,
      system: isCassandraSystemKeyspace(keyspace),
      tables: tables.map((r) => tableInfo(r, 'table_name')).sort(byName),
      views: views
        .map((r) => ({
          ...tableInfo(r, 'view_name'),
          baseTable: str(r, 'base_table_name'),
          whereClause: str(r, 'where_clause'),
          includeAllColumns: r.get('include_all_columns') === true,
        }))
        .sort(byName),
      indexes: indexes
        .map((r) => {
          const options = (r.get('options') as Record<string, string> | null) ?? {};
          const { column, target } = readIndexTarget(options.target ?? '');
          return {
            name: str(r, 'index_name'),
            table: str(r, 'table_name'),
            column,
            target,
            // `USING 'sai'` is stored as written; name the class either way.
            className: options.class_name
              ? options.class_name.toLowerCase() === 'sai'
                ? 'StorageAttachedIndex'
                : shortClass(options.class_name)
              : null,
          };
        })
        .sort(byName),
      types: types
        .map((r) => {
          const names = (r.get('field_names') as string[] | null) ?? [];
          const fieldTypes = (r.get('field_types') as string[] | null) ?? [];
          return {
            name: str(r, 'type_name'),
            fields: names.map((name, i) => ({ name, type: fieldTypes[i] ?? '' })),
          };
        })
        .sort(byName),
      functions: functions
        .map((r) => ({
          name: str(r, 'function_name'),
          argumentTypes: (r.get('argument_types') as string[] | null) ?? [],
          returnType: str(r, 'return_type'),
          language: str(r, 'language'),
        }))
        .sort(byName),
      aggregates: aggregates
        .map((r) => ({
          name: str(r, 'aggregate_name'),
          argumentTypes: (r.get('argument_types') as string[] | null) ?? [],
          returnType: str(r, 'return_type'),
        }))
        .sort(byName),
    };
  }
}

/** Keeps Cassandra's message and adds what the user can do about the common refusals. */
export function explain(error: unknown, ran: number, total: number): AppError {
  const appError = toCassandraQueryError(error);
  const message = appError.message;
  let hint: string | null = null;
  if (
    /materiali[sz]ed views? (are|is) disabled|materialized_views_enabled|enable_materialized_views/i.test(
      message,
    )
  ) {
    hint =
      'Materialized views are disabled on this server (materialized_views_enabled: false in cassandra.yaml). An administrator can enable them; otherwise keep a second table that the application writes to.';
  } else if (
    /user[- ]defined functions are disabled|enable_user_defined_functions/i.test(message)
  ) {
    hint =
      'User-defined functions are disabled on this server (user_defined_functions_enabled in cassandra.yaml).';
  } else if (/Cannot achieve consistency level|Not enough replicas|Unavailable/i.test(message)) {
    hint = 'Not enough replicas are up. TRUNCATE needs every node; check nodetool status.';
  } else if (
    /SAI|StorageAttachedIndex/i.test(message) &&
    /not (supported|enabled)/i.test(message)
  ) {
    hint = 'This server does not offer Storage-Attached Indexes; use a built-in secondary index.';
  }
  const progress =
    ran > 0 ? ` (statement ${ran + 1} of ${total}; the earlier ones were applied)` : '';
  if (!hint && !progress) return appError;
  return new AppError(appError.code, `${message}${progress}${hint ? ` — ${hint}` : ''}`, {
    details: appError.details,
    cause: error,
  });
}
