import {
  AGGREGATE_FUNCTIONS,
  ARITHMETIC_OPERATORS,
  CAST_TYPES,
  COMPARISON_OPERATORS,
  CONDITION_OPERATORS,
  JOIN_TYPES,
  QUERY_DEFAULT_LIMIT,
  SCALAR_FUNCTIONS,
  WINDOW_FUNCTIONS,
} from '@jarvis/shared';
import {
  BUILDER_STATE_VERSION,
  JSON_OPERATORS,
  SUBQUERY_OPERATORS,
  newId,
  reserveIds,
  type AggregatePick,
  type ArgRef,
  type ArgSlot,
  type BuilderOperator,
  type BuilderState,
  type CaseBranch,
  type ColumnPick,
  type ComputedExpr,
  type ComputedPick,
  type ConditionNode,
  type CorrelationPair,
  type CteNode,
  type GroupNode,
  type JoinOn,
  type OperandRef,
  type SortPick,
  type TableNode,
  type UnionNode,
} from './model';
import { normalizeCql } from './cql-model';

/*
 * Reading a builder state that was stored (saved queries, history) and may come
 * from an older version of JARVIS, or be partial or damaged. Missing fields get
 * their defaults, unknown values are dropped, and the result is always a state
 * the builder can edit. Nothing here throws.
 */

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown, fallback = ''): string =>
  typeof v === 'string' ? v : typeof v === 'number' ? String(v) : fallback;
const bool = (v: unknown, fallback = false): boolean => (typeof v === 'boolean' ? v : fallback);
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const oneOf = <T extends string>(options: readonly T[], v: unknown, fallback: T): T =>
  typeof v === 'string' && (options as readonly string[]).includes(v) ? (v as T) : fallback;
const id = (v: unknown, prefix: string) => (typeof v === 'string' && v !== '' ? v : newId(prefix));
const objects = <T>(v: unknown, fn: (o: Obj) => T | null): T[] =>
  list(v).flatMap((item) => {
    if (!isObj(item)) return [];
    const out = fn(item);
    return out === null ? [] : [out];
  });

const OPERATORS: readonly BuilderOperator[] = [
  ...CONDITION_OPERATORS,
  ...SUBQUERY_OPERATORS,
  ...JSON_OPERATORS,
];

function columnRef(v: unknown): { tableId: string; column: string } | null {
  return isObj(v) && typeof v.tableId === 'string' && typeof v.column === 'string'
    ? { tableId: v.tableId, column: v.column }
    : null;
}

function operandRef(v: unknown): OperandRef | null {
  if (!isObj(v)) return null;
  if (v.kind === 'column') {
    const ref = columnRef(v);
    return ref ? { kind: 'column', ...ref } : null;
  }
  if (v.kind === 'aggregate' && typeof v.aggregateId === 'string') {
    return { kind: 'aggregate', aggregateId: v.aggregateId };
  }
  if (v.kind === 'computed' && typeof v.computedId === 'string') {
    return { kind: 'computed', computedId: v.computedId };
  }
  return null;
}

function argRef(v: unknown): ArgRef | null {
  if (isObj(v) && v.kind === 'value') return { kind: 'value', value: str(v.value) };
  return operandRef(v);
}

const slots = (v: unknown): ArgSlot[] =>
  objects(v, (o) => ({ id: id(o.id, 's'), ref: argRef(o.ref) }));

function condition(o: Obj): ConditionNode {
  const subquery = isObj(o.subquery)
    ? {
        query: state(o.subquery.query),
        correlate: objects(o.subquery.correlate, (p): CorrelationPair => ({
          id: id(p.id, 'l'),
          innerTableId: str(p.innerTableId),
          innerColumn: str(p.innerColumn),
          outerTableId: str(p.outerTableId),
          outerColumn: str(p.outerColumn),
        })),
      }
    : null;
  return {
    kind: 'condition',
    id: id(o.id, 'w'),
    left: operandRef(o.left),
    operator: oneOf(OPERATORS, o.operator, 'eq'),
    rightKind: o.rightKind === 'column' ? 'column' : 'value',
    value: str(o.value),
    value2: str(o.value2),
    values: list(o.values).flatMap((v) =>
      typeof v === 'string' || typeof v === 'number' ? [String(v)] : [],
    ),
    rightColumn: columnRef(o.rightColumn),
    subquery,
    jsonPath: str(o.jsonPath),
  };
}

function group(v: unknown): GroupNode {
  const o = isObj(v) ? v : {};
  return {
    kind: 'group',
    id: id(o.id, 'g'),
    op: o.op === 'or' ? 'or' : 'and',
    items: objects(o.items, (item) => (item.kind === 'group' ? group(item) : condition(item))),
  };
}

function computedExpr(v: unknown): ComputedExpr | null {
  if (!isObj(v)) return null;
  switch (v.kind) {
    case 'function':
      return { kind: 'function', fn: oneOf(SCALAR_FUNCTIONS, v.fn, 'CONCAT'), args: slots(v.args) };
    case 'arithmetic':
      return {
        kind: 'arithmetic',
        op: oneOf(ARITHMETIC_OPERATORS, v.op, 'add'),
        left: argRef(v.left),
        right: argRef(v.right),
      };
    case 'cast':
      return {
        kind: 'cast',
        arg: argRef(v.arg),
        as: oneOf(CAST_TYPES, v.as, 'signed'),
        scale: str(v.scale, '2'),
      };
    case 'case':
      return {
        kind: 'case',
        branches: objects(v.branches, (b): CaseBranch => ({
          id: id(b.id, 'b'),
          when: group(b.when),
          then: argRef(b.then),
        })),
        else: argRef(v.else),
      };
    case 'json':
      return {
        kind: 'json',
        source: columnRef(v.source),
        path: str(v.path, '$'),
        unquote: bool(v.unquote, true),
      };
    case 'window':
      return {
        kind: 'window',
        fn: oneOf(WINDOW_FUNCTIONS, v.fn, 'ROW_NUMBER'),
        arg: argRef(v.arg),
        offset: str(v.offset),
        partitionBy: slots(v.partitionBy),
        orderBy: objects(v.orderBy, (s) => ({
          id: id(s.id, 'o'),
          target: argRef(s.target),
          direction: s.direction === 'desc' ? ('desc' as const) : ('asc' as const),
        })),
      };
    default:
      return null;
  }
}

function state(v: unknown): BuilderState {
  const o = isObj(v) ? v : {};
  const tables = objects(o.tables, (t): TableNode | null => {
    if (typeof t.table !== 'string' || t.table === '') return null;
    const join = isObj(t.join)
      ? {
          type: oneOf(JOIN_TYPES, t.join.type, 'inner'),
          on: objects(t.join.on, (c): JoinOn => ({
            id: id(c.id, 'on'),
            leftTableId: str(c.leftTableId),
            leftColumn: str(c.leftColumn),
            operator: oneOf(COMPARISON_OPERATORS, c.operator, 'eq'),
            rightColumn: str(c.rightColumn),
          })),
        }
      : null;
    return { id: id(t.id, 't'), table: t.table, alias: str(t.alias, t.table), join };
  });
  // The first table is FROM; any other must be joined.
  tables.forEach((t, i) => {
    if (i === 0) t.join = null;
    else if (!t.join) t.join = { type: 'cross', on: [] };
  });

  return {
    version: BUILDER_STATE_VERSION,
    tables,
    distinct: bool(o.distinct),
    columns: objects(o.columns, (c): ColumnPick | null =>
      typeof c.tableId === 'string' && typeof c.column === 'string'
        ? { id: id(c.id, 'c'), tableId: c.tableId, column: c.column, alias: str(c.alias) }
        : null,
    ),
    aggregates: objects(o.aggregates, (a): AggregatePick => ({
      id: id(a.id, 'a'),
      fn: oneOf(AGGREGATE_FUNCTIONS, a.fn, 'COUNT'),
      tableId: str(a.tableId),
      column: str(a.column),
      distinct: bool(a.distinct),
      alias: str(a.alias),
      separator: str(a.separator, ','),
    })),
    where: group(o.where),
    groupBy: list(o.groupBy).flatMap((g) => {
      const ref = columnRef(g);
      return ref ? [ref] : [];
    }),
    having: group(o.having),
    orderBy: objects(o.orderBy, (s): SortPick => ({
      id: id(s.id, 'o'),
      target: operandRef(s.target),
      direction: s.direction === 'desc' ? 'desc' : 'asc',
    })),
    limit: str(o.limit, String(QUERY_DEFAULT_LIMIT)),
    offset: str(o.offset, '0'),
    computed: objects(o.computed, (c): ComputedPick | null => {
      const expr = computedExpr(c.expr);
      return expr
        ? { id: id(c.id, 'k'), alias: str(c.alias), expr, output: bool(c.output, true) }
        : null;
    }),
    ctes: objects(o.ctes, (c): CteNode => ({
      id: id(c.id, 'q'),
      name: str(c.name),
      query: state(c.query),
    })),
    unions: objects(o.unions, (u): UnionNode => ({
      id: id(u.id, 'u'),
      all: bool(u.all, true),
      query: state(u.query),
    })),
    ...(isObj(o.cql) ? { cql: normalizeCql(o.cql) } : {}),
  };
}

/** Every `id` in stored data, so ids created from now on never collide with loaded ones. */
function rawIds(value: unknown, out: string[] = [], depth = 0): string[] {
  if (depth > 64) return out;
  if (Array.isArray(value)) value.forEach((v) => rawIds(v, out, depth + 1));
  else if (isObj(value)) {
    for (const [key, v] of Object.entries(value)) {
      if (key === 'id' && typeof v === 'string') out.push(v);
      else rawIds(v, out, depth + 1);
    }
  }
  return out;
}

/**
 * Upgrades a stored builder state — from any earlier JARVIS version, or partial —
 * to the current shape. Safe to call on anything (`null`, a JSON blob, a current
 * state): it never throws. Use it before handing a stored state to the builder.
 */
export function normalizeBuilderState(raw: unknown): BuilderState {
  let parsed = raw;
  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = null;
    }
  }
  reserveIds(rawIds(parsed));
  return state(parsed);
}
