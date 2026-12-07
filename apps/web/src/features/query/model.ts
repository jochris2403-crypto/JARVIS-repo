import {
  CAST_MAX_SCALE,
  DATE_FORMAT_MAX_LENGTH,
  DATE_FORMAT_PATTERN,
  JSON_EXACT_PATH_PATTERN,
  JSON_PATH_PATTERN,
  OFFSET_WINDOW_FUNCTIONS,
  QUERY_DEFAULT_LIMIT,
  QUERY_MAX_CTES,
  QUERY_MAX_LIMIT,
  QUERY_MAX_SUBQUERY_DEPTH,
  QUERY_MAX_UNION_PARTS,
  RANKING_WINDOW_FUNCTIONS,
  SCALAR_FUNCTION_INFO,
  TABLE_ALIAS_PATTERN,
  WINDOW_MAX_OFFSET,
  type ArithmeticOperator,
  type CastType,
  type ColumnInfo,
  type Expr,
  type ScalarFunction,
  type SelectCore,
  type SelectItem,
  type SubquerySpec,
  type WindowFunction,
  isComparisonOperator,
  isListOperator,
  isNullOperator,
  isPatternOperator,
  isRangeOperator,
  type AggregateExpr,
  type AggregateFunction,
  type ColumnRef,
  type ComparisonOperator,
  type ConditionGroup,
  type ConditionItem,
  type ConditionOperator,
  type DatabaseSchema,
  type JoinType,
  type Operand,
  type QuerySpec,
  type TableInfo,
} from '@jarvis/shared';
import { toCqlOptions, type CqlBuilderState } from './cql-model';

/*
 * The query builder's editing model.
 *
 * It differs from the wire format (QuerySpec) in two ways: every list item has
 * a stable id for React, and clauses refer to tables by node id rather than by
 * alias, so renaming an alias or removing a table updates everything that
 * depends on it. All functions here are pure: state in, new state out.
 */

let sequence = 0;
/** Ids of a state loaded from storage; new ids never repeat them. */
const reserved = new Set<string>();
export const newId = (prefix: string): string => {
  let id: string;
  do id = `${prefix}${(++sequence).toString(36)}`;
  while (reserved.has(id));
  return id;
};
/** Marks ids as taken (see normalizeBuilderState). */
export function reserveIds(ids: Iterable<string>): void {
  for (const id of ids) reserved.add(id);
}

/** Bumped when the editing model changes shape; normalizeBuilderState upgrades older states. */
export const BUILDER_STATE_VERSION = 2;

export interface JoinOn {
  id: string;
  /** A table earlier in the query. Empty while unset. */
  leftTableId: string;
  leftColumn: string;
  operator: ComparisonOperator;
  /** A column of the table being joined. */
  rightColumn: string;
}

export interface TableNode {
  id: string;
  table: string;
  alias: string;
  /** Null for the first table (FROM). */
  join: { type: JoinType; on: JoinOn[] } | null;
}

export interface ColumnPick {
  id: string;
  tableId: string;
  column: string;
  alias: string;
}

export interface AggregatePick {
  id: string;
  fn: AggregateFunction;
  /** Empty table and column mean `*` (COUNT only). */
  tableId: string;
  column: string;
  distinct: boolean;
  alias: string;
  separator: string;
}

export type OperandRef =
  | { kind: 'column'; tableId: string; column: string }
  | { kind: 'aggregate'; aggregateId: string }
  | { kind: 'computed'; computedId: string };

/** Condition operators beyond the plain ones: subqueries and JSON. */
export const SUBQUERY_OPERATORS = ['inSubquery', 'notInSubquery', 'exists', 'notExists'] as const;
export const JSON_OPERATORS = ['jsonContains', 'notJsonContains'] as const;
export type SubqueryOperator = (typeof SUBQUERY_OPERATORS)[number];
export type JsonOperator = (typeof JSON_OPERATORS)[number];
export type BuilderOperator = ConditionOperator | SubqueryOperator | JsonOperator;
export const ADVANCED_OPERATOR_LABEL: Record<SubqueryOperator | JsonOperator, string> = {
  inSubquery: 'IN subquery',
  notInSubquery: 'NOT IN subquery',
  exists: 'EXISTS',
  notExists: 'NOT EXISTS',
  jsonContains: 'JSON contains',
  notJsonContains: 'JSON does not contain',
};
export const isSubqueryOperator = (op: string): op is SubqueryOperator =>
  (SUBQUERY_OPERATORS as readonly string[]).includes(op);
export const isJsonOperator = (op: string): op is JsonOperator =>
  (JSON_OPERATORS as readonly string[]).includes(op);
/** EXISTS has no left-hand column. */
export const isExistsOperator = (op: string) => op === 'exists' || op === 'notExists';

/** An argument of a computed expression. Computed references point at earlier computed columns. */
export type ArgRef =
  | { kind: 'column'; tableId: string; column: string }
  | { kind: 'value'; value: string }
  | { kind: 'computed'; computedId: string }
  | { kind: 'aggregate'; aggregateId: string };

export interface CaseBranch {
  id: string;
  when: GroupNode;
  then: ArgRef | null;
}

export interface ArgSlot {
  id: string;
  ref: ArgRef | null;
}

export type ComputedExpr =
  | { kind: 'function'; fn: ScalarFunction; args: ArgSlot[] }
  | { kind: 'arithmetic'; op: ArithmeticOperator; left: ArgRef | null; right: ArgRef | null }
  | { kind: 'cast'; arg: ArgRef | null; as: CastType; scale: string }
  | { kind: 'case'; branches: CaseBranch[]; else: ArgRef | null }
  | {
      kind: 'json';
      source: { tableId: string; column: string } | null;
      path: string;
      unquote: boolean;
    }
  | {
      kind: 'window';
      fn: WindowFunction;
      arg: ArgRef | null;
      /** Rows back/ahead for LAG/LEAD; empty means 1. */
      offset: string;
      partitionBy: ArgSlot[];
      orderBy: { id: string; target: ArgRef | null; direction: 'asc' | 'desc' }[];
    };
export type ComputedKind = ComputedExpr['kind'];

export interface ComputedPick {
  id: string;
  /** Output name; required. */
  alias: string;
  expr: ComputedExpr;
  /** Whether it is one of the result columns (otherwise only usable in filters and sorting). */
  output: boolean;
}

/** `inner = outer` added to a subquery's WHERE. */
export interface CorrelationPair {
  id: string;
  innerTableId: string;
  innerColumn: string;
  outerTableId: string;
  outerColumn: string;
}

export interface SubqueryNode {
  query: BuilderState;
  correlate: CorrelationPair[];
}

export interface CteNode {
  id: string;
  name: string;
  query: BuilderState;
}

export interface UnionNode {
  id: string;
  all: boolean;
  query: BuilderState;
}

export interface ConditionNode {
  kind: 'condition';
  id: string;
  left: OperandRef | null;
  operator: BuilderOperator;
  /** Comparison operators can compare against a value or another column. */
  rightKind: 'value' | 'column';
  value: string;
  /** Upper bound for BETWEEN. */
  value2: string;
  /** Values for IN. */
  values: string[];
  rightColumn: { tableId: string; column: string } | null;
  /** IN/NOT IN/EXISTS/NOT EXISTS subquery. */
  subquery: SubqueryNode | null;
  /** JSON contains: optional path; the candidate JSON is `value`. */
  jsonPath: string;
}

export interface GroupNode {
  kind: 'group';
  id: string;
  op: 'and' | 'or';
  items: (ConditionNode | GroupNode)[];
}

export interface SortPick {
  id: string;
  target: OperandRef | null;
  direction: 'asc' | 'desc';
}

export interface BuilderState {
  version: number;
  tables: TableNode[];
  distinct: boolean;
  columns: ColumnPick[];
  aggregates: AggregatePick[];
  where: GroupNode;
  groupBy: { tableId: string; column: string }[];
  having: GroupNode;
  orderBy: SortPick[];
  /** Kept as text while the user types. */
  limit: string;
  offset: string;
  /** Computed columns: functions, CASE, JSON values, window functions. */
  computed: ComputedPick[];
  /** WITH queries (main query only). */
  ctes: CteNode[];
  /** Queries combined with UNION (main query only). */
  unions: UnionNode[];
  /** Cassandra drafts: CQL relations, selectors and limits (cql-model.ts). */
  cql?: CqlBuilderState;
}

export type ConditionTree = 'where' | 'having';

const emptyGroup = (): GroupNode => ({ kind: 'group', id: newId('g'), op: 'and', items: [] });

export function emptyState(): BuilderState {
  return {
    version: BUILDER_STATE_VERSION,
    tables: [],
    distinct: false,
    columns: [],
    aggregates: [],
    where: emptyGroup(),
    groupBy: [],
    having: emptyGroup(),
    orderBy: [],
    limit: String(QUERY_DEFAULT_LIMIT),
    offset: '0',
    computed: [],
    ctes: [],
    unions: [],
  };
}

export const findTable = (schema: DatabaseSchema, name: string): TableInfo | undefined =>
  schema.tables.find((t) => t.name === name);

// ───────────────────────────── Tables and joins ─────────────────────────────

export interface JoinSuggestion {
  /** The foreign-key constraint this suggestion comes from. */
  constraintName: string;
  leftTableId: string;
  pairs: { leftColumn: string; rightColumn: string }[];
}

/**
 * Ways to join `tableName` to the tables already in the query, taken from
 * declared foreign keys in either direction. Composite keys yield one
 * suggestion with several column pairs.
 */
export function suggestJoins(
  existing: readonly TableNode[],
  schema: DatabaseSchema,
  tableName: string,
): JoinSuggestion[] {
  const suggestions: JoinSuggestion[] = [];
  for (const node of existing) {
    for (const rel of schema.relationships) {
      if (rel.toSchema !== schema.database) continue;
      if (rel.fromTable === tableName && rel.toTable === node.table) {
        // The new table is the child: existing.parentKey = new.foreignKey
        suggestions.push({
          constraintName: rel.constraintName,
          leftTableId: node.id,
          pairs: rel.toColumns.map((leftColumn, i) => ({
            leftColumn,
            rightColumn: rel.fromColumns[i]!,
          })),
        });
      } else if (rel.toTable === tableName && rel.fromTable === node.table) {
        // The new table is the parent: existing.foreignKey = new.parentKey
        suggestions.push({
          constraintName: rel.constraintName,
          leftTableId: node.id,
          pairs: rel.fromColumns.map((leftColumn, i) => ({
            leftColumn,
            rightColumn: rel.toColumns[i]!,
          })),
        });
      }
    }
  }
  return suggestions;
}

const toJoinOn = (s: JoinSuggestion): JoinOn[] =>
  s.pairs.map((pair) => ({
    id: newId('on'),
    leftTableId: s.leftTableId,
    leftColumn: pair.leftColumn,
    operator: 'eq',
    rightColumn: pair.rightColumn,
  }));

const blankJoinOn = (): JoinOn => ({
  id: newId('on'),
  leftTableId: '',
  leftColumn: '',
  operator: 'eq',
  rightColumn: '',
});

function uniqueAlias(
  tables: readonly TableNode[],
  base: string,
  reservedAliases: readonly string[] = [],
): string {
  const taken = new Set(
    [...tables.map((t) => t.alias), ...reservedAliases].map((a) => a.toLowerCase()),
  );
  // Table names can contain characters an alias may not; fall back to a neutral name.
  const root = TABLE_ALIAS_PATTERN.test(base) ? base : 't';
  if (!taken.has(root.toLowerCase())) return root;
  for (let n = 2; ; n++) {
    const candidate = `${root.slice(0, 60)}_${n}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
}

/**
 * Adds a table. The first becomes FROM; later ones are joined, using a foreign
 * key when one links the new table to a table already in the query.
 */
export function addTable(
  state: BuilderState,
  schema: DatabaseSchema,
  tableName: string,
  /** Aliases of enclosing queries, which a subquery's tables must not reuse. */
  reservedAliases: readonly string[] = [],
): BuilderState {
  if (!findTable(schema, tableName)) return state;
  const node: TableNode = {
    id: newId('t'),
    table: tableName,
    alias: uniqueAlias(state.tables, tableName, reservedAliases),
    join: null,
  };
  if (state.tables.length > 0) {
    const [suggestion] = suggestJoins(state.tables, schema, tableName);
    node.join = { type: 'inner', on: suggestion ? toJoinOn(suggestion) : [blankJoinOn()] };
  }
  return { ...state, tables: [...state.tables, node] };
}

export function applyJoinSuggestion(
  state: BuilderState,
  tableId: string,
  suggestion: JoinSuggestion,
): BuilderState {
  return updateTable(state, tableId, (t) =>
    t.join
      ? {
          ...t,
          join: { type: t.join.type === 'cross' ? 'inner' : t.join.type, on: toJoinOn(suggestion) },
        }
      : t,
  );
}

export function updateTable(
  state: BuilderState,
  id: string,
  fn: (table: TableNode) => TableNode,
): BuilderState {
  return { ...state, tables: state.tables.map((t) => (t.id === id ? fn(t) : t)) };
}

export function setJoinType(state: BuilderState, id: string, type: JoinType): BuilderState {
  return updateTable(state, id, (t) => {
    if (!t.join) return t;
    if (type === 'cross') return { ...t, join: { type, on: [] } };
    return { ...t, join: { type, on: t.join.on.length > 0 ? t.join.on : [blankJoinOn()] } };
  });
}

export function addJoinCondition(state: BuilderState, id: string): BuilderState {
  return updateTable(state, id, (t) =>
    t.join ? { ...t, join: { ...t.join, on: [...t.join.on, blankJoinOn()] } } : t,
  );
}

export function updateJoinCondition(
  state: BuilderState,
  tableId: string,
  conditionId: string,
  patch: Partial<JoinOn>,
): BuilderState {
  return updateTable(state, tableId, (t) =>
    t.join
      ? {
          ...t,
          join: {
            ...t.join,
            on: t.join.on.map((c) => (c.id === conditionId ? { ...c, ...patch } : c)),
          },
        }
      : t,
  );
}

export function removeJoinCondition(
  state: BuilderState,
  tableId: string,
  conditionId: string,
): BuilderState {
  return updateTable(state, tableId, (t) =>
    t.join ? { ...t, join: { ...t.join, on: t.join.on.filter((c) => c.id !== conditionId) } } : t,
  );
}

const usesTable = (
  ref: OperandRef | null,
  tableId: string,
  removedAggregates: Set<string>,
): boolean =>
  ref !== null &&
  (ref.kind === 'column'
    ? ref.tableId === tableId
    : ref.kind === 'aggregate' && removedAggregates.has(ref.aggregateId));

/** Applies `fn` to every condition of a group tree (not nested subqueries). */
export function mapConditions(
  group: GroupNode,
  fn: (c: ConditionNode) => ConditionNode,
): GroupNode {
  return {
    ...group,
    items: group.items.map((item) => (item.kind === 'group' ? mapConditions(item, fn) : fn(item))),
  };
}

export function forEachCondition(group: GroupNode, fn: (c: ConditionNode) => void): void {
  for (const item of group.items) {
    if (item.kind === 'group') forEachCondition(item, fn);
    else fn(item);
  }
}

/** Rewrites (or, returning null, clears) every argument reference of a computed expression. */
export function mapArgs(expr: ComputedExpr, fn: (ref: ArgRef) => ArgRef | null): ComputedExpr {
  const m = (ref: ArgRef | null) => (ref ? fn(ref) : null);
  const slots = (list: ArgSlot[]) => list.map((slot) => ({ ...slot, ref: m(slot.ref) }));
  switch (expr.kind) {
    case 'function':
      return { ...expr, args: slots(expr.args) };
    case 'arithmetic':
      return { ...expr, left: m(expr.left), right: m(expr.right) };
    case 'cast':
      return { ...expr, arg: m(expr.arg) };
    case 'case':
      return {
        ...expr,
        branches: expr.branches.map((b) => ({ ...b, then: m(b.then) })),
        else: m(expr.else),
      };
    case 'json':
      return expr;
    case 'window':
      return {
        ...expr,
        arg: m(expr.arg),
        partitionBy: slots(expr.partitionBy),
        orderBy: expr.orderBy.map((o) => ({ ...o, target: m(o.target) })),
      };
  }
}

/** Every argument reference of a computed expression (not inside CASE conditions). */
export function argsOf(expr: ComputedExpr): ArgRef[] {
  const out: ArgRef[] = [];
  mapArgs(expr, (ref) => {
    out.push(ref);
    return ref;
  });
  return out;
}

/** Clears references to removed tables, aggregates or computed columns in computed columns. */
function pruneComputed(
  computed: ComputedPick[],
  drop: (ref: ArgRef | OperandRef) => boolean,
  dropCondition: (c: ConditionNode) => boolean,
): ComputedPick[] {
  return computed.map((pick) => {
    let expr = mapArgs(pick.expr, (ref) => (drop(ref) ? null : ref));
    if (expr.kind === 'json' && expr.source && drop({ kind: 'column', ...expr.source })) {
      expr = { ...expr, source: null };
    }
    if (expr.kind === 'case') {
      expr = {
        ...expr,
        branches: expr.branches.map((b) => ({ ...b, when: pruneGroup(b.when, dropCondition) })),
      };
    }
    return { ...pick, expr };
  });
}

function pruneGroup(group: GroupNode, drop: (c: ConditionNode) => boolean): GroupNode {
  return {
    ...group,
    items: group.items.flatMap((item): (ConditionNode | GroupNode)[] => {
      if (item.kind === 'group') return [pruneGroup(item, drop)];
      return drop(item) ? [] : [item];
    }),
  };
}

/** Removes a table and everything in the query that refers to it. */
export function removeTable(state: BuilderState, id: string): BuilderState {
  const remaining = state.tables.filter((t) => t.id !== id);
  const tables = remaining.map((t, index) => {
    // The new first table becomes FROM.
    if (index === 0) return { ...t, join: null };
    if (!t.join) return t;
    return { ...t, join: { ...t.join, on: t.join.on.filter((c) => c.leftTableId !== id) } };
  });
  const removedAggregates = new Set(
    state.aggregates.filter((a) => a.tableId === id).map((a) => a.id),
  );
  const dropCondition = (c: ConditionNode) =>
    usesTable(c.left, id, removedAggregates) || c.rightColumn?.tableId === id;
  // Subqueries linked to the removed table lose that link.
  const unlink = (c: ConditionNode): ConditionNode =>
    c.subquery
      ? {
          ...c,
          subquery: {
            ...c.subquery,
            correlate: c.subquery.correlate.filter((p) => p.outerTableId !== id),
          },
        }
      : c;

  return {
    ...state,
    tables,
    columns: state.columns.filter((c) => c.tableId !== id),
    aggregates: state.aggregates.filter((a) => a.tableId !== id),
    computed: pruneComputed(
      state.computed,
      (ref) => usesTable(ref.kind === 'value' ? null : (ref as OperandRef), id, removedAggregates),
      dropCondition,
    ),
    where: mapConditions(pruneGroup(state.where, dropCondition), unlink),
    having: pruneGroup(state.having, dropCondition),
    groupBy: state.groupBy.filter((g) => g.tableId !== id),
    orderBy: state.orderBy.filter((o) => !usesTable(o.target, id, removedAggregates)),
  };
}

// ───────────────────────────────── Columns ─────────────────────────────────

export const isColumnSelected = (state: BuilderState, tableId: string, column: string): boolean =>
  state.columns.some((c) => c.tableId === tableId && c.column === column);

export function toggleColumn(state: BuilderState, tableId: string, column: string): BuilderState {
  if (isColumnSelected(state, tableId, column)) {
    return {
      ...state,
      columns: state.columns.filter((c) => !(c.tableId === tableId && c.column === column)),
    };
  }
  return { ...state, columns: [...state.columns, { id: newId('c'), tableId, column, alias: '' }] };
}

export function setTableColumns(
  state: BuilderState,
  tableId: string,
  columns: readonly string[],
): BuilderState {
  const kept = state.columns.filter((c) => c.tableId !== tableId || columns.includes(c.column));
  const present = new Set(kept.filter((c) => c.tableId === tableId).map((c) => c.column));
  const added = columns
    .filter((column) => !present.has(column))
    .map((column) => ({ id: newId('c'), tableId, column, alias: '' }));
  return { ...state, columns: [...kept, ...added] };
}

export function move<T>(list: readonly T[], index: number, delta: number): T[] {
  const target = index + delta;
  if (target < 0 || target >= list.length) return [...list];
  const copy = [...list];
  [copy[index], copy[target]] = [copy[target]!, copy[index]!];
  return copy;
}

// ──────────────────────────────── Aggregates ────────────────────────────────

export function addAggregate(state: BuilderState): BuilderState {
  const aggregate: AggregatePick = {
    id: newId('a'),
    fn: 'COUNT',
    tableId: '',
    column: '',
    distinct: false,
    alias: '',
    separator: ',',
  };
  return { ...state, aggregates: [...state.aggregates, aggregate] };
}

export function removeAggregate(state: BuilderState, id: string): BuilderState {
  const refersTo = (ref: OperandRef | ArgRef | null) =>
    ref?.kind === 'aggregate' && ref.aggregateId === id;
  return {
    ...state,
    aggregates: state.aggregates.filter((a) => a.id !== id),
    computed: pruneComputed(state.computed, refersTo, (c) => refersTo(c.left)),
    having: pruneGroup(state.having, (c) => refersTo(c.left)),
    orderBy: state.orderBy.filter((o) => !refersTo(o.target)),
  };
}

/** Selected plain columns that are not grouped — invalid alongside aggregates in strict SQL mode. */
export function ungroupedColumns(state: BuilderState): ColumnPick[] {
  if (state.aggregates.length === 0 && state.groupBy.length === 0) return [];
  return state.columns.filter(
    (c) => !state.groupBy.some((g) => g.tableId === c.tableId && g.column === c.column),
  );
}

export function groupBySelectedColumns(state: BuilderState): BuilderState {
  const additions = ungroupedColumns(state).map(({ tableId, column }) => ({ tableId, column }));
  return { ...state, groupBy: [...state.groupBy, ...additions] };
}

// ──────────────────────────────── Conditions ────────────────────────────────

export function newCondition(): ConditionNode {
  return {
    kind: 'condition',
    id: newId('w'),
    left: null,
    operator: 'eq',
    rightKind: 'value',
    value: '',
    value2: '',
    values: [],
    rightColumn: null,
    subquery: null,
    jsonPath: '',
  };
}

function mapGroups(group: GroupNode, fn: (g: GroupNode) => GroupNode): GroupNode {
  const mapped = fn(group);
  return {
    ...mapped,
    items: mapped.items.map((item) => (item.kind === 'group' ? mapGroups(item, fn) : item)),
  };
}

export function addToGroup(
  root: GroupNode,
  groupId: string,
  node: ConditionNode | GroupNode,
): GroupNode {
  return mapGroups(root, (g) => (g.id === groupId ? { ...g, items: [...g.items, node] } : g));
}

export const addCondition = (root: GroupNode, groupId: string) =>
  addToGroup(root, groupId, newCondition());

/** A new nested group starts with one empty condition and the opposite operator of its parent. */
export function addGroup(root: GroupNode, groupId: string): GroupNode {
  return mapGroups(root, (g) =>
    g.id === groupId
      ? {
          ...g,
          items: [
            ...g.items,
            {
              kind: 'group',
              id: newId('g'),
              op: g.op === 'and' ? 'or' : 'and',
              items: [newCondition()],
            },
          ],
        }
      : g,
  );
}

export function updateGroup(
  root: GroupNode,
  groupId: string,
  patch: Partial<Pick<GroupNode, 'op'>>,
): GroupNode {
  return mapGroups(root, (g) => (g.id === groupId ? { ...g, ...patch } : g));
}

export function updateCondition(
  root: GroupNode,
  id: string,
  patch: Partial<ConditionNode>,
): GroupNode {
  return mapGroups(root, (g) => ({
    ...g,
    items: g.items.map((item) =>
      item.kind === 'condition' && item.id === id ? { ...item, ...patch } : item,
    ),
  }));
}

export function removeNode(root: GroupNode, id: string): GroupNode {
  return mapGroups(root, (g) => ({ ...g, items: g.items.filter((item) => item.id !== id) }));
}

export function countConditions(group: GroupNode): number {
  return group.items.reduce(
    (n, item) => n + (item.kind === 'group' ? countConditions(item) : 1),
    0,
  );
}

// ─────────────────────────────── Computed columns ───────────────────────────────

export const COMPUTED_KIND_LABEL: Record<ComputedKind, string> = {
  function: 'Function',
  arithmetic: 'Arithmetic (+ − × ÷)',
  case: 'CASE (if / then / else)',
  json: 'JSON value',
  window: 'Window function',
  cast: 'Convert type (CAST)',
};

export const newSlot = (ref: ArgRef | null = null): ArgSlot => ({ id: newId('s'), ref });

export const newBranch = (): CaseBranch => ({
  id: newId('b'),
  when: { kind: 'group', id: newId('g'), op: 'and', items: [newCondition()] },
  then: null,
});

/** A function call; arguments that still fit are kept and required ones are added. */
export function functionExpr(fn: ScalarFunction, previous: readonly ArgSlot[] = []): ComputedExpr {
  const info = SCALAR_FUNCTION_INFO[fn];
  const args = previous.slice(0, info.maxArgs);
  while (args.length < info.minArgs) args.push(newSlot());
  if (info.formatArg !== undefined && args[info.formatArg]?.ref?.kind !== 'value') {
    args[info.formatArg] = newSlot({ kind: 'value', value: '%Y-%m-%d' });
  }
  return { kind: 'function', fn, args };
}

export function defaultExpr(kind: ComputedKind): ComputedExpr {
  switch (kind) {
    case 'function':
      return functionExpr('CONCAT', [newSlot(), newSlot()]);
    case 'arithmetic':
      return { kind, op: 'add', left: null, right: null };
    case 'cast':
      return { kind, arg: null, as: 'signed', scale: '2' };
    case 'case':
      return { kind, branches: [newBranch()], else: null };
    case 'json':
      return { kind, source: null, path: '$', unquote: true };
    case 'window':
      return { kind, fn: 'ROW_NUMBER', arg: null, offset: '', partitionBy: [], orderBy: [] };
  }
}

function uniqueName(taken: readonly string[], base: string): string {
  const lower = new Set(taken.map((t) => t.toLowerCase()));
  for (let n = 1; ; n++) {
    const candidate = `${base}_${n}`;
    if (!lower.has(candidate)) return candidate;
  }
}

export function addComputed(state: BuilderState, kind: ComputedKind): BuilderState {
  const pick: ComputedPick = {
    id: newId('k'),
    alias: uniqueName(
      state.computed.map((c) => c.alias),
      kind === 'window' ? 'row_number' : kind === 'json' ? 'json_value' : 'computed',
    ),
    expr: defaultExpr(kind),
    output: true,
  };
  return { ...state, computed: [...state.computed, pick] };
}

export function updateComputed(
  state: BuilderState,
  id: string,
  fn: (pick: ComputedPick) => ComputedPick,
): BuilderState {
  return { ...state, computed: state.computed.map((c) => (c.id === id ? fn(c) : c)) };
}

/** Removes a computed column and everything that uses it. */
export function removeComputed(state: BuilderState, id: string): BuilderState {
  const refersTo = (ref: OperandRef | ArgRef | null) =>
    ref?.kind === 'computed' && ref.computedId === id;
  const dropCondition = (c: ConditionNode) => refersTo(c.left);
  return {
    ...state,
    computed: pruneComputed(
      state.computed.filter((c) => c.id !== id),
      refersTo,
      dropCondition,
    ),
    where: pruneGroup(state.where, dropCondition),
    having: pruneGroup(state.having, dropCondition),
    orderBy: state.orderBy.filter((o) => !refersTo(o.target)),
  };
}

export type ComputedClass = 'scalar' | 'aggregate' | 'window';
const CLASS_RANK: Record<ComputedClass, number> = { scalar: 0, aggregate: 1, window: 2 };

/**
 * What a computed column contains, which decides where it may be used: scalar ones
 * anywhere, aggregate ones in HAVING and sorting, window ones only in output and sorting.
 */
export function computedClass(
  state: BuilderState,
  pick: ComputedPick,
  seen: Set<string> = new Set(),
): ComputedClass {
  if (seen.has(pick.id)) return 'scalar';
  seen.add(pick.id);
  if (pick.expr.kind === 'window') return 'window';
  let result: ComputedClass = 'scalar';
  const raise = (c: ComputedClass) => {
    if (CLASS_RANK[c] > CLASS_RANK[result]) result = c;
  };
  const visit = (ref: OperandRef | ArgRef | null) => {
    if (ref?.kind === 'aggregate') raise('aggregate');
    if (ref?.kind === 'computed') {
      const target = state.computed.find((c) => c.id === ref.computedId);
      if (target) raise(computedClass(state, target, seen));
    }
  };
  argsOf(pick.expr).forEach(visit);
  if (pick.expr.kind === 'case') {
    for (const branch of pick.expr.branches) forEachCondition(branch.when, (c) => visit(c.left));
  }
  return result;
}

/** Which computed columns a picker offers: none, or those whose content is allowed there. */
export type ComputedFilter = 'none' | ComputedClass;
const ALLOWED: Record<ComputedFilter, readonly ComputedClass[]> = {
  none: [],
  scalar: ['scalar'],
  aggregate: ['scalar', 'aggregate'],
  window: ['scalar', 'aggregate', 'window'],
};

/** Computed columns usable in a picker: allowed content, and (when `before` is set) listed earlier. */
export function computedChoices(
  state: BuilderState,
  filter: ComputedFilter,
  before?: string,
): ComputedPick[] {
  const end = before ? state.computed.findIndex((c) => c.id === before) : -1;
  const candidates = end >= 0 ? state.computed.slice(0, end) : state.computed;
  return candidates.filter((c) => ALLOWED[filter].includes(computedClass(state, c)));
}

// ───────────────────────────── Nested queries ─────────────────────────────

/** One step from a query into a nested one: a WITH query, a UNION part or a subquery filter. */
export type ScopeStep = { kind: 'cte' | 'union' | 'subquery'; id: string };
export type ScopePath = readonly ScopeStep[];

export function findCondition(group: GroupNode, id: string): ConditionNode | null {
  for (const item of group.items) {
    if (item.kind === 'group') {
      const found = findCondition(item, id);
      if (found) return found;
    } else if (item.id === id) return item;
  }
  return null;
}

function stepInto(state: BuilderState, step: ScopeStep): BuilderState | null {
  if (step.kind === 'cte') return state.ctes.find((c) => c.id === step.id)?.query ?? null;
  if (step.kind === 'union') return state.unions.find((u) => u.id === step.id)?.query ?? null;
  return findCondition(state.where, step.id)?.subquery?.query ?? null;
}

/** The query a path leads to, or null when part of it was removed. */
export function getScope(root: BuilderState, path: ScopePath): BuilderState | null {
  let state: BuilderState | null = root;
  for (const step of path) {
    if (!state) return null;
    state = stepInto(state, step);
  }
  return state;
}

/** States along a path: [root, …, target]. Missing parts end the list early. */
export function scopeChain(root: BuilderState, path: ScopePath): BuilderState[] {
  const chain = [root];
  for (const step of path) {
    const next = stepInto(chain.at(-1)!, step);
    if (!next) break;
    chain.push(next);
  }
  return chain;
}

export function updateSubquery(
  state: BuilderState,
  conditionId: string,
  fn: (node: SubqueryNode) => SubqueryNode,
): BuilderState {
  return {
    ...state,
    where: mapConditions(state.where, (c) => {
      if (c.id !== conditionId || !c.subquery) return c;
      const next = fn(c.subquery);
      // Links to tables the subquery no longer has are dropped.
      const ids = new Set(next.query.tables.map((t) => t.id));
      return {
        ...c,
        subquery: {
          ...next,
          correlate: next.correlate.filter((p) => !p.innerTableId || ids.has(p.innerTableId)),
        },
      };
    }),
  };
}

/** Applies `fn` to the query a path leads to. */
export function updateScope(
  root: BuilderState,
  path: ScopePath,
  fn: (state: BuilderState) => BuilderState,
): BuilderState {
  if (path.length === 0) return fn(root);
  const [step, ...rest] = path as [ScopeStep, ...ScopeStep[]];
  const inner = (q: BuilderState) => updateScope(q, rest, fn);
  if (step.kind === 'cte') {
    return {
      ...root,
      ctes: root.ctes.map((c) => (c.id === step.id ? { ...c, query: inner(c.query) } : c)),
    };
  }
  if (step.kind === 'union') {
    return {
      ...root,
      unions: root.unions.map((u) => (u.id === step.id ? { ...u, query: inner(u.query) } : u)),
    };
  }
  return updateSubquery(root, step.id, (node) => ({ ...node, query: inner(node.query) }));
}

/** Every query in a state: itself, WITH queries, UNION parts and subqueries, depth first. */
export function forEachQuery(state: BuilderState, fn: (q: BuilderState) => void): void {
  fn(state);
  for (const cte of state.ctes) forEachQuery(cte.query, fn);
  for (const part of state.unions) forEachQuery(part.query, fn);
  const visit = (c: ConditionNode) => c.subquery && forEachQuery(c.subquery.query, fn);
  forEachCondition(state.where, visit);
  forEachCondition(state.having, visit);
}

function mapQueries(state: BuilderState, fn: (q: BuilderState) => BuilderState): BuilderState {
  const next = fn(state);
  const sub = (c: ConditionNode): ConditionNode =>
    c.subquery ? { ...c, subquery: { ...c.subquery, query: mapQueries(c.subquery.query, fn) } } : c;
  return {
    ...next,
    ctes: next.ctes.map((c) => ({ ...c, query: mapQueries(c.query, fn) })),
    unions: next.unions.map((u) => ({ ...u, query: mapQueries(u.query, fn) })),
    where: mapConditions(next.where, sub),
    having: mapConditions(next.having, sub),
  };
}

export function setSubqueryOperator(
  c: ConditionNode,
  operator: BuilderOperator,
): Partial<ConditionNode> {
  const patch: Partial<ConditionNode> = { operator };
  if (isSubqueryOperator(operator) && !c.subquery) {
    patch.subquery = { query: emptyState(), correlate: [] };
  }
  return patch;
}

export const newCorrelation = (
  pair: Partial<Omit<CorrelationPair, 'id'>> = {},
): CorrelationPair => ({
  id: newId('l'),
  innerTableId: '',
  innerColumn: '',
  outerTableId: '',
  outerColumn: '',
  ...pair,
});

/** Links offered for a subquery: foreign keys between its tables and the outer query's. */
export function suggestCorrelations(
  outer: readonly TableNode[],
  inner: readonly TableNode[],
  schema: DatabaseSchema,
): { label: string; pairs: Omit<CorrelationPair, 'id'>[] }[] {
  return inner.flatMap((table) =>
    suggestJoins(outer, schema, table.table).map((s) => {
      const outerTable = outer.find((t) => t.id === s.leftTableId)!;
      return {
        label: s.pairs
          .map((p) => `${table.alias}.${p.rightColumn} = ${outerTable.alias}.${p.leftColumn}`)
          .join(' AND '),
        pairs: s.pairs.map((p) => ({
          innerTableId: table.id,
          innerColumn: p.rightColumn,
          outerTableId: s.leftTableId,
          outerColumn: p.leftColumn,
        })),
      };
    }),
  );
}

// ─────────────────────────────── WITH and UNION ───────────────────────────────

export function addCte(state: BuilderState, schema: DatabaseSchema): BuilderState {
  const name = uniqueName(
    [...state.ctes.map((c) => c.name), ...schema.tables.map((t) => t.name)],
    'cte',
  );
  return { ...state, ctes: [...state.ctes, { id: newId('q'), name, query: emptyState() }] };
}

/** Renames a WITH query and every table that reads it. */
export function renameCte(state: BuilderState, id: string, name: string): BuilderState {
  const previous = state.ctes.find((c) => c.id === id)?.name;
  if (previous === undefined) return state;
  const renamed = {
    ...state,
    ctes: state.ctes.map((c) => (c.id === id ? { ...c, name } : c)),
  };
  return mapQueries(renamed, (q) => ({
    ...q,
    tables: q.tables.map((t) => (t.table === previous ? { ...t, table: name } : t)),
  }));
}

/** Removes a WITH query, and the main query's tables that read it. */
export function removeCte(state: BuilderState, id: string): BuilderState {
  const name = state.ctes.find((c) => c.id === id)?.name;
  let next: BuilderState = { ...state, ctes: state.ctes.filter((c) => c.id !== id) };
  for (const table of next.tables.filter((t) => t.table === name))
    next = removeTable(next, table.id);
  return next;
}

export function addUnion(state: BuilderState): BuilderState {
  return {
    ...state,
    unions: [...state.unions, { id: newId('u'), all: true, query: emptyState() }],
  };
}

export function removeUnion(state: BuilderState, id: string): BuilderState {
  return { ...state, unions: state.unions.filter((u) => u.id !== id) };
}

export interface OutputColumn {
  name: string;
  dataType: string;
}

/** Result columns of a query, in order (what a WITH query exposes, what UNION counts). */
export function outputColumns(state: BuilderState, schema: DatabaseSchema): OutputColumn[] {
  const visible = state.computed.filter((c) => c.output);
  if (state.columns.length === 0 && state.aggregates.length === 0 && visible.length === 0) {
    return state.tables.flatMap((t) =>
      (findTable(schema, t.table)?.columns ?? []).map((c) => ({
        name: c.name,
        dataType: c.dataType,
      })),
    );
  }
  const tableOf = new Map(state.tables.map((t) => [t.id, t]));
  const typeOf = (tableId: string, column: string) =>
    findTable(schema, tableOf.get(tableId)?.table ?? '')?.columns.find((c) => c.name === column)
      ?.dataType ?? 'unknown';
  return [
    ...state.columns.map((c) => ({
      name: c.alias.trim() || c.column,
      dataType: typeOf(c.tableId, c.column),
    })),
    ...state.aggregates.map((a) => ({
      name: a.alias.trim() || aggregateLabel(state, a),
      dataType: a.fn === 'COUNT' ? 'bigint' : a.column ? typeOf(a.tableId, a.column) : 'unknown',
    })),
    ...visible.map((c) => ({ name: c.alias.trim(), dataType: 'expression' })),
  ];
}

/** Marks the TableInfo entries that stand for WITH queries. */
export const CTE_TABLE_COMMENT = 'WITH query';

function cteTable(name: string, columns: OutputColumn[]): TableInfo {
  return {
    name,
    type: 'view',
    engine: null,
    rowEstimate: null,
    dataBytes: null,
    indexBytes: null,
    collation: null,
    comment: CTE_TABLE_COMMENT,
    createdAt: null,
    updatedAt: null,
    autoIncrement: null,
    columns: columns.map((c, i): ColumnInfo => ({
      name: c.name,
      position: i + 1,
      dataType: c.dataType,
      columnType: c.dataType,
      nullable: true,
      defaultValue: null,
      isPrimaryKey: false,
      autoIncrement: false,
      generated: false,
      extra: '',
      comment: '',
      charMaxLength: null,
      numericPrecision: null,
      numericScale: null,
    })),
    primaryKey: [],
    indexes: [],
    foreignKeys: [],
    checks: [],
  };
}

export const isCteTable = (table: TableInfo | undefined) =>
  table?.comment === CTE_TABLE_COMMENT && table.engine === null;

/**
 * The schema as a query at `path` sees it: the database's tables plus the WITH
 * queries it may read (all of them, or for a WITH query only the ones before it).
 */
export function scopeSchema(
  schema: DatabaseSchema,
  root: BuilderState,
  path: ScopePath = [],
): DatabaseSchema {
  const first = path[0];
  const limit =
    first?.kind === 'cte'
      ? Math.max(
          0,
          root.ctes.findIndex((c) => c.id === first.id),
        )
      : root.ctes.length;
  let effective = schema;
  for (const cte of root.ctes.slice(0, limit)) {
    if (findTable(schema, cte.name)) continue;
    effective = {
      ...effective,
      tables: [...effective.tables, cteTable(cte.name, outputColumns(cte.query, effective))],
    };
  }
  return effective;
}

// ───────────────────────── Validation and compilation ─────────────────────────

export type BuilderSection = 'tables' | 'columns' | 'filters' | 'aggregates' | 'sort' | 'advanced';

export interface BuilderIssue {
  section: BuilderSection;
  message: string;
}

export type ScopeKind = 'main' | ScopeStep['kind'];

export interface ScopeContext {
  kind: ScopeKind;
  /** Tables of the enclosing queries, innermost last (subqueries only). */
  outer: readonly TableNode[][];
  depth: number;
}

const isValidJson = (text: string) => {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
};

/**
 * Checks that the builder state describes a complete query. Only when this
 * returns no issues is the state sent to the server for compilation.
 */
export function validate(state: BuilderState, schema: DatabaseSchema): BuilderIssue[] {
  return validateScope(
    state,
    scopeSchema(schema, state),
    { kind: 'main', outer: [], depth: 0 },
    schema,
    state,
  );
}

/**
 * Validates one query (the main one or a nested one) against the schema it sees.
 * `baseSchema` and `root` are needed only to check WITH queries of the main query.
 */
export function validateScope(
  state: BuilderState,
  schema: DatabaseSchema,
  ctx: ScopeContext,
  baseSchema: DatabaseSchema = schema,
  root: BuilderState = state,
): BuilderIssue[] {
  const issues: BuilderIssue[] = [];
  const aliases = new Set<string>();
  const outerAliases = new Set(ctx.outer.flat().map((t) => t.alias.toLowerCase()));
  const tableIds = new Set(state.tables.map((t) => t.id));
  const computedIndex = new Map(state.computed.map((c, i) => [c.id, i]));
  const aggregateIds = new Set(state.aggregates.map((a) => a.id));

  for (const table of state.tables) {
    const info = findTable(schema, table.table);
    if (!info) {
      issues.push({
        section: 'tables',
        message: `Table ${table.table} no longer exists in ${schema.database}.`,
      });
      continue;
    }
    if (!TABLE_ALIAS_PATTERN.test(table.alias)) {
      issues.push({
        section: 'tables',
        message: `The alias for ${table.table} may only use letters, digits and underscores.`,
      });
    } else if (aliases.has(table.alias.toLowerCase())) {
      issues.push({
        section: 'tables',
        message: `The alias “${table.alias}” is used by more than one table.`,
      });
    } else if (outerAliases.has(table.alias.toLowerCase())) {
      issues.push({
        section: 'tables',
        message: `The alias “${table.alias}” is already used by the outer query; rename it.`,
      });
    }
    aliases.add(table.alias.toLowerCase());

    if (table.join && table.join.type !== 'cross') {
      const incomplete = table.join.on.some(
        (c) => !c.leftTableId || !c.leftColumn || !c.rightColumn,
      );
      if (table.join.on.length === 0 || incomplete) {
        issues.push({
          section: 'tables',
          message: `Choose the columns that join ${table.alias} to the query.`,
        });
      }
    }
  }

  const nested = (
    query: BuilderState,
    kind: ScopeStep['kind'],
    prefix: string,
    section: BuilderSection,
  ) => {
    if (query.tables.length === 0) {
      issues.push({ section, message: `${prefix}: choose a table.` });
      return;
    }
    const inner = validateScope(query, schema, {
      kind,
      outer: kind === 'subquery' ? [...ctx.outer, state.tables] : [],
      depth: kind === 'subquery' ? ctx.depth + 1 : ctx.depth,
    });
    for (const issue of inner) {
      issues.push({
        section,
        message: `${prefix}: ${issue.message.charAt(0).toLowerCase()}${issue.message.slice(1)}`,
      });
    }
  };

  const operandMissing = (ref: OperandRef | null) =>
    !ref ||
    (ref.kind === 'column' && !tableIds.has(ref.tableId)) ||
    (ref.kind === 'aggregate' && !aggregateIds.has(ref.aggregateId)) ||
    (ref.kind === 'computed' && !computedIndex.has(ref.computedId));

  const conditionProblem = (c: ConditionNode, tree: ConditionTree | 'case'): string | null => {
    const op = c.operator;
    if (!isExistsOperator(op) && operandMissing(c.left)) return 'choose a column';
    if (c.left?.kind === 'computed' && tree !== 'having') {
      const pick = state.computed.find(
        (p) => p.id === (c.left as { computedId: string }).computedId,
      )!;
      const kind = computedClass(state, pick);
      if (kind === 'window') {
        return `${pick.alias || 'a computed column'} uses a window function, which cannot be filtered on (put the query in a WITH query and filter that)`;
      }
      if (kind === 'aggregate' && tree === 'where') {
        return `${pick.alias || 'a computed column'} uses an aggregate, so filter on it under Summarize → Filter groups`;
      }
    }
    if (isSubqueryOperator(op)) {
      if (tree !== 'where') return 'subqueries can only be used in row filters';
      if (!c.subquery || c.subquery.query.tables.length === 0)
        return 'choose the subquery’s table (Edit subquery)';
      if (ctx.depth + 1 > QUERY_MAX_SUBQUERY_DEPTH) return 'subqueries are nested too deeply';
      if (
        c.subquery.correlate.some(
          (p) => !p.innerTableId || !p.innerColumn || !p.outerTableId || !p.outerColumn,
        )
      ) {
        return 'complete the subquery’s link to the outer query';
      }
      if (op === 'inSubquery' || op === 'notInSubquery') {
        const count = outputColumns(c.subquery.query, schema).length;
        if (count !== 1) {
          return `the IN subquery must return exactly one column; it returns ${count} (pick one in its Columns step)`;
        }
      }
      return null;
    }
    if (isJsonOperator(op)) {
      if (c.value.trim() === '' || !isValidJson(c.value)) {
        return 'enter the JSON to look for, such as "dark", 42, true or ["a"]';
      }
      if (c.jsonPath.trim() !== '' && !JSON_EXACT_PATH_PATTERN.test(c.jsonPath.trim())) {
        return 'enter a JSON path without wildcards, such as $.a.b, or leave it empty';
      }
      return null;
    }
    if (isNullOperator(op)) return null;
    if (isListOperator(op)) return c.values.length === 0 ? 'add at least one value' : null;
    if (isRangeOperator(op)) return c.value === '' || c.value2 === '' ? 'enter both values' : null;
    if (isComparisonOperator(op) && c.rightKind === 'column') {
      return c.rightColumn ? null : 'choose the column to compare with';
    }
    if (isPatternOperator(op) && c.value === '') return 'enter a pattern';
    return null;
  };

  const groupProblems = (
    group: GroupNode,
    label: string,
    section: BuilderSection,
    tree: ConditionTree | 'case',
  ) => {
    forEachCondition(group, (c) => {
      const problem = conditionProblem(c, tree);
      if (problem) issues.push({ section, message: `${label}: ${problem}.` });
      else if (tree === 'where' && c.subquery && isSubqueryOperator(c.operator)) {
        nested(
          c.subquery.query,
          'subquery',
          `${label} (${ADVANCED_OPERATOR_LABEL[c.operator]} subquery)`,
          section,
        );
      }
    });
  };

  groupProblems(state.where, 'Filter', 'filters', 'where');
  groupProblems(state.having, 'Group filter', 'aggregates', 'having');

  for (const aggregate of state.aggregates) {
    if (!aggregate.column && (aggregate.fn !== 'COUNT' || aggregate.distinct)) {
      const name = aggregate.fn === 'COUNT' ? 'COUNT DISTINCT' : aggregate.fn;
      issues.push({ section: 'aggregates', message: `${name} needs a column.` });
    }
    if (aggregate.fn === 'GROUP_CONCAT' && /['"\\]/.test(aggregate.separator)) {
      issues.push({
        section: 'aggregates',
        message: 'The GROUP_CONCAT separator cannot contain quotes or backslashes.',
      });
    }
  }

  // Computed columns.
  const names = new Set<string>();
  state.computed.forEach((pick, index) => {
    const label = `Computed column ${pick.alias.trim() ? `“${pick.alias.trim()}”` : index + 1}`;
    const add = (problem: string) =>
      issues.push({ section: 'advanced', message: `${label}: ${problem}.` });
    const alias = pick.alias.trim();
    if (!alias) add('give it a name');
    else if (names.has(alias.toLowerCase())) add('another computed column has the same name');
    names.add(alias.toLowerCase());

    const argProblem = (ref: ArgRef | null, what: string): string | null => {
      if (!ref) return `choose ${what}`;
      if (ref.kind === 'column' && !tableIds.has(ref.tableId)) return `choose ${what}`;
      if (ref.kind === 'aggregate' && !aggregateIds.has(ref.aggregateId)) return `choose ${what}`;
      if (ref.kind === 'computed') {
        const at = computedIndex.get(ref.computedId);
        if (at === undefined) return `choose ${what}`;
        if (at >= index) return 'it can only use computed columns listed above it';
      }
      return null;
    };
    const check = (ref: ArgRef | null, what: string) => {
      const problem = argProblem(ref, what);
      if (problem) add(problem);
    };

    const e = pick.expr;
    switch (e.kind) {
      case 'function': {
        const info = SCALAR_FUNCTION_INFO[e.fn];
        if (e.args.length < info.minArgs) add(`${e.fn} needs at least ${info.minArgs} arguments`);
        e.args.forEach((slot, i) => {
          if (i === info.formatArg) {
            const format = slot.ref?.kind === 'value' ? slot.ref.value : '';
            if (
              !format ||
              format.length > DATE_FORMAT_MAX_LENGTH ||
              !DATE_FORMAT_PATTERN.test(format)
            ) {
              add('choose a date format such as %Y-%m-%d (no quotes or backslashes)');
            }
            return;
          }
          check(
            slot.ref,
            `${info.args[Math.min(i, info.args.length - 1)] ?? 'argument'} (argument ${i + 1} of ${e.fn})`,
          );
        });
        break;
      }
      case 'arithmetic':
        check(e.left, 'the left operand');
        check(e.right, 'the right operand');
        break;
      case 'cast': {
        check(e.arg, 'the value to convert');
        const scale = Number(e.scale);
        if (
          e.as === 'decimal' &&
          (e.scale.trim() === '' || !Number.isInteger(scale) || scale < 0 || scale > CAST_MAX_SCALE)
        ) {
          add(`decimal places must be a whole number from 0 to ${CAST_MAX_SCALE}`);
        }
        break;
      }
      case 'case':
        if (e.branches.length === 0) add('add at least one WHEN');
        e.branches.forEach((branch, i) => {
          if (countConditions(branch.when) === 0) add(`add a condition to WHEN ${i + 1}`);
          groupProblems(branch.when, `${label}, WHEN ${i + 1}`, 'advanced', 'case');
          check(branch.then, `the THEN result of WHEN ${i + 1}`);
        });
        if (e.else) check(e.else, 'the ELSE result');
        break;
      case 'json':
        if (!e.source || !tableIds.has(e.source.tableId)) add('choose the JSON column');
        if (!JSON_PATH_PATTERN.test(e.path.trim()))
          add('enter a JSON path such as $.a.b or $.items[0]');
        break;
      case 'window': {
        const ranking = RANKING_WINDOW_FUNCTIONS.includes(e.fn);
        if (!ranking && e.fn !== 'COUNT') check(e.arg, `the value for ${e.fn}`);
        else if (e.arg) check(e.arg, `the value for ${e.fn}`);
        if (OFFSET_WINDOW_FUNCTIONS.includes(e.fn) && e.offset.trim() !== '') {
          const n = Number(e.offset);
          if (!Number.isInteger(n) || n < 1 || n > WINDOW_MAX_OFFSET) {
            add(`the row offset must be a whole number from 1 to ${WINDOW_MAX_OFFSET}`);
          }
        }
        e.partitionBy.forEach((slot) => check(slot.ref, 'each PARTITION BY column'));
        e.orderBy.forEach((o) => check(o.target, 'each ORDER BY column of the window'));
        if (ranking && e.orderBy.length === 0) add(`${e.fn} needs an ORDER BY to rank rows`);
        for (const ref of argsOf(e)) {
          if (ref.kind === 'computed') {
            const target = state.computed.find((c) => c.id === ref.computedId);
            if (target && computedClass(state, target) === 'window') {
              add('a window function cannot use another window function');
            }
          }
        }
        break;
      }
    }
  });

  if (ctx.kind === 'main') {
    // WITH queries.
    const cteNames = new Set<string>();
    root.ctes.forEach((cte, index) => {
      const prefix = `WITH query ${cte.name ? `“${cte.name}”` : index + 1}`;
      if (!TABLE_ALIAS_PATTERN.test(cte.name)) {
        issues.push({
          section: 'advanced',
          message: `${prefix}: its name may only use letters, digits and underscores.`,
        });
      } else if (cteNames.has(cte.name.toLowerCase())) {
        issues.push({
          section: 'advanced',
          message: `${prefix}: another WITH query has the same name.`,
        });
      } else if (baseSchema.tables.some((t) => t.name.toLowerCase() === cte.name.toLowerCase())) {
        issues.push({
          section: 'advanced',
          message: `${prefix}: a table with this name already exists; rename it.`,
        });
      }
      cteNames.add(cte.name.toLowerCase());
      const cteSchema = scopeSchema(baseSchema, root, [{ kind: 'cte', id: cte.id }]);
      if (cte.query.tables.length === 0) {
        issues.push({ section: 'advanced', message: `${prefix}: choose a table.` });
        return;
      }
      for (const issue of validateScope(cte.query, cteSchema, {
        kind: 'cte',
        outer: [],
        depth: 0,
      })) {
        issues.push({
          section: 'advanced',
          message: `${prefix}: ${issue.message.charAt(0).toLowerCase()}${issue.message.slice(1)}`,
        });
      }
      const seen = new Set<string>();
      for (const a of cte.query.aggregates) {
        if (!a.alias.trim()) {
          issues.push({
            section: 'advanced',
            message: `${prefix}: name the aggregate ${aggregateLabel(cte.query, a)} so the main query can use it.`,
          });
        }
      }
      for (const column of outputColumns(cte.query, cteSchema)) {
        if (seen.has(column.name.toLowerCase())) {
          issues.push({
            section: 'advanced',
            message: `${prefix}: two columns are named “${column.name}”; rename one in its Columns step.`,
          });
        }
        seen.add(column.name.toLowerCase());
      }
    });
    if (root.ctes.length > QUERY_MAX_CTES) {
      issues.push({ section: 'advanced', message: `Use at most ${QUERY_MAX_CTES} WITH queries.` });
    }

    // UNION parts.
    const mainCount = outputColumns(state, schema).length;
    state.unions.forEach((part, index) => {
      const prefix = `UNION query ${index + 2}`;
      if (part.query.tables.length === 0) {
        issues.push({ section: 'advanced', message: `${prefix}: choose a table.` });
        return;
      }
      nested(part.query, 'union', prefix, 'advanced');
      const count = outputColumns(part.query, schema).length;
      if (count !== mainCount) {
        issues.push({
          section: 'advanced',
          message: `${prefix} returns ${count} column${count === 1 ? '' : 's'} but the main query returns ${mainCount}. Every part of a UNION must return the same number of columns.`,
        });
      }
    });
    if (state.unions.length > QUERY_MAX_UNION_PARTS) {
      issues.push({
        section: 'advanced',
        message: `Combine at most ${QUERY_MAX_UNION_PARTS + 1} queries with UNION.`,
      });
    }
    if (
      state.unions.length > 0 &&
      state.orderBy.some((o) => o.target && unionSortName(state, o.target) === null)
    ) {
      issues.push({
        section: 'sort',
        message: 'With UNION, sort only by columns the main query outputs.',
      });
    }

    if (state.orderBy.some((o) => !o.target)) {
      issues.push({ section: 'sort', message: 'Choose what to sort by.' });
    }
    const limit = Number(state.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > QUERY_MAX_LIMIT) {
      issues.push({
        section: 'sort',
        message: `Limit must be a whole number from 1 to ${QUERY_MAX_LIMIT}.`,
      });
    }
    const offset = Number(state.offset);
    if (state.offset.trim() === '' || !Number.isInteger(offset) || offset < 0) {
      issues.push({ section: 'sort', message: 'Offset must be zero or a positive whole number.' });
    }
  }
  return issues;
}

/** The output column a sort key names in a UNION, or null when the main query does not output it. */
export function unionSortName(state: BuilderState, target: OperandRef): string | null {
  if (target.kind === 'computed') {
    const pick = state.computed.find((c) => c.id === target.computedId);
    return pick?.output && pick.alias.trim() ? pick.alias.trim() : null;
  }
  if (target.kind === 'aggregate') {
    const a = state.aggregates.find((x) => x.id === target.aggregateId);
    return a ? a.alias.trim() || aggregateLabel(state, a) : null;
  }
  const outputsAll =
    state.columns.length === 0 &&
    state.aggregates.length === 0 &&
    !state.computed.some((c) => c.output);
  if (outputsAll) return target.column;
  const pick = state.columns.find(
    (c) => c.tableId === target.tableId && c.column === target.column,
  );
  return pick ? pick.alias.trim() || pick.column : null;
}

/** Table id → alias for every query in the state (ids are unique across them). */
function collectAliases(root: BuilderState): Map<string, string> {
  const aliasOf = new Map<string, string>();
  forEachQuery(root, (q) => q.tables.forEach((t) => aliasOf.set(t.id, t.alias)));
  return aliasOf;
}

const toCore = (state: BuilderState, aliasOf: Map<string, string>): SelectCore =>
  buildCore(state, aliasOf).core;

/**
 * One SELECT of the state, without ORDER BY/LIMIT, and how its operands are written.
 * Tolerates incomplete state (unset parts become empty references the server rejects).
 */
function buildCore(
  state: BuilderState,
  aliasOf: Map<string, string>,
): { core: SelectCore; operand: (o: OperandRef | null) => Operand } {
  const ref = (tableId: string, column: string): ColumnRef => ({
    table: aliasOf.get(tableId) ?? '',
    column,
  });

  const aggregateExpr = (a: AggregatePick): AggregateExpr => ({
    fn: a.fn,
    column: a.column ? ref(a.tableId, a.column) : null,
    distinct: a.distinct,
    ...(a.fn === 'GROUP_CONCAT' ? { separator: a.separator } : {}),
  });
  const aggregateById = new Map(state.aggregates.map((a) => [a.id, a]));
  const computedById = new Map(state.computed.map((c) => [c.id, c]));
  const empty: Expr = { kind: 'value', value: '' };

  const argExpr = (arg: ArgRef | null, seen: ReadonlySet<string>): Expr => {
    if (!arg) return empty;
    switch (arg.kind) {
      case 'column':
        return { kind: 'column', column: ref(arg.tableId, arg.column) };
      case 'value':
        return { kind: 'value', value: arg.value };
      case 'aggregate': {
        const a = aggregateById.get(arg.aggregateId);
        return a ? { kind: 'aggregate', aggregate: aggregateExpr(a) } : empty;
      }
      case 'computed': {
        const pick = computedById.get(arg.computedId);
        return pick && !seen.has(pick.id) ? computedExpr(pick, seen) : empty;
      }
    }
  };

  /** Computed columns are inlined where they are used: SQL cannot refer to a SELECT alias there. */
  const computedExpr = (pick: ComputedPick, outerSeen: ReadonlySet<string> = new Set()): Expr => {
    const seen = new Set([...outerSeen, pick.id]);
    const arg = (a: ArgRef | null) => argExpr(a, seen);
    const e = pick.expr;
    switch (e.kind) {
      case 'function':
        return { kind: 'function', fn: e.fn, args: e.args.map((slot) => arg(slot.ref)) };
      case 'arithmetic':
        return { kind: 'arithmetic', op: e.op, left: arg(e.left), right: arg(e.right) };
      case 'cast':
        return {
          kind: 'cast',
          expr: arg(e.arg),
          as: e.as,
          ...(e.as === 'decimal' ? { scale: Number(e.scale) } : {}),
        };
      case 'case':
        return {
          kind: 'case',
          branches: e.branches.map((b) => ({ when: group(b.when), then: arg(b.then) })),
          ...(e.else ? { else: arg(e.else) } : {}),
        };
      case 'json':
        return {
          kind: 'json',
          column: ref(e.source?.tableId ?? '', e.source?.column ?? ''),
          path: e.path.trim(),
          unquote: e.unquote,
        };
      case 'window': {
        const takesArg = !RANKING_WINDOW_FUNCTIONS.includes(e.fn) && (e.fn !== 'COUNT' || e.arg);
        return {
          kind: 'window',
          fn: e.fn,
          ...(takesArg ? { arg: arg(e.arg) } : {}),
          ...(OFFSET_WINDOW_FUNCTIONS.includes(e.fn) && e.offset.trim() !== ''
            ? { offset: Number(e.offset) }
            : {}),
          partitionBy: e.partitionBy.map((slot) => arg(slot.ref)),
          orderBy: e.orderBy.map((o) => ({ expr: arg(o.target), direction: o.direction })),
        };
      }
    }
  };

  const operand = (o: OperandRef | null): Operand => {
    if (!o) return { kind: 'column', column: { table: '', column: '' } };
    if (o.kind === 'column') return { kind: 'column', column: ref(o.tableId, o.column) };
    if (o.kind === 'computed') {
      const pick = computedById.get(o.computedId);
      return { kind: 'expression', expr: pick ? computedExpr(pick) : empty };
    }
    const a = aggregateById.get(o.aggregateId);
    return a
      ? { kind: 'aggregate', aggregate: aggregateExpr(a) }
      : { kind: 'column', column: { table: '', column: '' } };
  };

  const subquery = (node: SubqueryNode): SubquerySpec => ({
    ...toCore(node.query, aliasOf),
    ...(node.correlate.length > 0
      ? {
          correlate: node.correlate.map((p) => ({
            inner: ref(p.innerTableId, p.innerColumn),
            outer: ref(p.outerTableId, p.outerColumn),
          })),
        }
      : {}),
  });

  const condition = (c: ConditionNode): ConditionItem => {
    const op = c.operator;
    if (isExistsOperator(op)) {
      return {
        kind: 'exists',
        not: op === 'notExists',
        subquery: subquery(c.subquery ?? { query: emptyState(), correlate: [] }),
      };
    }
    if (isJsonOperator(op)) {
      return {
        kind: 'jsonContains',
        left: operand(c.left),
        candidate: c.value,
        ...(c.jsonPath.trim() ? { path: c.jsonPath.trim() } : {}),
        not: op === 'notJsonContains',
      };
    }
    const base = { kind: 'condition' as const, left: operand(c.left) };
    if (op === 'inSubquery' || op === 'notInSubquery') {
      return {
        ...base,
        operator: op === 'inSubquery' ? 'in' : 'notIn',
        subquery: subquery(c.subquery ?? { query: emptyState(), correlate: [] }),
      };
    }
    const plain = { ...base, operator: op };
    if (isNullOperator(op)) return plain;
    if (isListOperator(op)) return { ...plain, values: c.values };
    if (isRangeOperator(op)) return { ...plain, range: [c.value, c.value2] };
    if (isComparisonOperator(op) && c.rightKind === 'column' && c.rightColumn) {
      return {
        ...plain,
        right: { kind: 'column', column: ref(c.rightColumn.tableId, c.rightColumn.column) },
      };
    }
    return { ...plain, right: { kind: 'value', value: c.value } };
  };

  const group = (g: GroupNode): ConditionGroup => ({
    kind: 'group',
    op: g.op,
    items: g.items.map((item) => (item.kind === 'group' ? group(item) : condition(item))),
  });

  const [from, ...joined] = state.tables;
  const select: SelectItem[] = [
    ...state.columns.map((c) => ({
      kind: 'column' as const,
      column: ref(c.tableId, c.column),
      ...(c.alias.trim() ? { alias: c.alias.trim() } : {}),
    })),
    ...state.aggregates.map((a) => ({
      kind: 'aggregate' as const,
      aggregate: aggregateExpr(a),
      ...(a.alias.trim() ? { alias: a.alias.trim() } : {}),
    })),
    ...state.computed
      .filter((c) => c.output)
      .map((c) => ({ kind: 'expression' as const, expr: computedExpr(c), alias: c.alias.trim() })),
  ];
  const core: SelectCore = {
    distinct: state.distinct,
    from: { table: from?.table ?? '', alias: from?.alias ?? '' },
    joins: joined.map((t) => ({
      type: t.join?.type ?? 'inner',
      table: t.table,
      alias: t.alias,
      on: (t.join?.on ?? []).map((c) => ({
        left: ref(c.leftTableId, c.leftColumn),
        operator: c.operator,
        right: { table: t.alias, column: c.rightColumn },
      })),
    })),
    select,
    where: countConditions(state.where) > 0 ? group(state.where) : null,
    groupBy: state.groupBy.map((g) => ref(g.tableId, g.column)),
    having: countConditions(state.having) > 0 ? group(state.having) : null,
  };
  return { core, operand };
}

/** Converts a validated builder state to the wire format. Call only when `validate` reports no issues. */
export function toSpec(state: BuilderState): QuerySpec {
  const aliasOf = collectAliases(state);
  const { core, operand } = buildCore(state, aliasOf);
  const unions = state.unions.length > 0;

  const sortKey = (target: OperandRef | null): Operand => {
    if (target && unions) return { kind: 'output', name: unionSortName(state, target) ?? '' };
    if (target?.kind === 'computed') {
      // A shown computed column is sorted by its name (valid with DISTINCT, and reads better).
      const pick = state.computed.find((c) => c.id === target.computedId);
      if (pick?.output && pick.alias.trim()) return { kind: 'output', name: pick.alias.trim() };
    }
    return operand(target);
  };

  return {
    ...core,
    orderBy: state.orderBy.map((o) => ({ expr: sortKey(o.target), direction: o.direction })),
    limit: Number(state.limit),
    offset: Number(state.offset),
    ...(state.ctes.length > 0
      ? { with: state.ctes.map((c) => ({ name: c.name, query: toCore(c.query, aliasOf) })) }
      : {}),
    ...(unions
      ? { union: state.unions.map((u) => ({ all: u.all, query: toCore(u.query, aliasOf) })) }
      : {}),
    ...(state.cql ? { cql: toCqlOptions(state) } : {}),
  };
}

// ───────────────────────────── Display helpers ─────────────────────────────

export function aggregateLabel(state: BuilderState, a: AggregatePick): string {
  const alias = state.tables.find((t) => t.id === a.tableId)?.alias;
  const target = a.column ? `${alias}.${a.column}` : '*';
  return `${a.fn}(${a.distinct ? 'DISTINCT ' : ''}${target})`;
}

/** Encodes an operand as a `<select>` value. U+0001 cannot occur in ids or column names. */
const SEP = '\u0001';
export function encodeOperand(
  ref: OperandRef | { tableId: string; column: string } | null,
): string {
  if (!ref) return '';
  if ('kind' in ref && ref.kind === 'aggregate') return `a${SEP}${ref.aggregateId}`;
  if ('kind' in ref && ref.kind === 'computed') return `k${SEP}${ref.computedId}`;
  return `c${SEP}${ref.tableId}${SEP}${ref.column}`;
}

export function decodeOperand(value: string): OperandRef | null {
  const [kind, first, second] = value.split(SEP);
  if (kind === 'a' && first) return { kind: 'aggregate', aggregateId: first };
  if (kind === 'k' && first) return { kind: 'computed', computedId: first };
  if (kind === 'c' && first && second !== undefined)
    return { kind: 'column', tableId: first, column: second };
  return null;
}

/** `<select>` value meaning “a typed value” in an argument picker. */
export const VALUE_OPTION = `v${SEP}`;

export function encodeArg(ref: ArgRef | null): string {
  if (!ref) return '';
  if (ref.kind === 'value') return VALUE_OPTION;
  return encodeOperand(ref);
}

/** Decodes an argument choice; choosing “value” keeps a value already typed. */
export function decodeArg(value: string, previous: ArgRef | null): ArgRef | null {
  if (value === VALUE_OPTION) {
    return previous?.kind === 'value' ? previous : { kind: 'value', value: '' };
  }
  return decodeOperand(value);
}

/** How a computed column reads in pickers, e.g. `full_name`. */
export const computedLabel = (pick: ComputedPick) => pick.alias.trim() || '(unnamed)';
