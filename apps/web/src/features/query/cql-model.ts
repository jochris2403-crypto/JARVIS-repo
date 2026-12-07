import {
  CQL_CAST_TYPES,
  CQL_RELATION_OPERATORS,
  CQL_SELECTOR_FUNCTIONS,
  cqlQueryIssues,
  cqlQueryTable,
  type CqlCastType,
  type CqlIndexDescription,
  type CqlQueryOptions,
  type CqlQueryTable,
  type CqlRelation,
  type CqlRelationOperator,
  type CqlSelector,
  type CqlSelectorFunction,
  type DatabaseSchema,
} from '@jarvis/shared';
import { newId, type BuilderIssue, type BuilderState } from './model';

/*
 * The Cassandra part of a builder draft. Columns, aggregates, grouping, sorting and
 * the page size use the shared builder state; CQL's WHERE relations (always ANDed,
 * with CONTAINS and token()), its selectors and its limits live in `state.cql`.
 */

/** The `column` of a token(partition key) condition. */
export const TOKEN_COLUMN = '@token';

export interface CqlConditionNode {
  id: string;
  /** Empty while unset; TOKEN_COLUMN for token(partition key). */
  column: string;
  operator: CqlRelationOperator;
  value: string;
  /** Values for IN. */
  values: string[];
}

export interface CqlSelectorPick {
  id: string;
  fn: CqlSelectorFunction;
  /** Unused by token(). */
  column: string;
  /** CAST target. */
  as: CqlCastType;
  alias: string;
}

export interface CqlBuilderState {
  where: CqlConditionNode[];
  selectors: CqlSelectorPick[];
  allowFiltering: boolean;
  /** Kept as text while the user types; empty means none. */
  perPartitionLimit: string;
  limit: string;
}

export const emptyCql = (): CqlBuilderState => ({
  where: [],
  selectors: [],
  allowFiltering: false,
  perPartitionLimit: '',
  limit: '',
});

/** The draft's CQL part (states from "Add to query" or older drafts have none yet). */
export const cqlOf = (state: BuilderState): CqlBuilderState => state.cql ?? emptyCql();

export const updateCql = (
  state: BuilderState,
  fn: (cql: CqlBuilderState) => CqlBuilderState,
): BuilderState => ({ ...state, cql: fn(cqlOf(state)) });

export const newCqlCondition = (column = ''): CqlConditionNode => ({
  id: newId('w'),
  column,
  operator: 'eq',
  value: '',
  values: [],
});

export const newCqlSelector = (fn: CqlSelectorFunction): CqlSelectorPick => ({
  id: newId('f'),
  fn,
  column: '',
  as: 'text',
  alias: '',
});

/** Starts the draft over on one table (CQL reads one table per query). */
export function chooseCqlTable(state: BuilderState, table: string): BuilderState {
  return {
    ...state,
    tables: [{ id: newId('t'), table, alias: 't', join: null }],
    distinct: false,
    columns: [],
    aggregates: [],
    groupBy: [],
    orderBy: [],
    offset: '0',
    computed: [],
    ctes: [],
    unions: [],
    cql: emptyCql(),
  };
}

const wholeNumber = (text: string) => /^\d+$/.test(text.trim()) && Number(text) >= 1;

function relationOf(node: CqlConditionNode): CqlRelation {
  const column = node.column === TOKEN_COLUMN ? null : node.column;
  return node.operator === 'in'
    ? { column, operator: 'in', values: node.values }
    : { column, operator: node.operator, value: node.value };
}

function selectorOf(pick: CqlSelectorPick): CqlSelector {
  const alias = pick.alias.trim() ? { alias: pick.alias.trim() } : {};
  if (pick.fn === 'token') return { fn: 'token', ...alias };
  if (pick.fn === 'cast') return { fn: 'cast', column: pick.column, as: pick.as, ...alias };
  return { fn: pick.fn, column: pick.column, ...alias };
}

/** The spec's `cql` part. Call only for a draft without issues. */
export function toCqlOptions(state: BuilderState): CqlQueryOptions {
  const cql = cqlOf(state);
  return {
    where: cql.where.map(relationOf),
    selectors: cql.selectors.map(selectorOf),
    allowFiltering: cql.allowFiltering,
    ...(cql.perPartitionLimit.trim() ? { perPartitionLimit: Number(cql.perPartitionLimit) } : {}),
    ...(cql.limit.trim() ? { limit: Number(cql.limit) } : {}),
  };
}

/** The rules' view of the draft's table, or null when it is not in the schema. */
export function cqlTableOf(
  state: BuilderState,
  schema: DatabaseSchema,
  indexes: readonly CqlIndexDescription[],
): CqlQueryTable | null {
  const node = state.tables[0];
  const info = node ? schema.tables.find((t) => t.name === node.table) : undefined;
  return info ? cqlQueryTable(info, indexes) : null;
}

const TEXT_TYPES = new Set(['text', 'varchar', 'ascii']);

/**
 * What stops a Cassandra draft: unfinished rows, then CQL's rules (shared with the
 * server, so the builder disables exactly what Cassandra would refuse).
 */
export function cqlIssues(
  state: BuilderState,
  schema: DatabaseSchema,
  indexes: readonly CqlIndexDescription[],
): BuilderIssue[] {
  if (state.tables.length === 0) return [];
  const issues: BuilderIssue[] = [];
  if (state.tables.length > 1) {
    issues.push({
      section: 'tables',
      message: `Cassandra reads one table per query (no joins); remove ${state.tables
        .slice(1)
        .map((t) => t.table)
        .join(', ')}.`,
    });
  }
  const table = cqlTableOf(state, schema, indexes);
  if (!table) return issues;
  const cql = cqlOf(state);

  if (state.computed.length > 0 || state.ctes.length > 0 || state.unions.length > 0) {
    issues.push({
      section: 'advanced',
      message: 'CQL has no computed columns, WITH queries or UNION; remove them.',
    });
  }
  if (state.having.items.length > 0 || state.where.items.length > 0) {
    issues.push({
      section: 'filters',
      message: 'This draft has SQL conditions; Cassandra conditions are set in Filter rows.',
    });
  }
  if (Number(state.offset) > 0) {
    issues.push({ section: 'sort', message: 'Cassandra pages forward; it cannot skip rows.' });
  }
  for (const node of cql.where) {
    const label = node.column === TOKEN_COLUMN ? 'token()' : node.column || 'A condition';
    if (!node.column) {
      issues.push({ section: 'filters', message: 'Choose a column for each condition.' });
      continue;
    }
    const type = table.columns.find((c) => c.name === node.column)?.type ?? '';
    const emptyOk = TEXT_TYPES.has(type) && node.operator !== 'in';
    if (node.operator === 'in') {
      if (node.values.length === 0) {
        issues.push({ section: 'filters', message: `${label}: add at least one value for IN.` });
      }
    } else if (!emptyOk && node.value.trim() === '') {
      issues.push({ section: 'filters', message: `${label}: enter a value.` });
    }
  }
  for (const pick of cql.selectors) {
    if (pick.fn !== 'token' && !pick.column) {
      issues.push({
        section: 'columns',
        message: `${pick.fn.toUpperCase()}: choose a column.`,
      });
    }
  }
  if (cql.perPartitionLimit.trim() && !wholeNumber(cql.perPartitionLimit)) {
    issues.push({
      section: 'advanced',
      message: 'Rows per partition must be a whole number of at least 1.',
    });
  }
  if (cql.limit.trim() && !wholeNumber(cql.limit)) {
    issues.push({ section: 'advanced', message: 'LIMIT must be a whole number of at least 1.' });
  }
  if (issues.length > 0) return issues;

  const columnOf = (tableId: string, column: string) =>
    tableId === state.tables[0]!.id ? column : `${tableId}.${column}`;
  const rules = cqlQueryIssues(table, {
    relations: cql.where.map(relationOf),
    allowFiltering: cql.allowFiltering,
    distinct: state.distinct,
    columns: state.columns.map((c) => columnOf(c.tableId, c.column)),
    aggregates: state.aggregates.map((a) => ({
      fn: a.fn,
      column: a.column ? columnOf(a.tableId, a.column) : null,
      distinct: a.distinct,
    })),
    selectors: cql.selectors.map(selectorOf),
    groupBy: state.groupBy.map((g) => columnOf(g.tableId, g.column)),
    orderBy: state.orderBy.flatMap((o) =>
      o.target?.kind === 'column'
        ? [{ column: columnOf(o.target.tableId, o.target.column), direction: o.direction }]
        : [],
    ),
    perPartitionLimit: cql.perPartitionLimit.trim() ? Number(cql.perPartitionLimit) : undefined,
  });
  return rules;
}

// ───────────────────────────── Stored drafts ─────────────────────────────

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown) => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');
const oneOf = <T extends string>(options: readonly T[], v: unknown, fallback: T): T =>
  typeof v === 'string' && (options as readonly string[]).includes(v) ? (v as T) : fallback;
const id = (v: unknown, prefix: string) => (typeof v === 'string' && v !== '' ? v : newId(prefix));
const objects = (v: unknown): Obj[] => (Array.isArray(v) ? v.filter(isObj) : []);

/** Reads a stored `cql` part leniently (see normalize.ts); undefined when there is none. */
export function normalizeCql(raw: unknown): CqlBuilderState | undefined {
  if (!isObj(raw)) return undefined;
  return {
    where: objects(raw.where).map((w) => ({
      id: id(w.id, 'w'),
      column: str(w.column),
      operator: oneOf(CQL_RELATION_OPERATORS, w.operator, 'eq'),
      value: str(w.value),
      values: Array.isArray(w.values) ? w.values.map(str) : [],
    })),
    selectors: objects(raw.selectors).map((s) => ({
      id: id(s.id, 'f'),
      fn: oneOf(CQL_SELECTOR_FUNCTIONS, s.fn, 'writetime'),
      column: str(s.column),
      as: oneOf(CQL_CAST_TYPES, s.as, 'text'),
      alias: str(s.alias),
    })),
    allowFiltering: raw.allowFiltering === true,
    perPartitionLimit: str(raw.perPartitionLimit),
    limit: str(raw.limit),
  };
}
