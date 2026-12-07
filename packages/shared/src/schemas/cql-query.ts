import { z } from 'zod';
import {
  formatCqlType,
  parseCqlType,
  type CqlIndexTarget,
  type CqlNativeType,
  type CqlType,
} from './cassandra-manage.js';
import type { TableInfo } from './database-schema.js';
import { CQL_AGGREGATES } from './query-functions.js';

/*
 * The visual query builder on Cassandra. A CQL SELECT reads one table (or
 * materialized view) and can only restrict what the primary key and the indexes
 * can find, so the builder's QuerySpec carries a `cql` extension: the WHERE
 * relations (always ANDed), CQL-only selectors (WRITETIME, TTL, token, CAST),
 * ALLOW FILTERING and the limits. The rules below are shared: the server refuses
 * exactly what the builder disables, with the same reason.
 *
 * The rules were checked against Cassandra 5.0: what the server refuses without
 * ALLOW FILTERING is reported as needing it, never allowed.
 */

export const CQL_RELATION_OPERATORS = [
  'eq',
  'in',
  'gt',
  'gte',
  'lt',
  'lte',
  'contains',
  'containsKey',
] as const;
export type CqlRelationOperator = (typeof CQL_RELATION_OPERATORS)[number];
export const CQL_RANGE_OPERATORS: readonly CqlRelationOperator[] = ['gt', 'gte', 'lt', 'lte'];
export const CQL_OPERATOR_TEXT: Record<CqlRelationOperator, string> = {
  eq: '=',
  in: 'IN',
  gt: '>',
  gte: '>=',
  lt: '<',
  lte: '<=',
  contains: 'CONTAINS',
  containsKey: 'CONTAINS KEY',
};
const isRange = (op: CqlRelationOperator) => CQL_RANGE_OPERATORS.includes(op);

const cqlScalarSchema = z.union([z.string().max(65_535), z.number().finite(), z.boolean()]);
const cqlColumnNameSchema = z.string().min(1).max(64);
const cqlAliasSchema = z
  .string()
  .min(1)
  .max(64)
  .refine((v) => !v.includes('\0') && v.trim() === v, 'Invalid alias');

/** `column operator value`; a null column means `token(partition key)`. */
export const cqlRelationSchema = z
  .object({
    column: cqlColumnNameSchema.nullable(),
    operator: z.enum(CQL_RELATION_OPERATORS),
    value: cqlScalarSchema.optional(),
    values: z.array(cqlScalarSchema).min(1).max(100).optional(),
  })
  .superRefine((r, ctx) => {
    if (r.operator === 'in' && r.values === undefined) {
      ctx.addIssue({ code: 'custom', message: 'IN needs a list of values', path: ['values'] });
    }
    if (r.operator !== 'in' && r.value === undefined) {
      ctx.addIssue({
        code: 'custom',
        message: `${CQL_OPERATOR_TEXT[r.operator]} needs a value`,
        path: ['value'],
      });
    }
  });
export type CqlRelation = z.infer<typeof cqlRelationSchema>;

/** Native types CAST converts to (Cassandra checks the source type when it runs). */
export const CQL_CAST_TYPES = [
  'ascii',
  'bigint',
  'date',
  'decimal',
  'double',
  'float',
  'int',
  'smallint',
  'text',
  'time',
  'timestamp',
  'tinyint',
  'varint',
] as const satisfies readonly CqlNativeType[];
export type CqlCastType = (typeof CQL_CAST_TYPES)[number];

export const CQL_SELECTOR_FUNCTIONS = ['writetime', 'ttl', 'token', 'cast'] as const;
export type CqlSelectorFunction = (typeof CQL_SELECTOR_FUNCTIONS)[number];

export const cqlSelectorSchema = z.discriminatedUnion('fn', [
  z.object({
    fn: z.literal('writetime'),
    column: cqlColumnNameSchema,
    alias: cqlAliasSchema.optional(),
  }),
  z.object({ fn: z.literal('ttl'), column: cqlColumnNameSchema, alias: cqlAliasSchema.optional() }),
  /** token() of the partition key: where the row sits on the ring. */
  z.object({ fn: z.literal('token'), alias: cqlAliasSchema.optional() }),
  z.object({
    fn: z.literal('cast'),
    column: cqlColumnNameSchema,
    as: z.enum(CQL_CAST_TYPES),
    alias: cqlAliasSchema.optional(),
  }),
]);
export type CqlSelector = z.infer<typeof cqlSelectorSchema>;

/**
 * CQL-only parts of a QuerySpec (Cassandra connections only). The spec's `limit` is
 * the page size: further pages continue from the result's `pageState`, so `offset`
 * must be 0. `limit` here is CQL's LIMIT, a cap on rows across every page.
 */
export const cqlQueryOptionsSchema = z.object({
  where: z.array(cqlRelationSchema).max(64).optional(),
  /** Shown after the spec's columns and aggregates. */
  selectors: z.array(cqlSelectorSchema).max(64).optional(),
  allowFiltering: z.boolean().optional(),
  perPartitionLimit: z.number().int().min(1).max(1_000_000).optional(),
  limit: z.number().int().min(1).max(1_000_000_000).optional(),
});
export type CqlQueryOptions = z.infer<typeof cqlQueryOptionsSchema>;

/** Opaque paging token (hex), as the Cassandra Data Explorer uses. */
export const cqlPageStateSchema = z
  .string()
  .max(8192)
  .regex(/^[0-9a-f]*$/);

// ---------------------------------------------------------------------------
// The table as the rules see it
// ---------------------------------------------------------------------------

export type CqlColumnRole = 'partition' | 'clustering' | 'static' | 'regular';
/** legacy: built-in secondary index; sai: Storage-Attached Index; custom: SASI and others. */
export type CqlIndexKind = 'legacy' | 'sai' | 'custom';

/** An index as the keyspace objects endpoint describes it. */
export interface CqlIndexDescription {
  name: string;
  table: string;
  column: string;
  target: CqlIndexTarget;
  className: string | null;
}

export interface CqlQueryColumn {
  name: string;
  /** As Cassandra reports it, e.g. `map<text, int>`. */
  type: string;
  parsed: CqlType | null;
  role: CqlColumnRole;
  /** Position within the partition key or the clustering columns; -1 otherwise. */
  position: number;
  order: 'ASC' | 'DESC' | null;
  /** A collection stored cell by cell (not frozen): compared with CONTAINS only. */
  collection: 'list' | 'set' | 'map' | null;
  /** Frozen values, tuples, UDTs and vectors: the builder cannot type a value for them. */
  complex: boolean;
  indexes: { name: string; target: CqlIndexTarget; kind: CqlIndexKind }[];
}

export interface CqlQueryTable {
  name: string;
  view: boolean;
  columns: CqlQueryColumn[];
  partitionKey: CqlQueryColumn[];
  clustering: CqlQueryColumn[];
}

const SAI_RANGE_TYPES = new Set<string>([
  'bigint',
  'date',
  'decimal',
  'double',
  'float',
  'int',
  'smallint',
  'time',
  'timestamp',
  'tinyint',
  'varint',
]);
const NUMERIC_TYPES = new Set<string>([
  'bigint',
  'counter',
  'decimal',
  'double',
  'float',
  'int',
  'smallint',
  'tinyint',
  'varint',
]);

const indexKind = (className: string | null): CqlIndexKind =>
  className === null ? 'legacy' : /StorageAttachedIndex|^sai$/i.test(className) ? 'sai' : 'custom';

/**
 * The query rules' view of a table: key roles from the introspected columns (`extra`
 * is `PARTITION KEY`, `CLUSTERING ASC|DESC` or `STATIC`), indexes from the keyspace
 * objects (which keep the index class and target the schema summary drops).
 */
export function cqlQueryTable(
  table: Pick<TableInfo, 'name' | 'type' | 'columns'>,
  indexes: readonly CqlIndexDescription[],
): CqlQueryTable {
  let partition = 0;
  let clustering = 0;
  const columns = table.columns.map((c): CqlQueryColumn => {
    const role: CqlColumnRole =
      c.extra === 'PARTITION KEY'
        ? 'partition'
        : c.extra.startsWith('CLUSTERING')
          ? 'clustering'
          : c.extra === 'STATIC'
            ? 'static'
            : 'regular';
    let parsed: CqlType | null = null;
    try {
      parsed = parseCqlType(c.columnType);
    } catch {
      parsed = null;
    }
    const collection =
      parsed && (parsed.kind === 'list' || parsed.kind === 'set' || parsed.kind === 'map')
        ? parsed.kind
        : null;
    return {
      name: c.name,
      type: c.columnType,
      parsed,
      role,
      position: role === 'partition' ? partition++ : role === 'clustering' ? clustering++ : -1,
      order: role === 'clustering' ? (c.extra.endsWith('DESC') ? 'DESC' : 'ASC') : null,
      collection,
      complex: parsed === null || (parsed.kind !== 'native' && collection === null),
      indexes: indexes
        .filter((i) => i.table === table.name && i.column === c.name)
        .map((i) => ({ name: i.name, target: i.target, kind: indexKind(i.className) })),
    };
  });
  return {
    name: table.name,
    view: table.type === 'view',
    columns,
    partitionKey: columns.filter((c) => c.role === 'partition'),
    clustering: columns.filter((c) => c.role === 'clustering'),
  };
}

/** The type a relation's value is read as: the column's, or a collection's element/key. */
export function cqlRelationValueType(
  column: CqlQueryColumn,
  operator: CqlRelationOperator,
): string | null {
  const t = column.parsed;
  if (!t) return null;
  if (operator === 'contains') {
    if (t.kind === 'list' || t.kind === 'set') return formatCqlType(t.element);
    if (t.kind === 'map') return formatCqlType(t.value);
    return null;
  }
  if (operator === 'containsKey') return t.kind === 'map' ? formatCqlType(t.key) : null;
  return t.kind === 'native' ? t.name : null;
}

/** Can one of the column's indexes answer this operator without ALLOW FILTERING? */
function indexAnswers(column: CqlQueryColumn, operator: CqlRelationOperator): CqlIndexKind | null {
  for (const index of column.indexes) {
    if (column.collection) {
      if (operator === 'contains' && index.target === 'values') return index.kind;
      if (operator === 'containsKey' && index.target === 'keys') return index.kind;
      continue;
    }
    if (index.target !== 'value') continue;
    if (operator === 'eq') return index.kind;
    if (isRange(operator) && index.kind === 'sai' && SAI_RANGE_TYPES.has(column.type))
      return index.kind;
  }
  return null;
}

export interface CqlColumnOperators {
  /** Operators that work without ALLOW FILTERING (key order permitting). */
  free: CqlRelationOperator[];
  /** Operators that work with ALLOW FILTERING. */
  filtering: CqlRelationOperator[];
  /** Why the column cannot be filtered at all, or what it needs. */
  note: string | null;
}

/** What the conditions editor offers for a column. */
export function cqlColumnOperators(column: CqlQueryColumn): CqlColumnOperators {
  const comparisons: CqlRelationOperator[] = ['eq', 'in', 'gt', 'gte', 'lt', 'lte'];
  if (column.role === 'partition') {
    return {
      free: ['eq', 'in'],
      filtering: comparisons,
      note: 'Partition key: give every partition-key column with = or IN.',
    };
  }
  if (column.role === 'clustering' && !column.complex) {
    return {
      free: comparisons,
      filtering: comparisons,
      note: 'Clustering column: restrict them in order, = or IN first, then one range.',
    };
  }
  if (column.collection) {
    const ops: CqlRelationOperator[] =
      column.collection === 'map' ? ['contains', 'containsKey'] : ['contains'];
    const free = ops.filter((op) => indexAnswers(column, op) !== null);
    return {
      free,
      filtering: ops,
      note:
        free.length === ops.length
          ? null
          : free.length === 0
            ? 'Collection not indexed: CONTAINS needs ALLOW FILTERING.'
            : `Only ${free.map((op) => CQL_OPERATOR_TEXT[op]).join(', ')} is indexed; the rest needs ALLOW FILTERING.`,
    };
  }
  if (column.complex) {
    return {
      free: [],
      filtering: [],
      note: `The builder cannot compare ${column.type} values. Use the CQL editor.`,
    };
  }
  const free = comparisons.filter((op) => op !== 'in' && indexAnswers(column, op) !== null);
  return {
    free,
    filtering: comparisons,
    note:
      free.length === 0
        ? 'Not part of the key and not indexed: enable ALLOW FILTERING.'
        : free.length < comparisons.length
          ? `Indexed for ${free.map((op) => CQL_OPERATOR_TEXT[op]).join(' ')}; other operators need ALLOW FILTERING.`
          : null,
  };
}

/** Columns a CQL ORDER BY can name: the clustering columns, in declared order. */
export const cqlSortColumns = (table: CqlQueryTable) => table.clustering;
/** Columns GROUP BY can name: the primary key, in declared order. */
export const cqlGroupColumns = (table: CqlQueryTable) => [
  ...table.partitionKey,
  ...table.clustering,
];

// ---------------------------------------------------------------------------
// The whole query
// ---------------------------------------------------------------------------

export type CqlQuerySection = 'tables' | 'columns' | 'filters' | 'aggregates' | 'sort' | 'advanced';
export interface CqlQueryIssue {
  section: CqlQuerySection;
  message: string;
}

/** A SELECT as the rules see it (column names, not table aliases: CQL reads one table). */
export interface CqlQueryShape {
  relations: readonly CqlRelation[];
  allowFiltering: boolean;
  distinct: boolean;
  /** Plain selected columns. */
  columns: readonly string[];
  aggregates: readonly { fn: string; column: string | null; distinct?: boolean }[];
  selectors: readonly CqlSelector[];
  groupBy: readonly string[];
  orderBy: readonly { column: string; direction: 'asc' | 'desc' }[];
  perPartitionLimit?: number;
}

export interface CqlQueryCheck {
  /** What stops the query, ALLOW FILTERING aside. */
  issues: CqlQueryIssue[];
  /** Why the query needs ALLOW FILTERING (each names the column); empty when it does not. */
  filtering: string[];
}

export const CQL_FILTERING_HINT =
  'Tick ALLOW FILTERING to run it anyway (Cassandra then scans and discards rows, which can be slow on a large cluster).';

const list = (names: readonly string[]) => names.join(', ');

/**
 * Checks a SELECT against CQL's rules. `issues` must be empty to run; `filtering`
 * must be empty too unless ALLOW FILTERING is ticked (see {@link cqlQueryIssues}).
 */
export function checkCqlQuery(table: CqlQueryTable, shape: CqlQueryShape): CqlQueryCheck {
  const issues: CqlQueryIssue[] = [];
  const filtering: string[] = [];
  const issue = (section: CqlQuerySection, message: string) => issues.push({ section, message });
  const column = (name: string) => table.columns.find((c) => c.name === name);

  // ── WHERE ──
  const byColumn = new Map<string, CqlRelation[]>();
  const token: CqlRelation[] = [];
  for (const r of shape.relations) {
    if (r.column === null) {
      if (r.operator === 'in' || r.operator === 'contains' || r.operator === 'containsKey') {
        issue('filters', `token() takes =, >, >=, < or <=, not ${CQL_OPERATOR_TEXT[r.operator]}.`);
      }
      token.push(r);
      continue;
    }
    const c = column(r.column);
    if (!c) {
      issue('filters', `${table.name} has no column ${r.column}.`);
      continue;
    }
    const ops = cqlColumnOperators(c);
    if (!ops.filtering.includes(r.operator)) {
      issue(
        'filters',
        c.collection
          ? `${c.name} is a collection: compare it with ${c.collection === 'map' ? 'CONTAINS or CONTAINS KEY' : 'CONTAINS'}.`
          : ((c.complex ? ops.note : null) ??
              `${c.name}: CQL cannot use ${CQL_OPERATOR_TEXT[r.operator]} on this column.`),
      );
      continue;
    }
    byColumn.set(c.name, [...(byColumn.get(c.name) ?? []), r]);
  }
  for (const [name, rels] of byColumn) {
    const exact = rels.filter((r) => r.operator === 'eq' || r.operator === 'in');
    const lower = rels.filter((r) => r.operator === 'gt' || r.operator === 'gte');
    const upper = rels.filter((r) => r.operator === 'lt' || r.operator === 'lte');
    if (exact.length > 1 || (exact.length === 1 && rels.length > exact.length)) {
      issue('filters', `${name} is restricted more than once; keep one = or IN condition.`);
    }
    if (lower.length > 1) issue('filters', `${name} has more than one lower bound (> or >=).`);
    if (upper.length > 1) issue('filters', `${name} has more than one upper bound (< or <=).`);
  }
  const lowerToken = token.filter((r) => r.operator === 'gt' || r.operator === 'gte');
  const upperToken = token.filter((r) => r.operator === 'lt' || r.operator === 'lte');
  if (
    lowerToken.length > 1 ||
    upperToken.length > 1 ||
    (token.some((r) => r.operator === 'eq') && token.length > 1)
  ) {
    issue('filters', 'token() is restricted more than once; keep one lower and one upper bound.');
  }
  const relsOf = (c: CqlQueryColumn) => byColumn.get(c.name) ?? [];
  const exactOn = (c: CqlQueryColumn) =>
    relsOf(c).length > 0 && relsOf(c).every((r) => r.operator === 'eq' || r.operator === 'in');
  const eqOn = (c: CqlQueryColumn) =>
    relsOf(c).length > 0 && relsOf(c).every((r) => r.operator === 'eq');

  // Partition key: all of it with = / IN, or token(), or filtering.
  const pkRestricted = table.partitionKey.filter((c) => relsOf(c).length > 0);
  if (token.length > 0 && pkRestricted.length > 0) {
    issue(
      'filters',
      `Restrict the partition key either with token() or with its columns (${list(pkRestricted.map((c) => c.name))}), not both.`,
    );
  }
  for (const c of pkRestricted) {
    if (relsOf(c).some((r) => isRange(r.operator))) {
      filtering.push(
        `${c.name}: a range on a partition-key column reads every partition. Use = or IN, or a token() range.`,
      );
    }
  }
  const pkComplete = table.partitionKey.length > 0 && table.partitionKey.every((c) => exactOn(c));
  const pkIn = table.partitionKey.some((c) => relsOf(c).some((r) => r.operator === 'in'));
  if (pkRestricted.length > 0 && !table.partitionKey.every((c) => relsOf(c).length > 0)) {
    const missing = table.partitionKey.filter((c) => relsOf(c).length === 0).map((c) => c.name);
    filtering.push(
      `The partition key is incomplete: also give ${list(missing)} to read known partitions.`,
    );
  }

  // Clustering columns: = / IN on a prefix, then at most one range, inside known partitions.
  const indexed: { column: CqlQueryColumn; kind: CqlIndexKind }[] = [];
  /** A relation answered neither by the key nor by an index. */
  const unanswered = (c: CqlQueryColumn, r: CqlRelation, why: string) => {
    const kind = r.operator === 'in' ? null : indexAnswers(c, r.operator);
    if (kind) indexed.push({ column: c, kind });
    else filtering.push(why);
  };
  let prefixOpen = true;
  let previous: CqlQueryColumn | null = null;
  let rangeOn: CqlQueryColumn | null = null;
  for (const c of table.clustering) {
    const rels = relsOf(c);
    if (rels.length === 0) {
      if (prefixOpen) previous = c;
      prefixOpen = false;
      continue;
    }
    for (const r of rels) {
      if (!pkComplete) {
        unanswered(
          c,
          r,
          `${c.name}: clustering columns are read inside known partitions; give the whole partition key with = or IN first.`,
        );
      } else if (!prefixOpen) {
        unanswered(
          c,
          r,
          rangeOn
            ? `${c.name} comes after ${rangeOn.name}, which has a range; only the last restricted clustering column can have one.`
            : `${c.name} cannot be restricted while ${previous?.name ?? 'an earlier clustering column'} (before it) is not.`,
        );
      }
    }
    if (prefixOpen && rels.some((r) => isRange(r.operator))) {
      rangeOn = c;
      prefixOpen = false;
    }
  }

  // Other columns: an index that answers the operator, or filtering.
  for (const c of table.columns) {
    if (c.role !== 'static' && c.role !== 'regular') continue;
    for (const r of relsOf(c)) {
      unanswered(
        c,
        r,
        r.operator === 'in'
          ? `${c.name}: IN on a column outside the primary key needs ALLOW FILTERING.`
          : c.indexes.length > 0
            ? `${c.name}: its index cannot answer ${CQL_OPERATOR_TEXT[r.operator]}.`
            : `${c.name} is not part of the key and not indexed.`,
      );
    }
  }
  const indexedColumns = [...new Set(indexed.map((i) => i.column.name))];
  if (indexedColumns.length > 1 && indexed.some((i) => i.kind !== 'sai')) {
    filtering.push(
      `${list(indexedColumns)}: Cassandra uses one secondary index per query and filters the rest (only Storage-Attached Indexes combine).`,
    );
  }

  // ── SELECT ──
  const plain = shape.columns;
  for (const name of plain) {
    if (!column(name)) issue('columns', `${table.name} has no column ${name}.`);
  }
  if (shape.distinct) {
    const missing = table.partitionKey.filter((c) => !plain.includes(c.name)).map((c) => c.name);
    if (plain.length === 0 || missing.length > 0) {
      issue(
        'columns',
        `SELECT DISTINCT returns partition keys: select every partition-key column (${list(missing.length ? missing : table.partitionKey.map((c) => c.name))}).`,
      );
    }
    const other = plain.filter((n) => {
      const role = column(n)?.role;
      return role !== 'partition' && role !== 'static';
    });
    if (other.length > 0) {
      issue(
        'columns',
        `SELECT DISTINCT can add only static columns to the partition key (not ${list(other)}).`,
      );
    }
    if (shape.aggregates.length > 0 || shape.selectors.length > 0) {
      issue('columns', 'SELECT DISTINCT cannot be combined with aggregates or functions.');
    }
    const outside = [...byColumn.keys()].filter((n) => {
      const role = column(n)?.role;
      return role !== 'partition' && role !== 'static';
    });
    if (outside.length > 0) {
      issue(
        'filters',
        `With SELECT DISTINCT, filter only on partition-key and static columns (not ${list(outside)}).`,
      );
    }
    if (shape.perPartitionLimit !== undefined) {
      issue('advanced', 'PER PARTITION LIMIT cannot be used with SELECT DISTINCT.');
    }
  }

  for (const s of shape.selectors) {
    if (s.fn === 'token') continue;
    const c = column(s.column);
    if (!c) {
      issue('columns', `${table.name} has no column ${s.column}.`);
      continue;
    }
    if (s.fn === 'writetime' || s.fn === 'ttl') {
      const fn = s.fn.toUpperCase();
      if (c.role === 'partition' || c.role === 'clustering') {
        issue('columns', `${fn}(${c.name}): primary-key columns have no write time or TTL.`);
      } else if (c.collection) {
        issue('columns', `${fn}(${c.name}): collections hold one write time per element.`);
      }
    } else if (c.collection || c.complex) {
      issue('columns', `CAST(${c.name}): only plain values can be converted.`);
    }
  }

  // ── Aggregates and GROUP BY ──
  const aggregating = shape.aggregates.length > 0;
  for (const a of shape.aggregates) {
    if (!(CQL_AGGREGATES as readonly string[]).includes(a.fn)) {
      issue('aggregates', `Cassandra has no ${a.fn}; use ${CQL_AGGREGATES.join(', ')}.`);
      continue;
    }
    if (a.distinct) issue('aggregates', `Cassandra does not support ${a.fn}(DISTINCT …).`);
    if (a.column === null) {
      if (a.fn !== 'COUNT') issue('aggregates', `${a.fn} needs a column.`);
      continue;
    }
    const c = column(a.column);
    if (!c) {
      issue('aggregates', `${table.name} has no column ${a.column}.`);
      continue;
    }
    if ((a.fn === 'SUM' || a.fn === 'AVG') && !NUMERIC_TYPES.has(c.type)) {
      issue('aggregates', `${a.fn}(${c.name}): ${c.type} is not a number.`);
    } else if ((a.fn === 'MIN' || a.fn === 'MAX') && (c.collection || c.complex)) {
      issue('aggregates', `${a.fn}(${c.name}): collections cannot be compared.`);
    }
  }
  if (aggregating) {
    if (shape.selectors.length > 0) {
      issue('columns', 'WRITETIME, TTL, token and CAST cannot be combined with aggregates.');
    }
    const loose = plain.filter((n) => !shape.groupBy.includes(n));
    if (loose.length > 0) {
      issue(
        'aggregates',
        shape.groupBy.length === 0
          ? `Without GROUP BY an aggregate returns one row: remove ${list(loose)} or group by the key.`
          : `${list(loose)} must be grouped to be shown next to aggregates.`,
      );
    }
  }
  if (shape.groupBy.length > 0) {
    const key = cqlGroupColumns(table);
    let at = 0;
    let ok = true;
    for (const name of shape.groupBy) {
      // Columns fixed by = may be skipped.
      while (at < key.length && key[at]!.name !== name && eqOn(key[at]!)) at++;
      if (at >= key.length || key[at]!.name !== name) {
        ok = false;
        break;
      }
      at++;
    }
    if (!ok) {
      issue(
        'aggregates',
        `GROUP BY follows the primary key in order (${list(key.map((c) => c.name))}); columns fixed with = may be skipped.`,
      );
    } else {
      const pkCovered = table.partitionKey.every((c) => shape.groupBy.includes(c.name) || eqOn(c));
      if (!pkCovered) {
        issue(
          'aggregates',
          `Group by the whole partition key (${list(table.partitionKey.map((c) => c.name))}), not part of it.`,
        );
      }
    }
  }

  // ── ORDER BY ──
  if (shape.orderBy.length > 0) {
    const names = table.clustering.map((c) => c.name);
    const notClustering = shape.orderBy.filter((o) => !names.includes(o.column));
    if (table.clustering.length === 0) {
      issue(
        'sort',
        `${table.name} has no clustering columns, so its rows have no order to sort by.`,
      );
    } else if (notClustering.length > 0) {
      issue(
        'sort',
        `Only clustering columns can be sorted (${list(names)}), not ${list(notClustering.map((o) => o.column))}.`,
      );
    } else {
      const inOrder = shape.orderBy.every((o, i) => o.column === names[i]);
      if (!inOrder) {
        issue(
          'sort',
          `Sort by the clustering columns in declared order: ${list(names.slice(0, shape.orderBy.length))}.`,
        );
      }
      const flips = shape.orderBy.map((o) => {
        const declared = table.clustering.find((c) => c.name === o.column)!.order ?? 'ASC';
        return o.direction.toUpperCase() !== declared;
      });
      if (flips.some((f) => f !== flips[0])) {
        issue(
          'sort',
          `Sort every column as declared (${table.clustering
            .slice(0, shape.orderBy.length)
            .map((c) => `${c.name} ${c.order}`)
            .join(', ')}) or every column reversed.`,
        );
      }
    }
    if (!pkComplete) {
      issue(
        'sort',
        'Sorting works inside partitions: give every partition-key column with = first.',
      );
    } else if (pkIn) {
      issue(
        'sort',
        'Cassandra cannot page a sorted read of several partitions (IN on the partition key). Use = or remove the sort.',
      );
    }
    if (indexed.length > 0) {
      issue('sort', `Sorting cannot be combined with an indexed filter (${list(indexedColumns)}).`);
    }
  }

  return { issues, filtering };
}

/** Everything that stops the query: rule issues, then the need for ALLOW FILTERING. */
export function cqlQueryIssues(table: CqlQueryTable, shape: CqlQueryShape): CqlQueryIssue[] {
  const { issues, filtering } = checkCqlQuery(table, shape);
  if (shape.allowFiltering || filtering.length === 0) return issues;
  return [
    ...issues,
    ...filtering.map((reason) => ({
      section: 'filters' as const,
      message: `${reason} ${CQL_FILTERING_HINT}`,
    })),
  ];
}
