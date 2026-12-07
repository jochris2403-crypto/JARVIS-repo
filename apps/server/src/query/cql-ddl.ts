import {
  checkCqlType,
  cqlTypeUdts,
  formatCqlType,
  isCassandraSystemKeyspace,
  parseCqlType,
  quoteCql,
  type CassandraClusterInfo,
  type CqlColumnInfo,
  type CqlKeyspaceObjects,
  type CqlReplication,
  type CqlTableInfo,
  type CqlTableOptions,
  type CqlType,
  type CqlTypeRole,
  type ManagedKeyspace,
  type ManagePreview,
  type ManageRisk,
  type ParsedCqlManageOperation,
} from '@jarvis/shared';
import { AppError } from '../errors/app-error.js';

/*
 * Cassandra DDL planning: a structured request plus what the cluster holds becomes
 * the exact CQL to run, its risk and its consequences. Pure: the service reads the
 * cluster and runs the statements. Names are matched exactly (quoted CQL names are
 * case-sensitive) and always written quoted; literals are escaped; types are
 * re-emitted from their parse.
 */

export interface CqlPlanContext {
  cluster: CassandraClusterInfo;
  keyspaces: readonly ManagedKeyspace[];
  /** The objects of the keyspace the operation addresses; null for create keyspace. */
  objects: CqlKeyspaceObjects | null;
}

export interface CqlPlan extends ManagePreview {
  /** The object the change leaves behind (or removed). */
  name: string;
}

type Op<A extends ParsedCqlManageOperation['action']> = Extract<
  ParsedCqlManageOperation,
  { action: A }
>;

const q = quoteCql;
const qualified = (keyspace: string, name: string) => `${q(keyspace)}.${q(name)}`;
/** A CQL string literal. */
export const cqlLiteral = (value: string) => `'${value.replace(/'/g, "''")}'`;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const list = (names: readonly string[]) => names.join(', ');

function bad(message: string): AppError {
  return new AppError('VALIDATION_FAILED', message);
}
function conflict(message: string): AppError {
  return new AppError('CONFLICT', message);
}

/** Major version of a release string such as `5.0.9`; null when unknown. */
export function majorVersion(release: string | null): number | null {
  const m = /^(\d+)\./.exec(release ?? '');
  return m ? Number(m[1]) : null;
}

const SNAPSHOT_NOTE =
  'With auto_snapshot on (the default), each node keeps a snapshot of the files it deletes: it can be restored by hand and uses disk until removed with nodetool clearsnapshot.';

function caseNote(name: string, what: string): string | null {
  return /[A-Z]/.test(name)
    ? `The ${what} name has capital letters, so CQL must always quote it ("${name}"). Unquoted, ${name} means ${name.toLowerCase()}.`
    : null;
}

// ---------------------------------------------------------------------------
// Replication
// ---------------------------------------------------------------------------

export function replicationCql(replication: CqlReplication): string {
  if (replication.strategy === 'SimpleStrategy') {
    return `{'class': 'SimpleStrategy', 'replication_factor': '${replication.replicationFactor}'}`;
  }
  const entries = Object.entries(replication.dataCenters)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([dc, rf]) => `${cqlLiteral(dc)}: '${rf}'`);
  return `{'class': 'NetworkTopologyStrategy', ${entries.join(', ')}}`;
}

/** Replication factor per data centre (SimpleStrategy spreads over the whole cluster: key ''). */
function factors(replication: CqlReplication): Map<string, number> {
  return replication.strategy === 'SimpleStrategy'
    ? new Map([['', replication.replicationFactor]])
    : new Map(Object.entries(replication.dataCenters));
}

function currentFactors(keyspace: ManagedKeyspace): Map<string, number> {
  const { replication } = keyspace;
  if (replication.strategy === 'SimpleStrategy')
    return new Map([['', replication.replicationFactor ?? 0]]);
  return new Map(Object.entries(replication.dataCenters));
}

/**
 * Checks data-centre names against the cluster and explains replication factors
 * the nodes cannot satisfy. Returns the warnings (each makes the change "caution").
 */
function replicationWarnings(replication: CqlReplication, cluster: CassandraClusterInfo): string[] {
  const warnings: string[] = [];
  const nodesByDc = new Map(cluster.dataCenters.map((d) => [d.name, d.nodes]));
  const totalNodes = cluster.dataCenters.reduce((n, d) => n + d.nodes, 0);
  const quorumNote = (rf: number, nodes: number, level: string) => {
    const quorum = Math.floor(rf / 2) + 1;
    return quorum > nodes
      ? ` Reads and writes at ${level} need ${quorum} replicas and will fail until more nodes join; consistency ONE still works.`
      : ' Some replicas cannot be placed until more nodes join.';
  };
  if (replication.strategy === 'SimpleStrategy') {
    const rf = replication.replicationFactor;
    if (totalNodes > 0 && rf > totalNodes) {
      warnings.push(
        `Replication factor ${rf} is more than the ${plural(totalNodes, 'node')} in the cluster.${quorumNote(rf, totalNodes, 'QUORUM')}`,
      );
    }
    if (cluster.dataCenters.length > 1) {
      warnings.push(
        'SimpleStrategy ignores data centres, so replicas may all land in one of them. Use NetworkTopologyStrategy for clusters with several data centres.',
      );
    }
    return warnings;
  }
  for (const [dc, rf] of Object.entries(replication.dataCenters)) {
    const nodes = nodesByDc.get(dc);
    if (nodes === undefined) {
      const known = cluster.dataCenters.map((d) => d.name);
      throw bad(
        `No node reports a data centre named "${dc}".${known.length ? ` This cluster has ${list(known)}.` : ''}`,
      );
    }
    if (rf > nodes) {
      warnings.push(
        `${dc} has ${plural(nodes, 'node')} but replication factor ${rf}.${quorumNote(rf, nodes, 'LOCAL_QUORUM and QUORUM')}`,
      );
    }
  }
  return warnings;
}

function describeReplication(replication: CqlReplication): string {
  if (replication.strategy === 'SimpleStrategy')
    return `SimpleStrategy, replication factor ${replication.replicationFactor}`;
  const dcs = Object.entries(replication.dataCenters)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([dc, rf]) => `${dc}: ${rf}`);
  return `NetworkTopologyStrategy (${dcs.join(', ')})`;
}

// ---------------------------------------------------------------------------
// Lookups
// ---------------------------------------------------------------------------

function findKeyspace(ctx: CqlPlanContext, name: string): ManagedKeyspace {
  const keyspace = ctx.keyspaces.find((k) => k.name === name);
  if (!keyspace) {
    const other = ctx.keyspaces.find((k) => k.name.toLowerCase() === name.toLowerCase());
    throw AppError.notFound(
      `No keyspace named "${name}" on this cluster.${other ? ` Did you mean ${other.name}? Keyspace names are case-sensitive.` : ''}`,
    );
  }
  return keyspace;
}

function objectsOf(ctx: CqlPlanContext, keyspace: string): CqlKeyspaceObjects {
  if (isCassandraSystemKeyspace(keyspace)) {
    throw new AppError(
      'FORBIDDEN',
      `${keyspace} is one of Cassandra's own keyspaces; JARVIS does not change it.`,
    );
  }
  const ks = findKeyspace(ctx, keyspace);
  if (!ctx.objects || ctx.objects.keyspace !== ks.name) {
    throw new AppError('INTERNAL_ERROR', `The objects of ${keyspace} were not loaded.`);
  }
  return ctx.objects;
}

function findTable(objects: CqlKeyspaceObjects, name: string): CqlTableInfo {
  const table = objects.tables.find((t) => t.name === name);
  if (table) return table;
  if (objects.views.some((v) => v.name === name)) {
    throw bad(`${name} is a materialized view, not a table. Change its base table instead.`);
  }
  throw AppError.notFound(`No table named "${name}" in ${objects.keyspace}.`);
}

function assertTableNameFree(objects: CqlKeyspaceObjects, name: string): void {
  const clash =
    objects.tables.find((t) => t.name === name) ?? objects.views.find((v) => v.name === name);
  if (clash) {
    const kind = objects.tables.includes(clash as CqlTableInfo) ? 'table' : 'materialized view';
    throw conflict(`A ${kind} named "${name}" already exists in ${objects.keyspace}.`);
  }
}

const isKey = (c: CqlColumnInfo) => c.kind === 'partition_key' || c.kind === 'clustering';
const keyColumns = (t: CqlTableInfo) => t.columns.filter(isKey);
const viewsOf = (objects: CqlKeyspaceObjects, table: string) =>
  objects.views.filter((v) => v.baseTable === table).map((v) => v.name);
const isCounterTable = (t: CqlTableInfo) =>
  t.columns.some((c) => !isKey(c) && c.type.toLowerCase() === 'counter');

/** Parses and checks a type for a role, and that every UDT it names exists. */
function resolveType(
  objects: CqlKeyspaceObjects,
  text: string,
  role: CqlTypeRole,
  what: string,
  self?: string,
): CqlType {
  const checked = checkCqlType(text, role);
  if (!checked.ok) throw bad(`${what}: ${checked.message}`);
  for (const udt of cqlTypeUdts(checked.type)) {
    if (udt === self) throw bad(`${what}: a type cannot contain itself.`);
    if (!objects.types.some((t) => t.name === udt)) {
      throw bad(`${what}: there is no type named "${udt}" in ${objects.keyspace}.`);
    }
  }
  return checked.type;
}

/** Duplicate names, exactly or differing only in case (legal when quoted, but a trap). */
function assertUniqueNames(names: readonly string[], what: string): void {
  const seen = new Map<string, string>();
  for (const name of names) {
    const lower = name.toLowerCase();
    const previous = seen.get(lower);
    if (previous !== undefined) {
      throw bad(
        previous === name
          ? `There are two ${what}s named ${name}.`
          : `${previous} and ${name} differ only in case; give them distinct names.`,
      );
    }
    seen.set(lower, name);
  }
}

function plan(
  op: ParsedCqlManageOperation,
  parts: Omit<CqlPlan, 'action' | 'consequences'> & { consequences: (string | null)[] },
): CqlPlan {
  return {
    action: op.action,
    ...parts,
    consequences: parts.consequences.filter((c): c is string => c !== null),
  };
}

// ---------------------------------------------------------------------------
// Table options
// ---------------------------------------------------------------------------

/** `WITH` clauses for the options given, in a stable order. */
function optionClauses(options: CqlTableOptions): string[] {
  const clauses: string[] = [];
  if (options.comment !== undefined) clauses.push(`comment = ${cqlLiteral(options.comment)}`);
  if (options.defaultTimeToLive !== undefined)
    clauses.push(`default_time_to_live = ${options.defaultTimeToLive}`);
  if (options.gcGraceSeconds !== undefined)
    clauses.push(`gc_grace_seconds = ${options.gcGraceSeconds}`);
  if (options.compaction !== undefined)
    clauses.push(`compaction = {'class': '${options.compaction}'}`);
  if (options.compression !== undefined)
    clauses.push(
      options.compression
        ? "compression = {'class': 'LZ4Compressor'}"
        : "compression = {'enabled': 'false'}",
    );
  return clauses;
}

function checkOptions(options: CqlTableOptions, ctx: CqlPlanContext, counter: boolean): void {
  if (
    options.compaction === 'UnifiedCompactionStrategy' &&
    (majorVersion(ctx.cluster.releaseVersion) ?? 0) < 5
  ) {
    throw bad('UnifiedCompactionStrategy needs Cassandra 5 or later.');
  }
  if (counter && (options.defaultTimeToLive ?? 0) > 0) {
    throw bad('Tables with counter columns cannot have a default time to live.');
  }
}

function duration(seconds: number): string {
  if (seconds === 0) return '0 seconds';
  const units: [number, string][] = [
    [86400, 'day'],
    [3600, 'hour'],
    [60, 'minute'],
  ];
  for (const [size, unit] of units) {
    if (seconds % size === 0) return plural(seconds / size, unit);
  }
  return plural(seconds, 'second');
}

// ---------------------------------------------------------------------------
// The planners
// ---------------------------------------------------------------------------

export function planCqlChange(op: ParsedCqlManageOperation, ctx: CqlPlanContext): CqlPlan {
  switch (op.action) {
    case 'createKeyspace':
      return planCreateKeyspace(op, ctx);
    case 'alterKeyspace':
      return planAlterKeyspace(op, ctx);
    case 'dropKeyspace':
      return planDropKeyspace(op, ctx);
    case 'createCqlTable':
      return planCreateTable(op, ctx);
    case 'addCqlColumns':
      return planAddColumns(op, ctx);
    case 'dropCqlColumns':
      return planDropColumns(op, ctx);
    case 'renameCqlColumn':
      return planRenameColumn(op, ctx);
    case 'alterCqlTableOptions':
      return planAlterOptions(op, ctx);
    case 'dropCqlTable':
      return planDropTable(op, ctx);
    case 'truncateCqlTable':
      return planTruncate(op, ctx);
    case 'createIndex':
      return planCreateIndex(op, ctx);
    case 'dropIndex':
      return planDropIndex(op, ctx);
    case 'createMaterializedView':
      return planCreateView(op, ctx);
    case 'dropMaterializedView':
      return planDropView(op, ctx);
    case 'createType':
      return planCreateType(op, ctx);
    case 'alterType':
      return planAlterType(op, ctx);
    case 'dropType':
      return planDropType(op, ctx);
    case 'dropFunction':
    case 'dropAggregate':
      return planDropFunction(op, ctx);
  }
}

function planCreateKeyspace(op: Op<'createKeyspace'>, ctx: CqlPlanContext): CqlPlan {
  if (isCassandraSystemKeyspace(op.name)) {
    throw bad(`${op.name} is a name Cassandra reserves for its own keyspaces.`);
  }
  const warnings = replicationWarnings(op.replication, ctx.cluster);
  const exists = ctx.keyspaces.some((k) => k.name === op.name);
  if (exists && !op.ifNotExists) throw conflict(`A keyspace named "${op.name}" already exists.`);
  const statement = `CREATE KEYSPACE ${op.ifNotExists ? 'IF NOT EXISTS ' : ''}${q(op.name)}\n  WITH replication = ${replicationCql(op.replication)}\n  AND durable_writes = ${op.durableWrites}`;
  return plan(op, {
    statements: [statement],
    risk: warnings.length > 0 || !op.durableWrites ? 'caution' : 'safe',
    summary: exists
      ? `${op.name} already exists, so IF NOT EXISTS makes this do nothing.`
      : `Creates an empty keyspace ${op.name} (${describeReplication(op.replication)}).`,
    consequences: [
      ...warnings,
      op.durableWrites
        ? null
        : 'durable_writes = false skips the commit log: writes are faster, but anything not yet flushed to disk is lost if a node stops unexpectedly.',
      caseNote(op.name, 'keyspace'),
    ],
    typedConfirmation: null,
    database: op.name,
    name: op.name,
  });
}

function planAlterKeyspace(op: Op<'alterKeyspace'>, ctx: CqlPlanContext): CqlPlan {
  if (isCassandraSystemKeyspace(op.name)) {
    throw new AppError(
      'FORBIDDEN',
      `${op.name} is one of Cassandra's own keyspaces; JARVIS does not change it.`,
    );
  }
  const keyspace = findKeyspace(ctx, op.name);
  if (keyspace.replication.strategy === 'LocalStrategy') {
    throw new AppError(
      'FORBIDDEN',
      `${keyspace.name} uses LocalStrategy (node-local data); its replication cannot be changed.`,
    );
  }
  const clauses: string[] = [];
  const consequences: (string | null)[] = [];
  let warnings: string[] = [];
  if (op.replication) {
    warnings = replicationWarnings(op.replication, ctx.cluster);
    const before = currentFactors(keyspace);
    const after = factors(op.replication);
    const sameStrategy = keyspace.replication.strategy === op.replication.strategy;
    const unchanged =
      sameStrategy &&
      before.size === after.size &&
      [...after].every(([dc, rf]) => before.get(dc) === rf);
    if (!unchanged) {
      clauses.push(`replication = ${replicationCql(op.replication)}`);
      const increased = [...after].some(([dc, rf]) => rf > (before.get(dc) ?? 0));
      const decreased = [...before].some(([dc, rf]) => (after.get(dc) ?? 0) < rf) || !sameStrategy;
      if (!sameStrategy) {
        consequences.push(
          `Changes the strategy from ${keyspace.replication.strategy} to ${op.replication.strategy}, which moves which nodes own which data.`,
        );
      }
      if (increased || !sameStrategy) {
        consequences.push(
          `Existing data is not copied to the new replicas by itself: run nodetool repair -full ${keyspace.name} on each node (one at a time) afterwards, or reads at higher consistency levels may miss rows.`,
        );
      }
      if (decreased) {
        consequences.push(
          `Nodes keep copies they no longer own until you run nodetool cleanup ${keyspace.name} on each of them.`,
        );
      }
    }
  }
  if (op.durableWrites !== undefined && op.durableWrites !== keyspace.durableWrites) {
    clauses.push(`durable_writes = ${op.durableWrites}`);
    consequences.push(
      op.durableWrites
        ? 'Writes go through the commit log again.'
        : 'Writes skip the commit log: anything not yet flushed to disk is lost if a node stops unexpectedly.',
    );
  }
  if (clauses.length === 0)
    throw bad(`Nothing to change: ${keyspace.name} already has these settings.`);
  return plan(op, {
    statements: [`ALTER KEYSPACE ${q(keyspace.name)}\n  WITH ${clauses.join('\n  AND ')}`],
    risk: 'caution',
    summary: op.replication
      ? `Changes the replication of ${keyspace.name} to ${describeReplication(op.replication)}.`
      : `Changes durable writes of ${keyspace.name}.`,
    consequences: [...warnings, ...consequences],
    typedConfirmation: null,
    database: keyspace.name,
    name: keyspace.name,
  });
}

function planDropKeyspace(op: Op<'dropKeyspace'>, ctx: CqlPlanContext): CqlPlan {
  if (isCassandraSystemKeyspace(op.name)) {
    throw new AppError(
      'FORBIDDEN',
      `${op.name} is one of Cassandra's own keyspaces and cannot be dropped from JARVIS.`,
    );
  }
  const keyspace = findKeyspace(ctx, op.name);
  const objects = [
    keyspace.tables && plural(keyspace.tables, 'table'),
    keyspace.views && plural(keyspace.views, 'materialized view'),
    keyspace.types && plural(keyspace.types, 'type'),
    keyspace.functions && plural(keyspace.functions, 'function'),
    keyspace.aggregates && plural(keyspace.aggregates, 'aggregate'),
  ].filter(Boolean);
  return plan(op, {
    statements: [`DROP KEYSPACE ${q(keyspace.name)}`],
    risk: 'destructive',
    summary: `Drops the keyspace ${keyspace.name} and everything in it.`,
    consequences: [
      objects.length > 0
        ? `Permanently deletes ${objects.join(', ')} and every row in those tables, on every node.`
        : 'The keyspace looks empty; anything in it is deleted too.',
      `This cannot be undone from JARVIS. ${SNAPSHOT_NOTE}`,
      'Applications using this keyspace will fail; roles keep their permissions on its name.',
    ],
    typedConfirmation: keyspace.name,
    database: keyspace.name,
    name: keyspace.name,
  });
}

function primaryKeyClause(partition: readonly string[], clustering: readonly string[]): string {
  const pk = partition.length > 1 ? `(${partition.map(q).join(', ')})` : q(partition[0]!);
  return `PRIMARY KEY (${[pk, ...clustering.map(q)].join(', ')})`;
}

function planCreateTable(op: Op<'createCqlTable'>, ctx: CqlPlanContext): CqlPlan {
  const objects = objectsOf(ctx, op.database);
  const exists =
    objects.tables.some((t) => t.name === op.name) || objects.views.some((v) => v.name === op.name);
  if (exists && !op.ifNotExists) assertTableNameFree(objects, op.name);

  assertUniqueNames(
    op.columns.map((c) => c.name),
    'column',
  );
  const byName = new Map(op.columns.map((c) => [c.name, c]));
  const clustering = op.clustering.map((c) => c.column);
  assertUniqueNames([...op.partitionKey, ...clustering], 'key column');
  for (const name of [...op.partitionKey, ...clustering]) {
    if (!byName.has(name)) throw bad(`The key column ${name} is not one of the table's columns.`);
  }
  const keys = new Set([...op.partitionKey, ...clustering]);
  const types = new Map<string, CqlType>();
  for (const column of op.columns) {
    const key = keys.has(column.name);
    types.set(
      column.name,
      resolveType(objects, column.type, key ? 'primaryKey' : 'column', column.name),
    );
    if (column.static) {
      if (key) throw bad(`${column.name} is a key column, so it cannot be static.`);
      if (clustering.length === 0)
        throw bad(`${column.name} cannot be static: static columns need clustering columns.`);
    }
  }
  const regular = op.columns.filter((c) => !keys.has(c.name));
  const counters = regular.filter((c) => {
    const t = types.get(c.name)!;
    return t.kind === 'native' && t.name === 'counter';
  });
  if (counters.length > 0 && counters.length < regular.length) {
    throw bad(
      'A table with counter columns can have only counters outside the primary key. Put the other columns in a separate table.',
    );
  }
  checkOptions(op.options, ctx, counters.length > 0);

  const lines = op.columns.map(
    (c) => `  ${q(c.name)} ${formatCqlType(types.get(c.name)!)}${c.static ? ' STATIC' : ''}`,
  );
  lines.push(`  ${primaryKeyClause(op.partitionKey, clustering)}`);
  const withClauses = [
    ...(op.clustering.length > 0
      ? [
          `CLUSTERING ORDER BY (${op.clustering.map((c) => `${q(c.column)} ${c.order}`).join(', ')})`,
        ]
      : []),
    ...optionClauses(op.options),
  ];
  const statement = `CREATE TABLE ${op.ifNotExists ? 'IF NOT EXISTS ' : ''}${qualified(objects.keyspace, op.name)} (\n${lines.join(',\n')}\n)${withClauses.length > 0 ? `\nWITH ${withClauses.join('\n  AND ')}` : ''}`;
  return plan(op, {
    statements: [statement],
    risk: 'safe',
    summary: exists
      ? `${op.name} already exists, so IF NOT EXISTS makes this do nothing.`
      : `Creates the table ${op.name} in ${objects.keyspace}, partitioned by ${list(op.partitionKey)}${clustering.length ? ` and clustered by ${list(clustering)}` : ''}.`,
    consequences: [
      'The primary key cannot be changed later. To change it, create a new table and copy the rows.',
      counters.length > 0
        ? 'This is a counter table: its counters can only be incremented and decremented, never set, and rows cannot expire.'
        : null,
      caseNote(op.name, 'table'),
    ],
    typedConfirmation: null,
    database: objects.keyspace,
    name: op.name,
  });
}

function planAddColumns(op: Op<'addCqlColumns'>, ctx: CqlPlanContext): CqlPlan {
  const objects = objectsOf(ctx, op.database);
  const table = findTable(objects, op.table);
  assertUniqueNames(
    op.columns.map((c) => c.name),
    'new column',
  );
  const counterTable = isCounterTable(table);
  const hasRegular = table.columns.some((c) => !isKey(c));
  const hasClustering = table.columns.some((c) => c.kind === 'clustering');
  const statements: string[] = [];
  for (const column of op.columns) {
    const clash = table.columns.find((c) => c.name.toLowerCase() === column.name.toLowerCase());
    if (clash) {
      throw conflict(
        clash.name === column.name
          ? `${table.name} already has a column named ${column.name}.`
          : `${table.name} already has ${clash.name}, which differs from ${column.name} only in case.`,
      );
    }
    const type = resolveType(objects, column.type, 'column', column.name);
    const counter = type.kind === 'native' && type.name === 'counter';
    if (counter && !counterTable && hasRegular) {
      throw bad(`${table.name} is not a counter table, so ${column.name} cannot be a counter.`);
    }
    if (!counter && counterTable) {
      throw bad(`${table.name} is a counter table: new columns outside the key must be counters.`);
    }
    if (column.static && !hasClustering) {
      throw bad(`${column.name} cannot be static: ${table.name} has no clustering columns.`);
    }
    statements.push(
      `ALTER TABLE ${qualified(objects.keyspace, table.name)} ADD ${q(column.name)} ${formatCqlType(type)}${column.static ? ' STATIC' : ''}`,
    );
  }
  const names = op.columns.map((c) => c.name);
  return plan(op, {
    statements,
    risk: 'safe',
    summary: `Adds ${plural(names.length, 'column')} to ${table.name}: ${list(names)}.`,
    consequences: [
      'Existing rows have no value (null) in the new columns; nothing is rewritten.',
      'Cassandra refuses a name that was dropped before unless the new type is compatible with the old one.',
      ...op.columns.map((c) => caseNote(c.name, 'column')),
    ],
    typedConfirmation: null,
    database: objects.keyspace,
    name: table.name,
  });
}

function planDropColumns(op: Op<'dropCqlColumns'>, ctx: CqlPlanContext): CqlPlan {
  const objects = objectsOf(ctx, op.database);
  const table = findTable(objects, op.table);
  assertUniqueNames(op.columns, 'column');
  for (const name of op.columns) {
    const column = table.columns.find((c) => c.name === name);
    if (!column) throw AppError.notFound(`${table.name} has no column named "${name}".`);
    if (isKey(column)) {
      throw bad(
        `${name} is part of the primary key, which Cassandra cannot change. Create a new table with the key you want and copy the rows.`,
      );
    }
    const index = objects.indexes.find((i) => i.table === table.name && i.column === name);
    if (index) throw conflict(`${name} has the index ${index.name}. Drop the index first.`);
  }
  const views = viewsOf(objects, table.name);
  if (views.length > 0) {
    throw conflict(
      `Cassandra cannot drop columns of a table with materialized views (${list(views)}). Drop the views first.`,
    );
  }
  const target = op.columns.length === 1 ? q(op.columns[0]!) : `(${op.columns.map(q).join(', ')})`;
  return plan(op, {
    statements: [`ALTER TABLE ${qualified(objects.keyspace, table.name)} DROP ${target}`],
    risk: 'destructive',
    summary: `Drops ${plural(op.columns.length, 'column')} from ${table.name}: ${list(op.columns)}.`,
    consequences: [
      `Permanently deletes the values of ${list(op.columns)} in every row. The space is freed as compaction rewrites the files.`,
      'Queries and applications that use these columns stop working.',
    ],
    typedConfirmation: null,
    database: objects.keyspace,
    name: table.name,
  });
}

function planRenameColumn(op: Op<'renameCqlColumn'>, ctx: CqlPlanContext): CqlPlan {
  const objects = objectsOf(ctx, op.database);
  const table = findTable(objects, op.table);
  const column = table.columns.find((c) => c.name === op.column);
  if (!column) throw AppError.notFound(`${table.name} has no column named "${op.column}".`);
  if (!isKey(column)) {
    throw bad(
      `Cassandra renames only primary-key columns (partition key and clustering columns). ${column.name} is a ${column.kind === 'static' ? 'static' : 'regular'} column: add a new column and copy the values instead.`,
    );
  }
  if (op.newName === column.name) throw bad('The new name is the same as the current one.');
  const clash = table.columns.find(
    (c) => c.name !== column.name && c.name.toLowerCase() === op.newName.toLowerCase(),
  );
  if (clash) throw conflict(`${table.name} already has a column named ${clash.name}.`);
  const index = objects.indexes.find((i) => i.table === table.name && i.column === column.name);
  if (index) throw conflict(`${column.name} has the index ${index.name}. Drop the index first.`);
  const views = viewsOf(objects, table.name);
  if (views.length > 0) {
    throw conflict(
      `Cassandra cannot rename columns of a table with materialized views (${list(views)}). Drop the views first.`,
    );
  }
  return plan(op, {
    statements: [
      `ALTER TABLE ${qualified(objects.keyspace, table.name)} RENAME ${q(column.name)} TO ${q(op.newName)}`,
    ],
    risk: 'caution',
    summary: `Renames ${column.name} to ${op.newName} in ${table.name}.`,
    consequences: [
      'Queries, prepared statements and applications that use the old name stop working.',
      caseNote(op.newName, 'column'),
    ],
    typedConfirmation: null,
    database: objects.keyspace,
    name: table.name,
  });
}

function planAlterOptions(op: Op<'alterCqlTableOptions'>, ctx: CqlPlanContext): CqlPlan {
  const objects = objectsOf(ctx, op.database);
  const table = findTable(objects, op.table);
  const o = op.options;
  // Only what differs from the table's current settings.
  const changed: CqlTableOptions = {};
  if (o.comment !== undefined && o.comment !== table.comment) changed.comment = o.comment;
  if (o.defaultTimeToLive !== undefined && o.defaultTimeToLive !== table.defaultTimeToLive)
    changed.defaultTimeToLive = o.defaultTimeToLive;
  if (o.gcGraceSeconds !== undefined && o.gcGraceSeconds !== table.gcGraceSeconds)
    changed.gcGraceSeconds = o.gcGraceSeconds;
  if (o.compaction !== undefined && o.compaction !== table.compaction)
    changed.compaction = o.compaction;
  if (o.compression !== undefined && o.compression !== table.compression)
    changed.compression = o.compression;
  const clauses = optionClauses(changed);
  if (clauses.length === 0)
    throw bad(`Nothing to change: ${table.name} already has these options.`);
  checkOptions(changed, ctx, isCounterTable(table));

  const consequences: string[] = [];
  let risk: ManageRisk = 'safe';
  if (changed.gcGraceSeconds !== undefined) {
    if (changed.gcGraceSeconds < table.gcGraceSeconds) {
      risk = 'caution';
      consequences.push(
        `Deleted data is purged after ${duration(changed.gcGraceSeconds)} instead of ${duration(table.gcGraceSeconds)}. A node that is down, or not repaired, for longer than that can bring deleted rows back: repair more often than this.`,
      );
    } else {
      consequences.push(
        `Tombstones are kept for ${duration(changed.gcGraceSeconds)}: deleted data uses disk for longer.`,
      );
    }
  }
  if (changed.defaultTimeToLive !== undefined) {
    consequences.push(
      changed.defaultTimeToLive === 0
        ? 'Rows written from now on do not expire by default; existing rows keep their expiry.'
        : `Rows written from now on expire after ${duration(changed.defaultTimeToLive)} unless a write sets its own TTL; existing rows keep their expiry.`,
    );
  }
  if (changed.compaction !== undefined) {
    risk = 'caution';
    consequences.push(
      `Switches compaction from ${table.compaction ?? 'the current strategy'} to ${changed.compaction}: Cassandra recompacts the table, which uses disk and I/O for a while. Other compaction settings go back to their defaults.`,
    );
  }
  if (changed.compression !== undefined) {
    consequences.push(
      `New files are written ${changed.compression ? 'compressed (LZ4)' : 'uncompressed'}; existing ones change only when rewritten (nodetool upgradesstables -a).`,
    );
  }
  return plan(op, {
    statements: [
      `ALTER TABLE ${qualified(objects.keyspace, table.name)}\n  WITH ${clauses.join('\n  AND ')}`,
    ],
    risk,
    summary: `Changes ${plural(clauses.length, 'option')} of ${table.name}.`,
    consequences,
    typedConfirmation: null,
    database: objects.keyspace,
    name: table.name,
  });
}

function planDropTable(op: Op<'dropCqlTable'>, ctx: CqlPlanContext): CqlPlan {
  const objects = objectsOf(ctx, op.database);
  const table = findTable(objects, op.table);
  const views = viewsOf(objects, table.name);
  if (views.length > 0) {
    throw conflict(
      `${table.name} has materialized views (${list(views)}); Cassandra drops a table only after its views. Drop them first.`,
    );
  }
  const indexes = objects.indexes.filter((i) => i.table === table.name).map((i) => i.name);
  return plan(op, {
    statements: [`DROP TABLE ${qualified(objects.keyspace, table.name)}`],
    risk: 'destructive',
    summary: `Drops the table ${table.name} and all its rows.`,
    consequences: [
      'Permanently deletes every row on every node.',
      indexes.length > 0 ? `Its indexes go with it: ${list(indexes)}.` : null,
      `This cannot be undone from JARVIS. ${SNAPSHOT_NOTE}`,
    ],
    typedConfirmation: table.name,
    database: objects.keyspace,
    name: table.name,
  });
}

function planTruncate(op: Op<'truncateCqlTable'>, ctx: CqlPlanContext): CqlPlan {
  const objects = objectsOf(ctx, op.database);
  const table = findTable(objects, op.table);
  const views = viewsOf(objects, table.name);
  return plan(op, {
    statements: [`TRUNCATE TABLE ${qualified(objects.keyspace, table.name)}`],
    risk: 'destructive',
    summary: `Deletes all rows from ${table.name}; the table itself stays.`,
    consequences: [
      'Permanently deletes every row on every node. Every node must be up, or Cassandra refuses.',
      views.length > 0 ? `Its materialized views are emptied too: ${list(views)}.` : null,
      SNAPSHOT_NOTE,
    ],
    typedConfirmation: table.name,
    database: objects.keyspace,
    name: table.name,
  });
}

function planCreateIndex(op: Op<'createIndex'>, ctx: CqlPlanContext): CqlPlan {
  const objects = objectsOf(ctx, op.database);
  const table = findTable(objects, op.table);
  const column = table.columns.find((c) => c.name === op.column);
  if (!column) throw AppError.notFound(`${table.name} has no column named "${op.column}".`);
  const partition = table.columns.filter((c) => c.kind === 'partition_key');
  if (column.kind === 'partition_key' && partition.length === 1) {
    throw bad(
      `${column.name} is the whole partition key: queries by it are already direct, and Cassandra does not index it.`,
    );
  }
  const type = parseCqlType(column.type);
  if (type.kind === 'native' && type.name === 'counter')
    throw bad('Counter columns cannot be indexed.');
  if (op.using === 'sai' && !ctx.cluster.saiAvailable) {
    throw bad('Storage-Attached Indexes (SAI) need Cassandra 5 or later.');
  }

  // What the index covers, from the column's type.
  let target = op.target;
  const frozenCollection =
    type.kind === 'frozen' && ['list', 'set', 'map'].includes(type.inner.kind);
  if (type.kind === 'list' || type.kind === 'set') {
    if (target === 'value') target = 'values';
    if (target !== 'values') throw bad(`${column.name} is a ${type.kind}: index its values.`);
  } else if (type.kind === 'map') {
    if (target === 'value') target = 'values';
    if (target === 'full')
      throw bad(`${column.name} is not frozen: index its keys, values or entries.`);
  } else if (frozenCollection) {
    if (target === 'value') target = 'full';
    if (target !== 'full')
      throw bad(
        `${column.name} is a frozen collection: only the whole value (full) can be indexed.`,
      );
  } else if (target !== 'value') {
    throw bad(`${column.name} is not a collection: index the column itself.`);
  }

  const name = op.name ?? `${table.name}_${column.name}_idx`;
  const exists = objects.indexes.some((i) => i.name === name);
  if (exists && !op.ifNotExists)
    throw conflict(
      `An index named "${name}" already exists in ${objects.keyspace} (index names are per keyspace).`,
    );
  const columnRef =
    target === 'value' ? q(column.name) : `${target.toUpperCase()}(${q(column.name)})`;
  const statement = `CREATE INDEX ${op.ifNotExists ? 'IF NOT EXISTS ' : ''}${op.name ? `${q(op.name)} ` : ''}ON ${qualified(objects.keyspace, table.name)} (${columnRef})${op.using === 'sai' ? " USING 'sai'" : ''}`;
  return plan(op, {
    statements: [statement],
    risk: 'safe',
    summary: exists
      ? `${name} already exists, so IF NOT EXISTS makes this do nothing.`
      : `Creates the ${op.using === 'sai' ? 'SAI' : 'secondary'} index ${name} on ${table.name} (${target === 'value' ? column.name : `${target} of ${column.name}`}).`,
    consequences: [
      'Cassandra builds the index from existing rows in the background; queries may miss rows until it finishes.',
      op.using === 'sai'
        ? 'SAI indexes live beside each SSTable and support equality and range filters, combined across indexed columns.'
        : 'Each node indexes only its own data, so a query by this column alone asks every node. It suits columns of low to medium cardinality, best queried together with the partition key.',
      'Every write to the column also updates the index.',
    ],
    typedConfirmation: null,
    database: objects.keyspace,
    name,
  });
}

function planDropIndex(op: Op<'dropIndex'>, ctx: CqlPlanContext): CqlPlan {
  const objects = objectsOf(ctx, op.database);
  const index = objects.indexes.find((i) => i.name === op.name);
  if (!index) throw AppError.notFound(`No index named "${op.name}" in ${objects.keyspace}.`);
  return plan(op, {
    statements: [`DROP INDEX ${qualified(objects.keyspace, index.name)}`],
    risk: 'caution',
    summary: `Drops the index ${index.name} on ${index.table} (${index.column}).`,
    consequences: [
      `Queries that filter on ${index.column} without the partition key now fail, or need ALLOW FILTERING. Table data is not changed.`,
    ],
    typedConfirmation: null,
    database: objects.keyspace,
    name: index.name,
  });
}

function planCreateView(op: Op<'createMaterializedView'>, ctx: CqlPlanContext): CqlPlan {
  const objects = objectsOf(ctx, op.database);
  const base = findTable(objects, op.baseTable);
  const exists =
    objects.tables.some((t) => t.name === op.name) || objects.views.some((v) => v.name === op.name);
  if (exists && !op.ifNotExists) assertTableNameFree(objects, op.name);
  if (isCounterTable(base)) throw bad('Materialized views cannot be built on counter tables.');

  const byName = new Map(base.columns.map((c) => [c.name, c]));
  const clustering = op.clustering.map((c) => c.column);
  const viewKey = [...op.partitionKey, ...clustering];
  assertUniqueNames(viewKey, 'key column');
  for (const name of viewKey) {
    if (!byName.has(name)) throw bad(`${base.name} has no column named ${name}.`);
  }
  const baseKey = keyColumns(base).map((c) => c.name);
  const missing = baseKey.filter((name) => !viewKey.includes(name));
  if (missing.length > 0) {
    throw bad(
      `The view's primary key must include every primary-key column of ${base.name}; add ${list(missing)}.`,
    );
  }
  const extra = viewKey.filter((name) => !baseKey.includes(name));
  if (extra.length > 1) {
    throw bad(
      `A view's primary key can add at most one column that is not in the base table's key; here it adds ${list(extra)}.`,
    );
  }
  for (const name of viewKey) {
    const column = byName.get(name)!;
    if (column.kind === 'static') throw bad(`${name} is static; views cannot use static columns.`);
    const checked = checkCqlType(column.type, 'primaryKey');
    if (!checked.ok) throw bad(`${name} cannot be in the view's key: ${checked.message}`);
  }
  const statics = base.columns.filter((c) => c.kind === 'static').map((c) => c.name);
  let select: string;
  if (op.includeAllColumns) {
    if (statics.length > 0) {
      throw bad(
        `${base.name} has static columns (${list(statics)}), which views cannot include. Choose the columns instead of all of them.`,
      );
    }
    select = '*';
  } else {
    for (const name of op.columns) {
      const column = byName.get(name);
      if (!column) throw bad(`${base.name} has no column named ${name}.`);
      if (column.kind === 'static')
        throw bad(`${name} is static; views cannot include static columns.`);
    }
    const wanted = new Set([...viewKey, ...op.columns]);
    select = base.columns
      .filter((c) => wanted.has(c.name))
      .map((c) => q(c.name))
      .join(', ');
  }

  const withClauses = [
    ...(op.clustering.length > 0
      ? [
          `CLUSTERING ORDER BY (${op.clustering.map((c) => `${q(c.column)} ${c.order}`).join(', ')})`,
        ]
      : []),
    ...(op.comment ? [`comment = ${cqlLiteral(op.comment)}`] : []),
  ];
  const statement = [
    `CREATE MATERIALIZED VIEW ${op.ifNotExists ? 'IF NOT EXISTS ' : ''}${qualified(objects.keyspace, op.name)} AS`,
    `  SELECT ${select} FROM ${qualified(objects.keyspace, base.name)}`,
    `  WHERE ${viewKey.map((name) => `${q(name)} IS NOT NULL`).join(' AND ')}`,
    `  ${primaryKeyClause(op.partitionKey, clustering)}`,
    ...(withClauses.length > 0 ? [`  WITH ${withClauses.join('\n  AND ')}`] : []),
  ].join('\n');
  return plan(op, {
    statements: [statement],
    risk: 'caution',
    summary: exists
      ? `${op.name} already exists, so IF NOT EXISTS makes this do nothing.`
      : `Creates the materialized view ${op.name} of ${base.name}, partitioned by ${list(op.partitionKey)}.`,
    consequences: [
      ctx.cluster.materializedViewsEnabled === false
        ? 'Materialized views are disabled on this server (materialized_views_enabled: false in cassandra.yaml), so Cassandra will refuse this. An administrator can enable them.'
        : null,
      'Cassandra marks materialized views experimental: a view can drift out of sync with its table, and nothing reports it.',
      `Every write to ${base.name} also reads and writes the view, which slows writes down.`,
      'The view is filled from existing rows in the background.',
      caseNote(op.name, 'view'),
    ],
    typedConfirmation: null,
    database: objects.keyspace,
    name: op.name,
  });
}

function planDropView(op: Op<'dropMaterializedView'>, ctx: CqlPlanContext): CqlPlan {
  const objects = objectsOf(ctx, op.database);
  const view = objects.views.find((v) => v.name === op.name);
  if (!view)
    throw AppError.notFound(`No materialized view named "${op.name}" in ${objects.keyspace}.`);
  return plan(op, {
    statements: [`DROP MATERIALIZED VIEW ${qualified(objects.keyspace, view.name)}`],
    risk: 'destructive',
    summary: `Drops the materialized view ${view.name} of ${view.baseTable}.`,
    consequences: [
      `Deletes the view's copy of the data; ${view.baseTable} is not changed.`,
      'Queries that read the view stop working.',
    ],
    typedConfirmation: null,
    database: objects.keyspace,
    name: view.name,
  });
}

function planCreateType(op: Op<'createType'>, ctx: CqlPlanContext): CqlPlan {
  const objects = objectsOf(ctx, op.database);
  const exists = objects.types.some((t) => t.name === op.name);
  if (exists && !op.ifNotExists)
    throw conflict(`A type named "${op.name}" already exists in ${objects.keyspace}.`);
  assertUniqueNames(
    op.fields.map((f) => f.name),
    'field',
  );
  const fields = op.fields.map(
    (f) =>
      `  ${q(f.name)} ${formatCqlType(resolveType(objects, f.type, 'field', f.name, op.name))}`,
  );
  return plan(op, {
    statements: [
      `CREATE TYPE ${op.ifNotExists ? 'IF NOT EXISTS ' : ''}${qualified(objects.keyspace, op.name)} (\n${fields.join(',\n')}\n)`,
    ],
    risk: 'safe',
    summary: exists
      ? `${op.name} already exists, so IF NOT EXISTS makes this do nothing.`
      : `Creates the type ${op.name} with ${plural(op.fields.length, 'field')}.`,
    consequences: [
      `Use it as frozen<${op.name}> inside collections, tuples and primary keys.`,
      caseNote(op.name, 'type'),
    ],
    typedConfirmation: null,
    database: objects.keyspace,
    name: op.name,
  });
}

function planAlterType(op: Op<'alterType'>, ctx: CqlPlanContext): CqlPlan {
  const objects = objectsOf(ctx, op.database);
  const udt = objects.types.find((t) => t.name === op.name);
  if (!udt) throw AppError.notFound(`No type named "${op.name}" in ${objects.keyspace}.`);
  const target = qualified(objects.keyspace, udt.name);
  const clash = (name: string, except?: string) =>
    udt.fields.find((f) => f.name !== except && f.name.toLowerCase() === name.toLowerCase());
  if (op.change.kind === 'addField') {
    const field = op.change.field;
    const existing = clash(field.name);
    if (existing) throw conflict(`${udt.name} already has a field named ${existing.name}.`);
    const type = resolveType(objects, field.type, 'field', field.name, udt.name);
    return plan(op, {
      statements: [`ALTER TYPE ${target} ADD ${q(field.name)} ${formatCqlType(type)}`],
      risk: 'safe',
      summary: `Adds the field ${field.name} to ${udt.name}.`,
      consequences: ['Existing values have no value (null) in the new field.'],
      typedConfirmation: null,
      database: objects.keyspace,
      name: udt.name,
    });
  }
  const { field, newName } = op.change;
  if (!udt.fields.some((f) => f.name === field))
    throw AppError.notFound(`${udt.name} has no field named "${field}".`);
  if (field === newName) throw bad('The new name is the same as the current one.');
  const existing = clash(newName, field);
  if (existing) throw conflict(`${udt.name} already has a field named ${existing.name}.`);
  return plan(op, {
    statements: [`ALTER TYPE ${target} RENAME ${q(field)} TO ${q(newName)}`],
    risk: 'caution',
    summary: `Renames the field ${field} of ${udt.name} to ${newName}.`,
    consequences: ['Applications that read or write the field by its old name stop working.'],
    typedConfirmation: null,
    database: objects.keyspace,
    name: udt.name,
  });
}

/** Whether type text refers to the UDT `name` (parsed; a word match when unparsable). */
function refersTo(typeText: string, name: string): boolean {
  try {
    return cqlTypeUdts(parseCqlType(typeText)).includes(name);
  } catch {
    return new RegExp(`(^|[^A-Za-z0-9_"])"?${name}"?([^A-Za-z0-9_"]|$)`).test(typeText);
  }
}

function planDropType(op: Op<'dropType'>, ctx: CqlPlanContext): CqlPlan {
  const objects = objectsOf(ctx, op.database);
  const udt = objects.types.find((t) => t.name === op.name);
  if (!udt) throw AppError.notFound(`No type named "${op.name}" in ${objects.keyspace}.`);
  const users = [
    ...[...objects.tables, ...objects.views].flatMap((t) =>
      t.columns.filter((c) => refersTo(c.type, udt.name)).map((c) => `${t.name}.${c.name}`),
    ),
    ...objects.types
      .filter((t) => t.name !== udt.name && t.fields.some((f) => refersTo(f.type, udt.name)))
      .map((t) => `type ${t.name}`),
    ...[...objects.functions, ...objects.aggregates]
      .filter((f) => [...f.argumentTypes, f.returnType].some((t) => refersTo(t, udt.name)))
      .map((f) => `function ${f.name}`),
  ];
  if (users.length > 0) {
    throw conflict(
      `${udt.name} is in use by ${list([...new Set(users)])}; Cassandra drops a type only when nothing uses it. Drop or change those first.`,
    );
  }
  return plan(op, {
    statements: [`DROP TYPE ${qualified(objects.keyspace, udt.name)}`],
    risk: 'caution',
    summary: `Drops the type ${udt.name}.`,
    consequences: ['Nothing uses it, so no data is lost; only its definition goes.'],
    typedConfirmation: null,
    database: objects.keyspace,
    name: udt.name,
  });
}

const normalizeType = (t: string) => {
  try {
    return formatCqlType(parseCqlType(t));
  } catch {
    return t.trim().toLowerCase();
  }
};

function planDropFunction(
  op: Op<'dropFunction'> | Op<'dropAggregate'>,
  ctx: CqlPlanContext,
): CqlPlan {
  const objects = objectsOf(ctx, op.database);
  const aggregate = op.action === 'dropAggregate';
  const what = aggregate ? 'aggregate' : 'function';
  const pool = aggregate ? objects.aggregates : objects.functions;
  const overloads = pool.filter((f) => f.name === op.name);
  if (overloads.length === 0)
    throw AppError.notFound(`No ${what} named "${op.name}" in ${objects.keyspace}.`);
  const signature = (types: readonly string[]) => types.map(normalizeType).join(', ');
  let chosen = overloads[0]!;
  if (op.argumentTypes) {
    const wanted = signature(op.argumentTypes);
    const match = overloads.find((f) => signature(f.argumentTypes) === wanted);
    if (!match) throw AppError.notFound(`${op.name} has no overload (${wanted}).`);
    chosen = match;
  } else if (overloads.length > 1) {
    throw bad(
      `${op.name} has ${overloads.length} overloads: ${overloads.map((f) => `(${signature(f.argumentTypes)})`).join(', ')}. Choose one by its argument types.`,
    );
  }
  const args = signature(chosen.argumentTypes);
  return plan(op, {
    statements: [
      `DROP ${aggregate ? 'AGGREGATE' : 'FUNCTION'} ${qualified(objects.keyspace, chosen.name)}(${args})`,
    ],
    risk: 'destructive',
    summary: `Drops the ${what} ${chosen.name}(${args}).`,
    consequences: [
      'Queries that call it fail. Its definition is lost; table data is not changed.',
      aggregate
        ? null
        : 'Cassandra refuses while an aggregate uses it as its state or final function.',
    ],
    typedConfirmation: null,
    database: objects.keyspace,
    name: chosen.name,
  });
}
