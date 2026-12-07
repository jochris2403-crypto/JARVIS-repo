import { z } from 'zod';

// ---------------------------------------------------------------------------
// Cassandra keyspace and object management: structured CQL DDL requests. As for
// MySQL, the client describes the change as data and the server writes every
// statement; types are sent as text but parsed here and re-emitted from the
// parse, so nothing the user typed reaches CQL unchecked.
// ---------------------------------------------------------------------------

/** Keyspace, table, column, type, index and view names: what CQL accepts unquoted, up to 48. */
export const CQL_NAME_PATTERN = /^[A-Za-z0-9_]{1,48}$/;

export const cqlNameSchema = z
  .string()
  .min(1, 'Enter a name')
  .max(48, 'Cassandra names are at most 48 characters')
  .regex(CQL_NAME_PATTERN, 'Use letters, digits and underscores only');

/** A name of an existing object; resolved exactly (CQL names are case-sensitive) by the server. */
const existingCqlName = z.string().min(1).max(256);

/** Keyspaces Cassandra (and DSE) keep for themselves. */
export const CASSANDRA_SYSTEM_KEYSPACE_PATTERN =
  /^(system|system_schema|system_auth|system_distributed|system_traces|system_views|system_virtual_schema|dse_.*|solr_admin)$/;

export function isCassandraSystemKeyspace(name: string): boolean {
  return CASSANDRA_SYSTEM_KEYSPACE_PATTERN.test(name);
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export const CQL_NATIVE_TYPES = [
  'ascii',
  'bigint',
  'blob',
  'boolean',
  'counter',
  'date',
  'decimal',
  'double',
  'duration',
  'float',
  'inet',
  'int',
  'smallint',
  'text',
  'time',
  'timestamp',
  'timeuuid',
  'tinyint',
  'uuid',
  'varchar',
  'varint',
] as const;
export type CqlNativeType = (typeof CQL_NATIVE_TYPES)[number];

export type CqlType =
  | { kind: 'native'; name: CqlNativeType }
  | { kind: 'list' | 'set'; element: CqlType }
  | { kind: 'map'; key: CqlType; value: CqlType }
  | { kind: 'frozen'; inner: CqlType }
  | { kind: 'tuple'; elements: CqlType[] }
  | { kind: 'vector'; element: CqlType; dimension: number }
  /** A user-defined type of the same keyspace. */
  | { kind: 'udt'; name: string };

export const CQL_TYPE_MAX_LENGTH = 512;
const MAX_TYPE_DEPTH = 8;
export const CQL_VECTOR_MAX_DIMENSION = 8192;

export class CqlTypeError extends Error {}

type Token = { t: 'word'; v: string; quoted: boolean } | { t: 'num'; v: number } | { t: string };

function tokenize(text: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < text.length) {
    const c = text[i]!;
    if (/\s/.test(c)) {
      i++;
    } else if ('<>,'.includes(c)) {
      tokens.push({ t: c });
      i++;
    } else if (/[0-9]/.test(c)) {
      const m = /^[0-9]+/.exec(text.slice(i))![0];
      tokens.push({ t: 'num', v: Number(m) });
      i += m.length;
    } else if (/[A-Za-z_]/.test(c)) {
      const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(text.slice(i))![0];
      tokens.push({ t: 'word', v: m, quoted: false });
      i += m.length;
    } else if (c === '"') {
      let j = i + 1;
      let name = '';
      for (;;) {
        if (j >= text.length) throw new CqlTypeError('A quoted type name is not closed.');
        if (text[j] === '"') {
          if (text[j + 1] === '"') {
            name += '"';
            j += 2;
            continue;
          }
          break;
        }
        name += text[j];
        j++;
      }
      tokens.push({ t: 'word', v: name, quoted: true });
      i = j + 1;
    } else {
      throw new CqlTypeError(`Unexpected "${c}" in the type.`);
    }
  }
  return tokens;
}

/**
 * Parses a CQL type such as `map<text, frozen<list<int>>>`. Keywords are
 * case-insensitive; an unquoted UDT name is folded to lower case as CQL does.
 */
export function parseCqlType(text: string): CqlType {
  if (text.length > CQL_TYPE_MAX_LENGTH) throw new CqlTypeError('The type is too long.');
  const tokens = tokenize(text);
  let pos = 0;
  const peek = () => tokens[pos];
  const expect = (t: string) => {
    const token = tokens[pos];
    if (!token || token.t !== t) {
      throw new CqlTypeError(`Expected "${t}" in the type.`);
    }
    pos++;
  };
  const parse = (depth: number): CqlType => {
    if (depth > MAX_TYPE_DEPTH) throw new CqlTypeError('The type is nested too deeply.');
    const token = tokens[pos++];
    if (!token || token.t !== 'word') throw new CqlTypeError('Expected a type name.');
    const word = token as { v: string; quoted: boolean };
    if (word.quoted) return { kind: 'udt', name: word.v };
    const lower = word.v.toLowerCase();
    const generic = () => {
      expect('<');
      const inner = parse(depth + 1);
      return inner;
    };
    switch (lower) {
      case 'list':
      case 'set': {
        const element = generic();
        expect('>');
        return { kind: lower, element };
      }
      case 'frozen': {
        const inner = generic();
        expect('>');
        return { kind: 'frozen', inner };
      }
      case 'map': {
        const key = generic();
        expect(',');
        const value = parse(depth + 1);
        expect('>');
        return { kind: 'map', key, value };
      }
      case 'tuple': {
        const elements = [generic()];
        while (peek()?.t === ',') {
          pos++;
          elements.push(parse(depth + 1));
        }
        expect('>');
        return { kind: 'tuple', elements };
      }
      case 'vector': {
        const element = generic();
        expect(',');
        const n = tokens[pos++];
        if (!n || n.t !== 'num')
          throw new CqlTypeError('A vector needs a dimension: vector<float, 3>.');
        expect('>');
        return { kind: 'vector', element, dimension: (n as { v: number }).v };
      }
      default:
        if ((CQL_NATIVE_TYPES as readonly string[]).includes(lower)) {
          return { kind: 'native', name: lower as CqlNativeType };
        }
        return { kind: 'udt', name: lower };
    }
  };
  if (tokens.length === 0) throw new CqlTypeError('Enter a type.');
  const type = parse(0);
  if (pos !== tokens.length) throw new CqlTypeError('Unexpected text after the type.');
  return type;
}

/** `"name"`: CQL's identifier quoting. */
export function quoteCql(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

/** The canonical CQL text of a type; UDT names are always quoted. */
export function formatCqlType(type: CqlType): string {
  switch (type.kind) {
    case 'native':
      return type.name;
    case 'list':
    case 'set':
      return `${type.kind}<${formatCqlType(type.element)}>`;
    case 'map':
      return `map<${formatCqlType(type.key)}, ${formatCqlType(type.value)}>`;
    case 'frozen':
      return `frozen<${formatCqlType(type.inner)}>`;
    case 'tuple':
      return `tuple<${type.elements.map(formatCqlType).join(', ')}>`;
    case 'vector':
      return `vector<${formatCqlType(type.element)}, ${type.dimension}>`;
    case 'udt':
      return quoteCql(type.name);
  }
}

/** The UDT names a type refers to. */
export function cqlTypeUdts(type: CqlType): string[] {
  switch (type.kind) {
    case 'native':
      return [];
    case 'list':
    case 'set':
    case 'vector':
      return cqlTypeUdts(type.element);
    case 'map':
      return [...cqlTypeUdts(type.key), ...cqlTypeUdts(type.value)];
    case 'frozen':
      return cqlTypeUdts(type.inner);
    case 'tuple':
      return type.elements.flatMap(cqlTypeUdts);
    case 'udt':
      return [type.name];
  }
}

const isCollection = (t: CqlType) => t.kind === 'list' || t.kind === 'set' || t.kind === 'map';
const contains = (type: CqlType, test: (t: CqlType) => boolean): boolean => {
  if (test(type)) return true;
  switch (type.kind) {
    case 'list':
    case 'set':
    case 'vector':
      return contains(type.element, test);
    case 'map':
      return contains(type.key, test) || contains(type.value, test);
    case 'frozen':
      return contains(type.inner, test);
    case 'tuple':
      return type.elements.some((e) => contains(e, test));
    default:
      return false;
  }
};

/** Where a type is used: a regular column, a primary-key column or a UDT field. */
export type CqlTypeRole = 'column' | 'primaryKey' | 'field';

/**
 * The first rule of Cassandra's a type breaks in this role, or null. Mirrors what
 * Cassandra itself refuses, so the form can say why before the server does.
 */
export function cqlTypeIssue(type: CqlType, role: CqlTypeRole): string | null {
  const walk = (t: CqlType, nested: boolean, frozen: boolean): string | null => {
    switch (t.kind) {
      case 'native':
        if (t.name === 'counter' && (nested || role !== 'column')) {
          return role === 'primaryKey'
            ? 'Counter columns cannot be part of the primary key.'
            : 'counter can only be the type of a whole column, not inside a collection, tuple or type.';
        }
        return null;
      case 'udt':
        if (nested && !frozen)
          return `Inside a collection or tuple, ${t.name} must be frozen<${t.name}>.`;
        return null;
      case 'frozen':
        if (t.inner.kind === 'native' || t.inner.kind === 'vector')
          return 'frozen<> is only for collections, tuples and user-defined types.';
        if (t.inner.kind === 'frozen') return 'frozen<frozen<…>> is redundant; freeze once.';
        return walk(t.inner, nested, true);
      case 'list':
      case 'set':
      case 'map': {
        if (nested && !frozen)
          return `A collection inside another collection, tuple or type must be frozen: frozen<${formatCqlType(t)}>.`;
        if (
          t.kind === 'set' &&
          contains(t.element, (x) => x.kind === 'native' && x.name === 'duration')
        )
          return 'duration values cannot be set elements.';
        if (
          t.kind === 'map' &&
          contains(t.key, (x) => x.kind === 'native' && x.name === 'duration')
        )
          return 'duration values cannot be map keys.';
        const inner = t.kind === 'map' ? [t.key, t.value] : [t.element];
        for (const part of inner) {
          const issue = walk(part, true, frozen);
          if (issue) return issue;
        }
        return null;
      }
      case 'tuple':
        for (const part of t.elements) {
          const issue = walk(part, true, frozen);
          if (issue) return issue;
        }
        return null;
      case 'vector':
        if (t.dimension < 1 || t.dimension > CQL_VECTOR_MAX_DIMENSION)
          return `A vector has 1 to ${CQL_VECTOR_MAX_DIMENSION} dimensions.`;
        if (isCollection(t.element) || t.element.kind === 'vector')
          return 'Use a simple type for vector elements, such as float.';
        return walk(t.element, true, true);
    }
  };
  const issue = walk(type, false, false);
  if (issue) return issue;
  if (role === 'primaryKey') {
    if (isCollection(type))
      return `A primary-key column cannot be a non-frozen collection; use frozen<${formatCqlType(type)}>.`;
    if (type.kind === 'udt')
      return `A primary-key column cannot be a non-frozen type; use frozen<${quoteCql(type.name)}>.`;
    if (contains(type, (x) => x.kind === 'native' && x.name === 'duration'))
      return 'duration columns cannot be part of the primary key.';
  }
  if (role === 'field' && type.kind === 'udt')
    return `A field of another type must be frozen: frozen<${quoteCql(type.name)}>.`;
  return null;
}

/** Validates type text for a role; returns the parse or the reason it is refused. */
export function checkCqlType(
  text: string,
  role: CqlTypeRole,
): { ok: true; type: CqlType } | { ok: false; message: string } {
  let type: CqlType;
  try {
    type = parseCqlType(text);
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
  const issue = cqlTypeIssue(type, role);
  return issue ? { ok: false, message: issue } : { ok: true, type };
}

/** Whether values of this type are a collection Cassandra stores cell by cell (not frozen). */
export function isMultiCellCollection(type: CqlType): boolean {
  return isCollection(type);
}

const cqlTypeTextSchema = z
  .string()
  .trim()
  .min(1, 'Enter a type')
  .max(CQL_TYPE_MAX_LENGTH)
  .superRefine((text, ctx) => {
    try {
      parseCqlType(text);
    } catch (error) {
      ctx.addIssue({
        code: 'custom',
        message: error instanceof Error ? error.message : 'Not a CQL type',
      });
    }
  });

// ---------------------------------------------------------------------------
// Operations
// ---------------------------------------------------------------------------

/** A replication factor per data centre; 0 removes the keyspace's replicas there. */
const replicationFactor = z.number().int().min(0).max(100);
/** Data-centre names appear as string literals; they must be one the cluster reports. */
const dataCenterName = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9_.:\- ]+$/, 'Choose a data centre from the list');

export const CQL_REPLICATION_STRATEGIES = ['SimpleStrategy', 'NetworkTopologyStrategy'] as const;

export const cqlReplicationSchema = z.discriminatedUnion('strategy', [
  z.object({
    strategy: z.literal('SimpleStrategy'),
    replicationFactor: replicationFactor.min(1, 'A replication factor is at least 1'),
  }),
  z.object({
    strategy: z.literal('NetworkTopologyStrategy'),
    dataCenters: z
      .record(dataCenterName, replicationFactor)
      .refine((m) => Object.keys(m).length > 0, 'Choose at least one data centre')
      .refine(
        (m) => Object.values(m).some((n) => n > 0),
        'At least one data centre needs replicas',
      ),
  }),
]);
export type CqlReplication = z.infer<typeof cqlReplicationSchema>;

export const CQL_COMPACTION_STRATEGIES = [
  'SizeTieredCompactionStrategy',
  'LeveledCompactionStrategy',
  'TimeWindowCompactionStrategy',
  /** Cassandra 5 and later. */
  'UnifiedCompactionStrategy',
] as const;
export type CqlCompactionStrategy = (typeof CQL_COMPACTION_STRATEGIES)[number];

/** Table options JARVIS can set. Absent fields keep the server's default (or the current value). */
export const cqlTableOptionsSchema = z.object({
  comment: z.string().max(1024).optional(),
  /** Seconds; 0 means rows do not expire. At most 20 years, Cassandra's limit. */
  defaultTimeToLive: z.number().int().min(0).max(630_720_000).optional(),
  gcGraceSeconds: z.number().int().min(0).max(2_147_483_647).optional(),
  compaction: z.enum(CQL_COMPACTION_STRATEGIES).optional(),
  /** On: LZ4 (Cassandra's default). Off: stored uncompressed. */
  compression: z.boolean().optional(),
});
export type CqlTableOptions = z.infer<typeof cqlTableOptionsSchema>;

export const cqlColumnInputSchema = z.object({
  name: cqlNameSchema,
  type: cqlTypeTextSchema,
  /** Shared by every row of a partition. Needs clustering columns; not for key columns. */
  static: z.boolean().default(false),
});
export type CqlColumnInput = z.input<typeof cqlColumnInputSchema>;

export const CQL_CLUSTERING_ORDERS = ['ASC', 'DESC'] as const;
const clusteringSchema = z.object({
  column: existingCqlName,
  order: z.enum(CQL_CLUSTERING_ORDERS).default('ASC'),
});

/**
 * What a secondary index covers. `value`: a plain column. For collections that are
 * not frozen, `values` (lists, sets, maps), `keys` and `entries` (maps); `full`
 * indexes a frozen collection as a whole.
 */
export const CQL_INDEX_TARGETS = ['value', 'values', 'keys', 'entries', 'full'] as const;
export type CqlIndexTarget = (typeof CQL_INDEX_TARGETS)[number];
/** `legacy`: Cassandra's built-in secondary index. `sai`: Storage-Attached Index (Cassandra 5). */
export const CQL_INDEX_KINDS = ['legacy', 'sai'] as const;

const keyspace = existingCqlName;

export const cqlManageOperationSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('createKeyspace'),
    name: cqlNameSchema,
    replication: cqlReplicationSchema,
    durableWrites: z.boolean().default(true),
    ifNotExists: z.boolean().default(false),
  }),
  z.object({
    action: z.literal('alterKeyspace'),
    name: existingCqlName,
    /** Replaces the whole replication map. Absent: unchanged. */
    replication: cqlReplicationSchema.optional(),
    durableWrites: z.boolean().optional(),
  }),
  z.object({ action: z.literal('dropKeyspace'), name: existingCqlName }),

  z.object({
    action: z.literal('createCqlTable'),
    database: keyspace,
    name: cqlNameSchema,
    columns: z.array(cqlColumnInputSchema).min(1, 'Add at least one column').max(500),
    /** Column names, in order. */
    partitionKey: z
      .array(existingCqlName)
      .min(1, 'Choose at least one partition key column')
      .max(32),
    clustering: z.array(clusteringSchema).max(32).default([]),
    options: cqlTableOptionsSchema.default({}),
    ifNotExists: z.boolean().default(false),
  }),
  z.object({
    action: z.literal('addCqlColumns'),
    database: keyspace,
    table: existingCqlName,
    columns: z.array(cqlColumnInputSchema).min(1).max(100),
  }),
  z.object({
    action: z.literal('dropCqlColumns'),
    database: keyspace,
    table: existingCqlName,
    columns: z.array(existingCqlName).min(1).max(100),
  }),
  /** Cassandra renames primary-key columns only. */
  z.object({
    action: z.literal('renameCqlColumn'),
    database: keyspace,
    table: existingCqlName,
    column: existingCqlName,
    newName: cqlNameSchema,
  }),
  z.object({
    action: z.literal('alterCqlTableOptions'),
    database: keyspace,
    table: existingCqlName,
    options: cqlTableOptionsSchema,
  }),
  z.object({ action: z.literal('dropCqlTable'), database: keyspace, table: existingCqlName }),
  z.object({ action: z.literal('truncateCqlTable'), database: keyspace, table: existingCqlName }),

  z.object({
    action: z.literal('createIndex'),
    database: keyspace,
    table: existingCqlName,
    column: existingCqlName,
    /** Null lets Cassandra name it `<table>_<column>_idx`. */
    name: cqlNameSchema.nullable().default(null),
    target: z.enum(CQL_INDEX_TARGETS).default('value'),
    using: z.enum(CQL_INDEX_KINDS).default('legacy'),
    ifNotExists: z.boolean().default(false),
  }),
  z.object({ action: z.literal('dropIndex'), database: keyspace, name: existingCqlName }),

  z.object({
    action: z.literal('createMaterializedView'),
    database: keyspace,
    name: cqlNameSchema,
    baseTable: existingCqlName,
    /** Non-key base columns to include; key columns are always included. Ignored with includeAllColumns. */
    columns: z.array(existingCqlName).max(500).default([]),
    includeAllColumns: z.boolean().default(false),
    partitionKey: z.array(existingCqlName).min(1).max(32),
    clustering: z.array(clusteringSchema).max(32).default([]),
    comment: z.string().max(1024).default(''),
    ifNotExists: z.boolean().default(false),
  }),
  z.object({
    action: z.literal('dropMaterializedView'),
    database: keyspace,
    name: existingCqlName,
  }),

  z.object({
    action: z.literal('createType'),
    database: keyspace,
    name: cqlNameSchema,
    fields: z
      .array(z.object({ name: cqlNameSchema, type: cqlTypeTextSchema }))
      .min(1, 'Add at least one field')
      .max(200),
    ifNotExists: z.boolean().default(false),
  }),
  z.object({
    action: z.literal('alterType'),
    database: keyspace,
    name: existingCqlName,
    change: z.discriminatedUnion('kind', [
      z.object({
        kind: z.literal('addField'),
        field: z.object({ name: cqlNameSchema, type: cqlTypeTextSchema }),
      }),
      z.object({ kind: z.literal('renameField'), field: existingCqlName, newName: cqlNameSchema }),
    ]),
  }),
  z.object({ action: z.literal('dropType'), database: keyspace, name: existingCqlName }),

  /** `argumentTypes` picks one overload; required when the name has several. */
  z.object({
    action: z.literal('dropFunction'),
    database: keyspace,
    name: existingCqlName,
    argumentTypes: z.array(z.string().max(CQL_TYPE_MAX_LENGTH)).max(64).optional(),
  }),
  z.object({
    action: z.literal('dropAggregate'),
    database: keyspace,
    name: existingCqlName,
    argumentTypes: z.array(z.string().max(CQL_TYPE_MAX_LENGTH)).max(64).optional(),
  }),
]);
export type CqlManageOperation = z.input<typeof cqlManageOperationSchema>;
export type ParsedCqlManageOperation = z.output<typeof cqlManageOperationSchema>;
export type CqlManageAction = CqlManageOperation['action'];

export const CQL_MANAGE_ACTIONS: readonly CqlManageAction[] = cqlManageOperationSchema.options.map(
  (o) => o.shape.action.value,
);

export function isCqlManageOperation<T extends { action: string }>(
  op: T,
): op is Extract<T, { action: CqlManageAction }> {
  return (CQL_MANAGE_ACTIONS as readonly string[]).includes(op.action);
}

// ---------------------------------------------------------------------------
// What the server reports
// ---------------------------------------------------------------------------

export const cassandraReplicationInfoSchema = z.object({
  /** Short class name: SimpleStrategy, NetworkTopologyStrategy, LocalStrategy, EverywhereStrategy… */
  strategy: z.string(),
  /** SimpleStrategy's factor; null otherwise. */
  replicationFactor: z.number().nullable(),
  /** NetworkTopologyStrategy's factor per data centre. */
  dataCenters: z.record(z.string(), z.number()),
});
export type CassandraReplicationInfo = z.infer<typeof cassandraReplicationInfoSchema>;

export const managedKeyspaceSchema = z.object({
  name: z.string(),
  replication: cassandraReplicationInfoSchema,
  durableWrites: z.boolean(),
  system: z.boolean(),
  tables: z.number(),
  views: z.number(),
  types: z.number(),
  functions: z.number(),
  aggregates: z.number(),
});
export type ManagedKeyspace = z.infer<typeof managedKeyspaceSchema>;

export const cassandraClusterInfoSchema = z.object({
  releaseVersion: z.string().nullable(),
  /** Data centres the nodes report, with how many nodes each has. */
  dataCenters: z.array(z.object({ name: z.string(), nodes: z.number() })),
  /** From system_views.settings; null when the server does not say (before Cassandra 4). */
  materializedViewsEnabled: z.boolean().nullable(),
  userDefinedFunctionsEnabled: z.boolean().nullable(),
  /** Storage-Attached Indexes (Cassandra 5 and later). */
  saiAvailable: z.boolean(),
});
export type CassandraClusterInfo = z.infer<typeof cassandraClusterInfoSchema>;

export const managedKeyspaceListSchema = z.object({
  keyspaces: z.array(managedKeyspaceSchema),
  cluster: cassandraClusterInfoSchema,
});
export type ManagedKeyspaceList = z.infer<typeof managedKeyspaceListSchema>;

export const CQL_COLUMN_KINDS = ['partition_key', 'clustering', 'static', 'regular'] as const;
export type CqlColumnKind = (typeof CQL_COLUMN_KINDS)[number];

export const cqlColumnInfoSchema = z.object({
  name: z.string(),
  type: z.string(),
  kind: z.enum(CQL_COLUMN_KINDS),
  /** Position within the partition key or clustering columns; -1 otherwise. */
  position: z.number(),
  /** Clustering order; null for other columns. */
  order: z.enum(CQL_CLUSTERING_ORDERS).nullable(),
});
export type CqlColumnInfo = z.infer<typeof cqlColumnInfoSchema>;

export const cqlTableInfoSchema = z.object({
  name: z.string(),
  comment: z.string(),
  /** Key columns first (partition, clustering), then static and regular columns by name. */
  columns: z.array(cqlColumnInfoSchema),
  defaultTimeToLive: z.number(),
  gcGraceSeconds: z.number(),
  /** Short class name of the compaction strategy. */
  compaction: z.string().nullable(),
  compression: z.boolean(),
});
export type CqlTableInfo = z.infer<typeof cqlTableInfoSchema>;

export const cqlKeyspaceObjectsSchema = z.object({
  keyspace: z.string(),
  system: z.boolean(),
  tables: z.array(cqlTableInfoSchema),
  views: z.array(
    cqlTableInfoSchema.extend({
      baseTable: z.string(),
      whereClause: z.string(),
      includeAllColumns: z.boolean(),
    }),
  ),
  indexes: z.array(
    z.object({
      name: z.string(),
      table: z.string(),
      /** The column it covers. */
      column: z.string(),
      target: z.enum(CQL_INDEX_TARGETS),
      /** Custom index class (SAI, SASI…), or null for a built-in secondary index. */
      className: z.string().nullable(),
    }),
  ),
  types: z.array(
    z.object({
      name: z.string(),
      fields: z.array(z.object({ name: z.string(), type: z.string() })),
    }),
  ),
  functions: z.array(
    z.object({
      name: z.string(),
      argumentTypes: z.array(z.string()),
      returnType: z.string(),
      language: z.string(),
    }),
  ),
  aggregates: z.array(
    z.object({ name: z.string(), argumentTypes: z.array(z.string()), returnType: z.string() }),
  ),
});
export type CqlKeyspaceObjects = z.infer<typeof cqlKeyspaceObjectsSchema>;
export type CqlViewInfo = CqlKeyspaceObjects['views'][number];
export type CqlIndexInfo = CqlKeyspaceObjects['indexes'][number];
export type CqlTypeInfo = CqlKeyspaceObjects['types'][number];
