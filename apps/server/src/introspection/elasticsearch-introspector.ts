import type { Client } from '@elastic/elasticsearch';
import type {
  ColumnInfo,
  DatabaseInfo,
  DatabaseOverview,
  DatabaseSchema,
  TableInfo,
} from '@jarvis/shared';
import { elasticRequest } from '../db/elasticsearch.js';

/*
 * Elasticsearch in V.E.R.O.N.I.C.A.'s terms: the cluster is the one "database"; its
 * indices and data streams are the tables and aliases the views; mapped fields are the
 * columns (dotted paths, multi-fields as `name.keyword`); documents are the rows.
 * Hidden and system indices (names starting with a dot) are left out.
 */

interface CatIndex {
  index: string;
  health?: string;
  status?: string;
  'docs.count'?: string | null;
  'store.size'?: string | null;
  'pri.store.size'?: string | null;
  pri?: string;
  rep?: string;
  'creation.date.string'?: string;
}

interface FieldMapping {
  type?: string;
  properties?: Record<string, FieldMapping>;
  fields?: Record<string, FieldMapping>;
  index?: boolean;
  doc_values?: boolean;
  format?: string;
  null_value?: unknown;
  copy_to?: string | string[];
}

type MappingResponse = Record<
  string,
  { mappings?: { properties?: Record<string, FieldMapping>; _meta?: unknown } }
>;
type AliasResponse = Record<
  string,
  { aliases?: Record<string, { is_write_index?: boolean; filter?: unknown }> }
>;
interface DataStreamResponse {
  data_streams?: {
    name: string;
    indices?: { index_name: string }[];
    status?: string;
    template?: string;
  }[];
}

const num = (value: unknown): number | null => {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};

const hidden = (name: string) => name.startsWith('.');

/** The one "database": the cluster itself. */
export async function listElasticClusters(client: Client): Promise<DatabaseInfo[]> {
  const info = await elasticRequest<{ cluster_name?: string; version?: { number?: string } }>(
    client,
    'GET',
    '/',
  );
  return [
    {
      name: info.cluster_name ?? 'elasticsearch',
      charset: null,
      collation: info.version?.number ? `Elasticsearch ${info.version.number}` : null,
      system: false,
    },
  ];
}

/** Every mapped field, depth first, as columns. `_id` comes first and is the key. */
export function mappingColumns(properties: Record<string, FieldMapping> | undefined): ColumnInfo[] {
  const columns: ColumnInfo[] = [
    column('_id', '_id', 'keyword', 1, { key: true, extra: 'DOCUMENT ID' }),
  ];
  const walk = (props: Record<string, FieldMapping>, prefix: string) => {
    for (const [name, field] of Object.entries(props)) {
      const path = prefix ? `${prefix}.${name}` : name;
      const type = field.type ?? (field.properties ? 'object' : 'object');
      if (field.type || !field.properties) {
        const details = [
          field.format ? `format ${field.format}` : '',
          field.index === false ? 'not indexed' : '',
          field.doc_values === false ? 'no doc values' : '',
        ].filter(Boolean);
        columns.push(
          column(path, path, type, columns.length + 1, {
            extra: [type === 'nested' ? 'NESTED' : '', ...details].filter(Boolean).join(', '),
            defaultValue: field.null_value === undefined ? null : JSON.stringify(field.null_value),
          }),
        );
      }
      if (field.properties) walk(field.properties, path);
      for (const [sub, multi] of Object.entries(field.fields ?? {})) {
        const subPath = `${path}.${sub}`;
        columns.push(
          column(subPath, subPath, multi.type ?? 'keyword', columns.length + 1, {
            extra: `MULTI-FIELD of ${path}`,
          }),
        );
      }
    }
  };
  walk(properties ?? {}, '');
  return columns;
}

function column(
  name: string,
  _path: string,
  type: string,
  position: number,
  opts: { key?: boolean; extra?: string; defaultValue?: string | null } = {},
): ColumnInfo {
  return {
    name,
    position,
    dataType: type,
    columnType: type,
    nullable: !opts.key,
    defaultValue: opts.defaultValue ?? null,
    isPrimaryKey: opts.key ?? false,
    autoIncrement: false,
    generated: false,
    extra: opts.extra ?? '',
    comment: '',
    charMaxLength: null,
    numericPrecision: null,
    numericScale: null,
  };
}

function tableInfo(
  name: string,
  type: 'table' | 'view',
  engine: string,
  columns: ColumnInfo[],
  facts: { docs?: number | null; bytes?: number | null; created?: string | null; comment?: string },
): TableInfo {
  return {
    name,
    type,
    engine,
    rowEstimate: facts.docs ?? null,
    dataBytes: facts.bytes ?? null,
    indexBytes: null,
    collation: null,
    comment: facts.comment ?? '',
    createdAt: facts.created ?? null,
    updatedAt: null,
    autoIncrement: null,
    columns,
    primaryKey: ['_id'],
    indexes: [],
    foreignKeys: [],
    checks: [],
  };
}

export async function loadElasticSchema(client: Client, cluster: string): Promise<DatabaseSchema> {
  const [cat, mappings, aliases, streams] = await Promise.all([
    elasticRequest<CatIndex[]>(client, 'GET', '/_cat/indices', undefined, {
      querystring: {
        format: 'json',
        bytes: 'b',
        h: 'index,health,status,docs.count,store.size,pri,rep,creation.date.string',
        expand_wildcards: 'open,closed',
      },
    }),
    elasticRequest<MappingResponse>(client, 'GET', '/_mapping'),
    elasticRequest<AliasResponse>(client, 'GET', '/_alias').catch(() => ({}) as AliasResponse),
    elasticRequest<DataStreamResponse>(client, 'GET', '/_data_stream').catch(
      () => ({}) as DataStreamResponse,
    ),
  ]);
  const catByName = new Map(cat.map((c) => [c.index, c]));
  const propsOf = (index: string) => mappings[index]?.mappings?.properties;

  const tables: TableInfo[] = [];
  for (const c of [...cat].sort((a, b) => a.index.localeCompare(b.index))) {
    if (hidden(c.index)) continue;
    const comment = [
      c.health ? `health ${c.health}` : '',
      c.status && c.status !== 'open' ? c.status : '',
      c.pri ? `${c.pri} primary shard(s), ${c.rep ?? 0} replica(s)` : '',
    ]
      .filter(Boolean)
      .join(' · ');
    tables.push(
      tableInfo(c.index, 'table', 'index', mappingColumns(propsOf(c.index)), {
        docs: num(c['docs.count']),
        bytes: num(c['store.size']),
        created: c['creation.date.string'] ?? null,
        comment,
      }),
    );
  }
  // Data streams: documents live in hidden backing indices; the newest one has the mapping.
  for (const ds of streams.data_streams ?? []) {
    if (hidden(ds.name)) continue;
    const backing = (ds.indices ?? []).map((i) => i.index_name);
    const newest = backing[backing.length - 1];
    const docs = backing.reduce((n, i) => n + (num(catByName.get(i)?.['docs.count']) ?? 0), 0);
    const bytes = backing.reduce((n, i) => n + (num(catByName.get(i)?.['store.size']) ?? 0), 0);
    tables.push(
      tableInfo(ds.name, 'table', 'data stream', mappingColumns(newest ? propsOf(newest) : {}), {
        docs,
        bytes,
        comment: `data stream · ${backing.length} backing index(es)${ds.template ? ` · template ${ds.template}` : ''}`,
      }),
    );
  }
  // Aliases: a name for one or more indices, like a view.
  const aliasTargets = new Map<string, string[]>();
  for (const [index, entry] of Object.entries(aliases)) {
    for (const alias of Object.keys(entry.aliases ?? {})) {
      if (hidden(alias)) continue;
      aliasTargets.set(alias, [...(aliasTargets.get(alias) ?? []), index]);
    }
  }
  for (const [alias, targets] of [...aliasTargets].sort(([a], [b]) => a.localeCompare(b))) {
    const first = targets.find((t) => propsOf(t));
    tables.push(
      tableInfo(alias, 'view', 'alias', mappingColumns(first ? propsOf(first) : {}), {
        docs: targets.reduce((n, i) => n + (num(catByName.get(i)?.['docs.count']) ?? 0), 0),
        comment: `alias of ${targets.join(', ')}`,
      }),
    );
  }

  return {
    database: cluster,
    tables,
    relationships: [],
    routines: [],
    triggers: [],
    loadedAt: new Date().toISOString(),
  };
}

interface HealthResponse {
  cluster_name?: string;
  status?: string;
  number_of_nodes?: number;
  number_of_data_nodes?: number;
  active_primary_shards?: number;
  active_shards?: number;
  relocating_shards?: number;
  initializing_shards?: number;
  unassigned_shards?: number;
  number_of_pending_tasks?: number;
  active_shards_percent_as_number?: number;
}

interface ClusterStats {
  indices?: { count?: number; docs?: { count?: number }; store?: { size_in_bytes?: number } };
  nodes?: { jvm?: { max_uptime_in_millis?: number }; versions?: string[] };
}

export async function loadElasticOverview(
  client: Client,
  cluster: string,
): Promise<DatabaseOverview> {
  const unavailable: DatabaseOverview['unavailable'] = [];
  const info = await elasticRequest<{
    version?: { number?: string; build_flavor?: string; lucene_version?: string };
    tagline?: string;
  }>(client, 'GET', '/');
  const health = await elasticRequest<HealthResponse>(client, 'GET', '/_cluster/health').catch(
    () => {
      unavailable.push('status');
      return null;
    },
  );
  const stats = await elasticRequest<ClusterStats>(client, 'GET', '/_cluster/stats').catch(() => {
    unavailable.push('sizes');
    return null;
  });
  const status = health
    ? [
        ['status', health.status],
        ['number_of_nodes', health.number_of_nodes],
        ['number_of_data_nodes', health.number_of_data_nodes],
        ['active_primary_shards', health.active_primary_shards],
        ['active_shards', health.active_shards],
        ['relocating_shards', health.relocating_shards],
        ['initializing_shards', health.initializing_shards],
        ['unassigned_shards', health.unassigned_shards],
        ['number_of_pending_tasks', health.number_of_pending_tasks],
        ['active_shards_percent', health.active_shards_percent_as_number?.toFixed(1)],
      ].flatMap(([name, value]) =>
        value === undefined ? [] : [{ name: String(name), value: String(value) }],
      )
    : [];
  const uptimeMs = stats?.nodes?.jvm?.max_uptime_in_millis;
  return {
    database: cluster,
    server: {
      version: info.version?.number ? `Elasticsearch ${info.version.number}` : null,
      versionComment:
        [
          info.version?.build_flavor ? `${info.version.build_flavor} build` : '',
          info.version?.lucene_version ? `Lucene ${info.version.lucene_version}` : '',
        ]
          .filter(Boolean)
          .join(' · ') || null,
      uptimeSeconds: uptimeMs === undefined ? null : Math.round(uptimeMs / 1000),
    },
    charset: null,
    collation: health?.status ? `health ${health.status}` : null,
    sizes: stats?.indices?.store
      ? { dataBytes: stats.indices.store.size_in_bytes ?? 0, indexBytes: 0, freeBytes: 0 }
      : null,
    columnCollations: [],
    eventCount: null,
    status,
    variables: [
      { name: 'indices', value: String(stats?.indices?.count ?? '—') },
      { name: 'documents', value: String(stats?.indices?.docs?.count ?? '—') },
      ...(stats?.nodes?.versions?.length
        ? [{ name: 'node_versions', value: stats.nodes.versions.join(', ') }]
        : []),
    ],
    unavailable,
    loadedAt: new Date().toISOString(),
  };
}

/** The settings and mappings of an index (or the indices behind an alias or data stream), as JSON. */
export async function elasticDefinition(client: Client, name: string): Promise<string> {
  const response = await elasticRequest<Record<string, unknown>>(
    client,
    'GET',
    `/${encodeURIComponent(name)}`,
  );
  return JSON.stringify(response, null, 2);
}
