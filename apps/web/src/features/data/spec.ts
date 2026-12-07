import {
  QUERY_MAX_LIMIT,
  rowIdentity,
  isListOperator,
  isNullOperator,
  isRangeOperator,
  type Cell,
  type ColumnInfo,
  type Condition,
  type ConditionGroup,
  type ConditionOperator,
  type QuerySpec,
  type Scalar,
  type TableInfo,
} from '@jarvis/shared';

/*
 * Grid state → QuerySpec. Browse mode never builds SQL: it describes the page,
 * the filtered count, a single record or an export as a QuerySpec, which the server
 * validates against the schema and compiles with bound parameters.
 */

/** Alias for the browsed table in every spec (table names themselves can be anything). */
export const ALIAS = 't';

export const PAGE_SIZES = [50, 100, 250, 500, 1000] as const;
export const DEFAULT_PAGE_SIZE = 100;

export type ColumnCategory =
  'numeric' | 'temporal' | 'text' | 'binary' | 'json' | 'spatial' | 'bit';

const NUMERIC = new Set([
  'tinyint',
  'smallint',
  'mediumint',
  'int',
  'integer',
  'bigint',
  'decimal',
  'numeric',
  'float',
  'double',
  'real',
  // PostgreSQL
  'double precision',
  'money',
  'oid',
  // Cassandra
  'varint',
  'counter',
]);
const TEMPORAL = new Set([
  'date',
  'datetime',
  'timestamp',
  'time',
  'year',
  // PostgreSQL
  'timestamptz',
  'timetz',
  'interval',
]);
const BINARY = new Set([
  'binary',
  'varbinary',
  'tinyblob',
  'blob',
  'mediumblob',
  'longblob',
  // PostgreSQL
  'bytea',
]);
const SPATIAL = new Set([
  'geometry',
  'point',
  'linestring',
  'polygon',
  'multipoint',
  'multilinestring',
  'multipolygon',
  'geometrycollection',
  'geomcollection',
]);

export function columnCategory(column: Pick<ColumnInfo, 'dataType'>): ColumnCategory {
  const type = column.dataType.toLowerCase();
  if (NUMERIC.has(type)) return 'numeric';
  if (TEMPORAL.has(type)) return 'temporal';
  if (BINARY.has(type)) return 'binary';
  if (SPATIAL.has(type)) return 'spatial';
  if (type === 'json' || type === 'jsonb') return 'json';
  if (type === 'bit') return 'bit';
  return 'text';
}

/** Columns whose values can sensibly be matched as text (global search, "contains"). */
export function isSearchable(column: Pick<ColumnInfo, 'dataType'>): boolean {
  const category = columnCategory(column);
  return category === 'text' || category === 'numeric' || category === 'temporal';
}

/** Operators the filter editor offers for a column, most useful first. */
export function operatorsFor(
  column: Pick<ColumnInfo, 'dataType' | 'nullable'>,
): ConditionOperator[] {
  const nulls: ConditionOperator[] = column.nullable ? ['isNull', 'isNotNull'] : [];
  switch (columnCategory(column)) {
    case 'numeric':
    case 'temporal':
      return [
        'eq',
        'neq',
        'gt',
        'gte',
        'lt',
        'lte',
        'between',
        'notBetween',
        'in',
        'notIn',
        ...nulls,
      ];
    case 'text':
      return [
        'contains',
        'notContains',
        'startsWith',
        'endsWith',
        'eq',
        'neq',
        'in',
        'notIn',
        'like',
        'notLike',
        'regexp',
        ...nulls,
      ];
    default:
      // Binary, JSON, spatial and bit values cannot be typed into a text box meaningfully.
      return nulls.length > 0 ? nulls : ['isNull', 'isNotNull'];
  }
}

// ── Filters ─────────────────────────────────────────────────────────────────

export interface FilterRule {
  id: string;
  column: string;
  operator: ConditionOperator;
  /** Comparison/pattern value; first bound of a range. */
  value: string;
  /** Second bound of a range. */
  value2: string;
  /** IN / NOT IN, one value per line or comma-separated. */
  list: string;
}

export interface FilterSet {
  op: 'and' | 'or';
  rules: FilterRule[];
}

export interface DataView {
  /** Visible columns in display order. */
  columns: string[];
  sort: { column: string; direction: 'asc' | 'desc' }[];
  /** Matches any searchable column (OR). */
  search: string;
  /** Quick filters typed in the column headers, by column (ANDed). */
  columnFilters: Record<string, string>;
  /** The filter builder's rules. */
  filters: FilterSet;
  page: number;
  pageSize: number;
}

export interface FilterIssue {
  /** Rule id, or `column:<name>` for a header filter. */
  source: string;
  message: string;
}

const NUMBER = /^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/;

/**
 * Checks a value against the column's type before it is sent. MySQL would otherwise
 * compare `int_col = 'abc'` by converting 'abc' to 0 — silently matching the zeros.
 * Numbers are sent as text so big integers and decimals keep every digit.
 */
function scalarFor(column: ColumnInfo, raw: string): Scalar | { error: string } {
  const value = raw.trim();
  if (columnCategory(column) === 'numeric') {
    if (!NUMBER.test(value)) return { error: `“${raw}” is not a number` };
    return value;
  }
  return raw;
}

function splitList(raw: string): string[] {
  return raw
    .split(/[\n,]/)
    .map((v) => v.trim())
    .filter((v) => v !== '');
}

const columnOperand = (name: string) => ({
  kind: 'column' as const,
  column: { table: ALIAS, column: name },
});

function ruleCondition(
  table: TableInfo,
  rule: Pick<FilterRule, 'column' | 'operator' | 'value' | 'value2' | 'list'>,
): Condition | { error: string } {
  const column = table.columns.find((c) => c.name === rule.column);
  if (!column) return { error: `${table.name} has no column ${rule.column}` };
  const base = {
    kind: 'condition' as const,
    left: columnOperand(column.name),
    operator: rule.operator,
  };
  if (isNullOperator(rule.operator)) return base;
  if (isListOperator(rule.operator)) {
    const items = splitList(rule.list);
    if (items.length === 0) return { error: `${column.name}: enter at least one value` };
    const values: Scalar[] = [];
    for (const item of items) {
      const scalar = scalarFor(column, item);
      if (typeof scalar === 'object') return { error: `${column.name}: ${scalar.error}` };
      values.push(scalar);
    }
    return { ...base, values };
  }
  if (isRangeOperator(rule.operator)) {
    if (rule.value.trim() === '' || rule.value2.trim() === '') {
      return { error: `${column.name}: enter both ends of the range` };
    }
    const low = scalarFor(column, rule.value);
    const high = scalarFor(column, rule.value2);
    if (typeof low === 'object') return { error: `${column.name}: ${low.error}` };
    if (typeof high === 'object') return { error: `${column.name}: ${high.error}` };
    return { ...base, range: [low, high] };
  }
  if (rule.value === '') return { error: `${column.name}: enter a value` };
  const value = scalarFor(column, rule.value);
  if (typeof value === 'object') return { error: `${column.name}: ${value.error}` };
  return { ...base, right: { kind: 'value', value } };
}

/**
 * Header quick filter. Plain text means "contains" (text, dates) or "equals" (numbers);
 * `>5`, `>=5`, `<5`, `<=5`, `=x`, `!=x`, `a..b` (range), `NULL` and `!NULL` also work.
 */
export function parseQuickFilter(
  column: ColumnInfo,
  raw: string,
): Pick<FilterRule, 'operator' | 'value' | 'value2' | 'list'> | null {
  const text = raw.trim();
  if (text === '') return null;
  const empty = { value: '', value2: '', list: '' };
  if (/^null$/i.test(text)) return { operator: 'isNull', ...empty };
  if (/^!\s*null$/i.test(text)) return { operator: 'isNotNull', ...empty };
  const comparison = /^(>=|<=|!=|<>|>|<|=)\s*(.*)$/.exec(text);
  if (comparison) {
    const ops: Record<string, ConditionOperator> = {
      '>=': 'gte',
      '<=': 'lte',
      '!=': 'neq',
      '<>': 'neq',
      '>': 'gt',
      '<': 'lt',
      '=': 'eq',
    };
    return { operator: ops[comparison[1]!]!, ...empty, value: comparison[2]! };
  }
  const range = /^(.+?)\s*\.\.\s*(.+)$/.exec(text);
  if (range && columnCategory(column) !== 'text') {
    return { operator: 'between', ...empty, value: range[1]!, value2: range[2]! };
  }
  return {
    operator: columnCategory(column) === 'numeric' ? 'eq' : 'contains',
    ...empty,
    value: text,
  };
}

/** Groups of at most 100 items (the spec's limit), nested under one OR. */
function orOfMany(conditions: (Condition | ConditionGroup)[]): ConditionGroup {
  if (conditions.length <= 100) return { kind: 'group', op: 'or', items: conditions };
  const chunks: ConditionGroup[] = [];
  for (let i = 0; i < conditions.length; i += 100) {
    chunks.push({ kind: 'group', op: 'or', items: conditions.slice(i, i + 100) });
  }
  return { kind: 'group', op: 'or', items: chunks };
}

export interface WhereResult {
  where: ConditionGroup | null;
  /** Problems with individual filters; those filters are left out until fixed. */
  issues: FilterIssue[];
}

/** WHERE = (global search) AND (each header filter) AND (filter builder group). */
export function buildWhere(
  table: TableInfo,
  view: Pick<DataView, 'search' | 'columnFilters' | 'filters'>,
): WhereResult {
  const items: (Condition | ConditionGroup)[] = [];
  const issues: FilterIssue[] = [];

  const search = view.search.trim();
  if (search !== '') {
    const searchable = table.columns.filter(isSearchable);
    items.push(
      orOfMany(
        searchable.map((c) => ({
          kind: 'condition' as const,
          left: columnOperand(c.name),
          operator: 'contains' as const,
          right: { kind: 'value' as const, value: search },
        })),
      ),
    );
  }

  for (const [name, raw] of Object.entries(view.columnFilters)) {
    const column = table.columns.find((c) => c.name === name);
    if (!column) continue;
    const parsed = parseQuickFilter(column, raw);
    if (!parsed) continue;
    const condition = ruleCondition(table, { column: name, ...parsed });
    if ('error' in condition) issues.push({ source: `column:${name}`, message: condition.error });
    else items.push(condition);
  }

  const ruleItems: Condition[] = [];
  for (const rule of view.filters.rules) {
    const condition = ruleCondition(table, rule);
    if ('error' in condition) issues.push({ source: rule.id, message: condition.error });
    else ruleItems.push(condition);
  }
  if (ruleItems.length > 0) {
    items.push(
      view.filters.op === 'or'
        ? orOfMany(ruleItems)
        : { kind: 'group', op: 'and', items: ruleItems },
    );
  }

  return { where: items.length > 0 ? { kind: 'group', op: 'and', items } : null, issues };
}

/** Whether anything narrows the rows (search, header filters or filter rules). */
export function isFiltered(table: TableInfo, view: DataView): boolean {
  return buildWhere(table, view).where !== null;
}

// ── Specs ───────────────────────────────────────────────────────────────────

function baseSpec(
  table: TableInfo,
): Omit<QuerySpec, 'select' | 'where' | 'orderBy' | 'limit' | 'offset'> {
  return {
    distinct: false,
    from: { table: table.name, alias: ALIAS },
    joins: [],
    groupBy: [],
    having: null,
  };
}

/**
 * The columns that identify a row: the primary key, else a NOT NULL unique key (the same
 * rule the server uses to address rows when editing). Empty for views and keyless tables.
 */
export const keyColumns = (table: TableInfo): string[] => rowIdentity(table) ?? [];

/** Visible columns plus the primary key (needed to identify rows), in table order for the key. */
export function fetchedColumns(table: TableInfo, visible: readonly string[]): string[] {
  const known = new Set(table.columns.map((c) => c.name));
  const list = visible.filter((c) => known.has(c));
  for (const key of keyColumns(table)) if (!list.includes(key)) list.push(key);
  // A view (no key) with every column hidden still needs something to select.
  if (list.length === 0 && table.columns[0]) list.push(table.columns[0].name);
  return list;
}

/**
 * The user's sort, then the primary key as a tie-breaker. Without a unique last key,
 * `ORDER BY name LIMIT … OFFSET …` can repeat or skip rows across pages.
 */
export function orderFor(table: TableInfo, sort: DataView['sort']): QuerySpec['orderBy'] {
  const known = new Set(table.columns.map((c) => c.name));
  const keys = sort
    .filter((s) => known.has(s.column))
    .map((s) => ({ expr: columnOperand(s.column), direction: s.direction }));
  for (const name of keyColumns(table)) {
    if (!sort.some((s) => s.column === name))
      keys.push({ expr: columnOperand(name), direction: 'asc' });
  }
  return keys.slice(0, 16);
}

/** Paging is only stable when rows have a unique key to order by. */
export const hasStableOrder = (table: TableInfo) => keyColumns(table).length > 0;

export function pageSpec(table: TableInfo, view: DataView): QuerySpec {
  return {
    ...baseSpec(table),
    select: fetchedColumns(table, view.columns).map((name) => ({
      kind: 'column' as const,
      column: { table: ALIAS, column: name },
    })),
    where: buildWhere(table, view).where,
    orderBy: orderFor(table, view.sort),
    limit: Math.min(view.pageSize, QUERY_MAX_LIMIT),
    offset: view.page * view.pageSize,
  };
}

export function countSpec(table: TableInfo, view: DataView): QuerySpec {
  return {
    ...baseSpec(table),
    select: [
      {
        kind: 'aggregate',
        aggregate: { fn: 'COUNT', column: null, distinct: false },
        alias: 'rows',
      },
    ],
    where: buildWhere(table, view).where,
    orderBy: [],
    limit: 1,
    offset: 0,
  };
}

/** A condition matching exactly one row by its primary key values. */
export function keyCondition(table: TableInfo, key: Record<string, Cell>): ConditionGroup {
  return {
    kind: 'group',
    op: 'and',
    items: keyColumns(table).map((name) => {
      const value = key[name];
      return value === null || value === undefined || typeof value === 'object'
        ? { kind: 'condition' as const, left: columnOperand(name), operator: 'isNull' as const }
        : {
            kind: 'condition' as const,
            left: columnOperand(name),
            operator: 'eq' as const,
            right: {
              kind: 'value' as const,
              value: typeof value === 'boolean' ? Number(value) : value,
            },
          };
    }),
  };
}

/** Every column of one row, looked up by primary key (for the record view). */
export function recordSpec(table: TableInfo, key: Record<string, Cell>): QuerySpec {
  return {
    ...baseSpec(table),
    select: table.columns.map((c) => ({
      kind: 'column' as const,
      column: { table: ALIAS, column: c.name },
    })),
    where: keyCondition(table, key),
    orderBy: [],
    limit: 1,
    offset: 0,
  };
}

export type ExportScope = 'all' | 'page' | 'selected';

/**
 * What an export runs: the visible columns in their order, with the grid's sort and (for
 * "all" and "page") its filters. "Selected" exports exactly those rows, by primary key. Limit and offset only matter
 * for "page"; the server ignores them for the other scopes.
 */
export function exportSpec(
  table: TableInfo,
  view: DataView,
  scope: ExportScope,
  selectedKeys: Record<string, Cell>[] = [],
): QuerySpec {
  const visible = view.columns.filter((name) => table.columns.some((c) => c.name === name));
  const page = pageSpec(table, view);
  // An empty OR group would compile to no WHERE at all, i.e. every row.
  if (scope === 'selected' && selectedKeys.length === 0) {
    throw new Error('No rows with a usable key are selected');
  }
  // The selection is exactly the rows the user picked, whatever the filters show now.
  const where =
    scope === 'selected'
      ? orOfMany(selectedKeys.map((key) => keyCondition(table, key)))
      : page.where;
  return {
    ...page,
    select: (visible.length > 0 ? visible : fetchedColumns(table, [])).map((name) => ({
      kind: 'column' as const,
      column: { table: ALIAS, column: name },
    })),
    where,
    limit: scope === 'page' ? page.limit : QUERY_MAX_LIMIT,
    offset: scope === 'page' ? page.offset : 0,
  };
}

/** Primary key values of a row, given the fetched column order. */
export function rowKey(
  table: TableInfo,
  fetched: readonly string[],
  row: readonly Cell[],
): Record<string, Cell> | null {
  const names = keyColumns(table);
  if (names.length === 0) return null;
  const key: Record<string, Cell> = {};
  for (const name of names) {
    const index = fetched.indexOf(name);
    if (index === -1) return null;
    const value = row[index] ?? null;
    // Binary/BIT values arrive as a short preview, which cannot address the row: treat the
    // table like one without a key (page-local selection, record as loaded).
    if (value !== null && typeof value === 'object') return null;
    key[name] = value;
  }
  return key;
}

/** A stable string id for a row key (selection survives refetches and page changes). */
export const keyId = (key: Record<string, Cell>) => JSON.stringify(Object.values(key));
