import type cassandra from 'cassandra-driver';
import type {
  ColumnInfo,
  DatabaseInfo,
  DatabaseOverview,
  DatabaseSchema,
  IndexInfo,
  TableInfo,
} from '@jarvis/shared';
import { cqlQuote } from '../db/cassandra.js';

/*
 * Cassandra metadata, read from system_schema into the shapes MySQL's introspection
 * produces. What the app calls a "database" is a keyspace. There are no foreign keys,
 * routines in the SQL sense or triggers to show; the primary key is the partition key
 * followed by the clustering columns.
 */

const SYSTEM_KEYSPACES =
  /^(system|system_schema|system_auth|system_distributed|system_traces|system_views|system_virtual_schema|dse_.*|solr_admin)$/;

const rows = async (client: cassandra.Client, cql: string, params: unknown[] = []) =>
  (await client.execute(cql, params, { prepare: params.length > 0 })).rows;

export async function listKeyspaces(client: cassandra.Client): Promise<DatabaseInfo[]> {
  const result = await rows(client, 'SELECT keyspace_name FROM system_schema.keyspaces');
  return result
    .map((r) => String(r.get('keyspace_name')))
    .sort((a, b) => a.localeCompare(b))
    .map((name) => ({ name, charset: null, collation: null, system: SYSTEM_KEYSPACES.test(name) }));
}

interface CqlColumn {
  table: string;
  name: string;
  kind: 'partition_key' | 'clustering' | 'regular' | 'static';
  position: number;
  order: string;
  type: string;
}

function readColumns(result: cassandra.types.Row[]): CqlColumn[] {
  return result.map((r) => ({
    table: String(r.get('table_name')),
    name: String(r.get('column_name')),
    kind: String(r.get('kind')) as CqlColumn['kind'],
    position: Number(r.get('position')),
    order: String(r.get('clustering_order') ?? 'none'),
    type: String(r.get('type')),
  }));
}

const KIND_ORDER: Record<CqlColumn['kind'], number> = {
  partition_key: 0,
  clustering: 1,
  static: 2,
  regular: 3,
};

/** Partition key, clustering columns, then the rest by name (how cqlsh DESCRIBE lists them). */
function orderColumns(columns: CqlColumn[]): CqlColumn[] {
  return [...columns].sort(
    (a, b) =>
      KIND_ORDER[a.kind] - KIND_ORDER[b.kind] ||
      (a.kind === 'regular' || a.kind === 'static'
        ? a.name.localeCompare(b.name)
        : a.position - b.position),
  );
}

function describeKind(c: CqlColumn): string {
  if (c.kind === 'partition_key') return 'PARTITION KEY';
  if (c.kind === 'clustering')
    return `CLUSTERING ${c.order.toUpperCase() === 'DESC' ? 'DESC' : 'ASC'}`;
  if (c.kind === 'static') return 'STATIC';
  return '';
}

export async function loadKeyspaceSchema(
  client: cassandra.Client,
  keyspace: string,
): Promise<DatabaseSchema> {
  const [tableRows, viewRows, columnRows, indexRows, functionRows, aggregateRows] =
    await Promise.all([
      rows(client, 'SELECT table_name, comment FROM system_schema.tables WHERE keyspace_name = ?', [
        keyspace,
      ]),
      rows(
        client,
        'SELECT view_name, base_table_name, comment FROM system_schema.views WHERE keyspace_name = ?',
        [keyspace],
      ),
      rows(
        client,
        'SELECT table_name, column_name, kind, position, clustering_order, type FROM system_schema.columns WHERE keyspace_name = ?',
        [keyspace],
      ),
      rows(
        client,
        'SELECT table_name, index_name, kind, options FROM system_schema.indexes WHERE keyspace_name = ?',
        [keyspace],
      ),
      rows(
        client,
        'SELECT function_name, argument_names, argument_types, return_type, language FROM system_schema.functions WHERE keyspace_name = ?',
        [keyspace],
      ).catch(() => []),
      rows(
        client,
        'SELECT aggregate_name, argument_types, return_type FROM system_schema.aggregates WHERE keyspace_name = ?',
        [keyspace],
      ).catch(() => []),
    ]);
  const allColumns = readColumns(columnRows);

  const entries: { name: string; view: boolean; comment: string; base?: string }[] = [
    ...tableRows.map((r) => ({
      name: String(r.get('table_name')),
      view: false,
      comment: String(r.get('comment') ?? ''),
    })),
    ...viewRows.map((r) => ({
      name: String(r.get('view_name')),
      view: true,
      comment: String(r.get('comment') ?? ''),
      base: String(r.get('base_table_name')),
    })),
  ].sort((a, b) => a.name.localeCompare(b.name));

  const tables: TableInfo[] = entries.map((entry) => {
    const own = orderColumns(allColumns.filter((c) => c.table === entry.name));
    const partition = own.filter((c) => c.kind === 'partition_key').map((c) => c.name);
    const clustering = own.filter((c) => c.kind === 'clustering').map((c) => c.name);
    const primaryKey = [...partition, ...clustering];
    const columns: ColumnInfo[] = own.map((c, i) => ({
      name: c.name,
      position: i + 1,
      dataType: c.type.replace(/<.*$/, ''),
      columnType: c.type,
      nullable: c.kind === 'regular' || c.kind === 'static',
      defaultValue: null,
      isPrimaryKey: primaryKey.includes(c.name),
      autoIncrement: false,
      generated: false,
      extra: describeKind(c),
      comment: '',
      charMaxLength: null,
      numericPrecision: null,
      numericScale: null,
    }));
    const indexes: IndexInfo[] = [
      {
        name: 'PRIMARY',
        unique: true,
        primary: true,
        type: partition.length > 1 ? 'COMPOSITE PARTITION' : 'PARTITION',
        columns: primaryKey.map((name) => ({ name, subPart: null })),
      },
      ...indexRows
        .filter((r) => String(r.get('table_name')) === entry.name)
        .map((r) => {
          const options = (r.get('options') as Record<string, string> | null) ?? {};
          const target = options.target ?? '';
          return {
            name: String(r.get('index_name')),
            unique: false,
            primary: false,
            type: options.class_name ? 'CUSTOM' : String(r.get('kind') ?? 'COMPOSITES'),
            columns: target
              .split(',')
              .map((t) =>
                t
                  .trim()
                  .replace(/^(keys|values|entries|full)\((.*)\)$/, '$2')
                  .replace(/^"(.*)"$/, '$1'),
              )
              .filter(Boolean)
              .map((name) => ({ name, subPart: null })),
          };
        }),
    ];
    return {
      name: entry.name,
      type: entry.view ? 'view' : 'table',
      engine: entry.view ? `materialized view of ${entry.base ?? ''}` : null,
      rowEstimate: null,
      dataBytes: null,
      indexBytes: null,
      collation: null,
      comment: entry.comment,
      createdAt: null,
      updatedAt: null,
      autoIncrement: null,
      columns,
      primaryKey,
      indexes,
      foreignKeys: [],
      checks: [],
    };
  });

  const routines: DatabaseSchema['routines'] = [
    ...functionRows.map((r) => {
      const names = (r.get('argument_names') as string[] | null) ?? [];
      const types = (r.get('argument_types') as string[] | null) ?? [];
      return {
        name: String(r.get('function_name')),
        type: 'function' as const,
        parameters: names.map((name, i) => ({
          name,
          mode: 'IN' as const,
          dataType: types[i] ?? '',
        })),
        returns: String(r.get('return_type') ?? ''),
        deterministic: false,
        dataAccess: String(r.get('language') ?? ''),
        securityType: 'INVOKER' as const,
        definer: '',
        comment: '',
        createdAt: null,
        modifiedAt: null,
      };
    }),
    ...aggregateRows.map((r) => {
      const types = (r.get('argument_types') as string[] | null) ?? [];
      return {
        name: String(r.get('aggregate_name')),
        type: 'function' as const,
        parameters: types.map((dataType, i) => ({
          name: `arg${i + 1}`,
          mode: 'IN' as const,
          dataType,
        })),
        returns: String(r.get('return_type') ?? ''),
        deterministic: false,
        dataAccess: 'AGGREGATE',
        securityType: 'INVOKER' as const,
        definer: '',
        comment: '',
        createdAt: null,
        modifiedAt: null,
      };
    }),
  ].sort((a, b) => a.name.localeCompare(b.name));

  return {
    database: keyspace,
    tables,
    relationships: [],
    routines,
    triggers: [],
    loadedAt: new Date().toISOString(),
  };
}

function formatReplication(replication: Record<string, string> | null): string {
  if (!replication) return '';
  const entries = Object.entries(replication).map(([k, v]) =>
    k === 'class' ? `'class': '${v}'` : `'${k}': '${v}'`,
  );
  return `{${entries.join(', ')}}`;
}

/** Overview of a keyspace and the node answering (system.local and system.peers). */
export async function loadKeyspaceOverview(
  client: cassandra.Client,
  keyspace: string,
): Promise<DatabaseOverview> {
  const unavailable: DatabaseOverview['unavailable'] = [];
  const local = (
    await rows(
      client,
      'SELECT release_version, cluster_name, data_center, rack, partitioner, cql_version, native_protocol_version FROM system.local',
    )
  )[0];
  const ks = (
    await rows(
      client,
      'SELECT durable_writes, replication FROM system_schema.keyspaces WHERE keyspace_name = ?',
      [keyspace],
    )
  )[0];
  const peers = await rows(
    client,
    'SELECT peer, data_center, release_version FROM system.peers',
  ).catch(() => {
    unavailable.push('status');
    return [] as cassandra.types.Row[];
  });
  const tableCount = (
    await rows(client, 'SELECT table_name FROM system_schema.tables WHERE keyspace_name = ?', [
      keyspace,
    ])
  ).length;
  const str = (row: cassandra.types.Row | undefined, column: string) => {
    const v = row?.get(column);
    return v == null ? null : String(v);
  };
  const dcs = new Set(
    [str(local, 'data_center'), ...peers.map((p) => str(p, 'data_center'))].filter(Boolean),
  );
  return {
    database: keyspace,
    server: {
      version: local ? `Cassandra ${str(local, 'release_version') ?? ''}`.trim() : null,
      versionComment: str(local, 'cluster_name') ? `Cluster "${str(local, 'cluster_name')}"` : null,
      uptimeSeconds: null,
    },
    charset: null,
    collation: null,
    sizes: null,
    columnCollations: [],
    eventCount: null,
    status: [
      { name: 'Cluster', value: str(local, 'cluster_name') ?? '' },
      { name: 'Nodes', value: String(peers.length + 1) },
      { name: 'Data centres', value: [...dcs].join(', ') },
      {
        name: 'This node: data centre / rack',
        value: `${str(local, 'data_center') ?? ''} / ${str(local, 'rack') ?? ''}`,
      },
      { name: 'Tables in keyspace', value: String(tableCount) },
      {
        name: 'Replication',
        value: formatReplication((ks?.get('replication') as Record<string, string>) ?? null),
      },
      { name: 'Durable writes', value: String(ks?.get('durable_writes') ?? '') },
    ].filter((s) => s.value !== ''),
    variables: [
      { name: 'partitioner', value: str(local, 'partitioner') ?? '' },
      { name: 'cql_version', value: str(local, 'cql_version') ?? '' },
      { name: 'native_protocol_version', value: str(local, 'native_protocol_version') ?? '' },
    ].filter((v) => v.value !== ''),
    unavailable: [...unavailable, 'sizes'],
    loadedAt: new Date().toISOString(),
  };
}

/** A CREATE statement rebuilt from system_schema, in the style of cqlsh's DESCRIBE. */
export async function cqlObjectDdl(
  client: cassandra.Client,
  keyspace: string,
  kind: 'table' | 'view' | 'procedure' | 'function' | 'trigger',
  name: string,
  table?: TableInfo,
): Promise<string | null> {
  const qualified = `${cqlQuote(keyspace)}.${cqlQuote(name)}`;
  if (kind === 'function') {
    const fn = (
      await rows(
        client,
        'SELECT argument_names, argument_types, return_type, language, body, called_on_null_input FROM system_schema.functions WHERE keyspace_name = ? AND function_name = ?',
        [keyspace, name],
      ).catch(() => [])
    )[0];
    if (!fn) return null;
    const names = (fn.get('argument_names') as string[]) ?? [];
    const types = (fn.get('argument_types') as string[]) ?? [];
    const args = names.map((n, i) => `${n} ${types[i] ?? ''}`).join(', ');
    return [
      `CREATE FUNCTION ${qualified}(${args})`,
      `  ${fn.get('called_on_null_input') ? 'CALLED' : 'RETURNS NULL'} ON NULL INPUT`,
      `  RETURNS ${String(fn.get('return_type'))}`,
      `  LANGUAGE ${String(fn.get('language'))}`,
      `  AS $$${String(fn.get('body'))}$$;`,
    ].join('\n');
  }
  if (!table || (kind !== 'table' && kind !== 'view')) return null;
  const partition = table.columns
    .filter((c) => c.extra === 'PARTITION KEY')
    .map((c) => cqlQuote(c.name));
  const clustering = table.columns.filter((c) => c.extra.startsWith('CLUSTERING'));
  const key = partition.length > 1 ? `(${partition.join(', ')})` : (partition[0] ?? '');
  const primaryKey = [key, ...clustering.map((c) => cqlQuote(c.name))].join(', ');
  const order = clustering.map(
    (c) => `${cqlQuote(c.name)} ${c.extra.endsWith('DESC') ? 'DESC' : 'ASC'}`,
  );
  const options: string[] = [];
  if (order.length) options.push(`CLUSTERING ORDER BY (${order.join(', ')})`);
  if (table.comment) options.push(`comment = '${table.comment.replace(/'/g, "''")}'`);
  const withClause = options.length ? `\nWITH ${options.join('\n  AND ')}` : '';

  if (kind === 'view') {
    const view = (
      await rows(
        client,
        'SELECT base_table_name, where_clause, include_all_columns FROM system_schema.views WHERE keyspace_name = ? AND view_name = ?',
        [keyspace, name],
      )
    )[0];
    if (!view) return null;
    const select = view.get('include_all_columns')
      ? '*'
      : table.columns.map((c) => cqlQuote(c.name)).join(', ');
    return `CREATE MATERIALIZED VIEW ${qualified} AS\n  SELECT ${select}\n  FROM ${cqlQuote(keyspace)}.${cqlQuote(String(view.get('base_table_name')))}\n  WHERE ${String(view.get('where_clause'))}\n  PRIMARY KEY (${primaryKey})${withClause};`;
  }

  const lines = table.columns.map(
    (c) => `  ${cqlQuote(c.name)} ${c.columnType}${c.extra === 'STATIC' ? ' STATIC' : ''}`,
  );
  lines.push(`  PRIMARY KEY (${primaryKey})`);
  const ddl = [`CREATE TABLE ${qualified} (\n${lines.join(',\n')}\n)${withClause};`];
  const indexRows = await rows(
    client,
    'SELECT index_name, options FROM system_schema.indexes WHERE keyspace_name = ? AND table_name = ?',
    [keyspace, name],
  );
  for (const r of indexRows) {
    const opts = (r.get('options') as Record<string, string> | null) ?? {};
    const using = opts.class_name ? ` USING '${opts.class_name}'` : '';
    ddl.push(
      `CREATE INDEX ${cqlQuote(String(r.get('index_name')))} ON ${qualified} (${opts.target ?? ''})${using};`,
    );
  }
  return ddl.join('\n');
}
