import { z } from 'zod';
import {
  ARITHMETIC_OPERATORS,
  CAST_MAX_SCALE,
  CAST_TYPES,
  JSON_PATH_MAX_LENGTH,
  JSON_PATH_PATTERN,
  JSON_EXACT_PATH_PATTERN,
  QUERY_MAX_CTES,
  QUERY_MAX_UNION_PARTS,
  SCALAR_FUNCTIONS,
  WINDOW_FUNCTIONS,
  WINDOW_MAX_OFFSET,
  type ArithmeticOperator,
  type CastType,
  type ScalarFunction,
  type WindowFunction,
} from './query-functions.js';
import { cqlPageStateSchema, cqlQueryOptionsSchema } from './cql-query.js';

export * from './query-functions.js';
export * from './cql-query.js';

/*
 * The visual query builder never sends SQL. It sends a QuerySpec — a typed
 * description of a SELECT — which the server validates against the real schema
 * and compiles to parameterized SQL (apps/server/src/query/compiler.ts).
 */

/** Rows returned per run. Larger results are paged with OFFSET. */
export const QUERY_MAX_LIMIT = 1000;
export const QUERY_DEFAULT_LIMIT = 100;
export const QUERY_MAX_CONDITION_DEPTH = 6;

/** A table or column name as it exists in the database (checked against the schema server-side). */
const identifierSchema = z.string().min(1).max(64);

/** Table aliases are generated or typed by the user, so they are restricted to a plain identifier. */
export const TABLE_ALIAS_PATTERN = /^[A-Za-z_][A-Za-z0-9_$]{0,63}$/;
const tableAliasSchema = z
  .string()
  .regex(TABLE_ALIAS_PATTERN, 'Use letters, digits and underscores');

/** Output column alias: free text, quoted by the compiler. */
const outputAliasSchema = z
  .string()
  .min(1)
  .max(64)
  .refine((v) => !v.includes('\0') && v.trim() === v, 'Invalid alias');

export const columnRefSchema = z.object({
  /** Alias of a table in FROM/JOIN. */
  table: tableAliasSchema,
  column: identifierSchema,
});
export type ColumnRef = z.infer<typeof columnRefSchema>;

export const AGGREGATE_FUNCTIONS = [
  'COUNT',
  'SUM',
  'AVG',
  'MIN',
  'MAX',
  'GROUP_CONCAT',
  'STDDEV_POP',
  'STDDEV_SAMP',
  'VAR_POP',
  'VAR_SAMP',
  'BIT_AND',
  'BIT_OR',
  'BIT_XOR',
] as const;
export type AggregateFunction = (typeof AGGREGATE_FUNCTIONS)[number];

/** Aggregates that accept DISTINCT. */
export const DISTINCT_AGGREGATES: readonly AggregateFunction[] = [
  'COUNT',
  'SUM',
  'AVG',
  'MIN',
  'MAX',
  'GROUP_CONCAT',
];

export const aggregateSchema = z
  .object({
    fn: z.enum(AGGREGATE_FUNCTIONS),
    /** Null means `*`, which only COUNT accepts. */
    column: columnRefSchema.nullable(),
    distinct: z.boolean(),
    /** GROUP_CONCAT separator. Restricted so it can be emitted as a literal in any SQL mode. */
    separator: z
      .string()
      .max(16)
      .regex(/^[^'"\\\0]*$/, 'Separator cannot contain quotes or backslashes')
      .optional(),
  })
  .superRefine((agg, ctx) => {
    if (agg.column === null && agg.fn !== 'COUNT') {
      ctx.addIssue({ code: 'custom', message: `${agg.fn} needs a column`, path: ['column'] });
    }
    if (agg.column === null && agg.distinct) {
      ctx.addIssue({ code: 'custom', message: 'COUNT(DISTINCT) needs a column', path: ['column'] });
    }
    if (agg.distinct && !DISTINCT_AGGREGATES.includes(agg.fn)) {
      ctx.addIssue({
        code: 'custom',
        message: `${agg.fn} does not support DISTINCT`,
        path: ['distinct'],
      });
    }
    if (agg.separator !== undefined && agg.fn !== 'GROUP_CONCAT') {
      ctx.addIssue({
        code: 'custom',
        message: 'Only GROUP_CONCAT has a separator',
        path: ['separator'],
      });
    }
  });
export type AggregateExpr = z.infer<typeof aggregateSchema>;

/** A literal. Always sent to MySQL as a bound parameter, never spliced into SQL. */
export const scalarSchema = z.union([z.string().max(65_535), z.number().finite(), z.boolean()]);
export type Scalar = z.infer<typeof scalarSchema>;

/**
 * A computed expression built only from columns, bound values and whitelisted
 * functions (see query-functions.ts). Aggregates are valid where aggregates are;
 * window functions only in SELECT and ORDER BY.
 */
export type Expr =
  | { kind: 'column'; column: ColumnRef }
  | { kind: 'value'; value: Scalar }
  | { kind: 'aggregate'; aggregate: AggregateExpr }
  | { kind: 'function'; fn: ScalarFunction; args: Expr[] }
  | { kind: 'arithmetic'; op: ArithmeticOperator; left: Expr; right: Expr }
  /** `scale` applies to decimal only: CAST(x AS DECIMAL(65, scale)). */
  | { kind: 'cast'; expr: Expr; as: CastType; scale?: number }
  /** CASE WHEN … THEN … [ELSE …] END. Without `else` the result is NULL. */
  | { kind: 'case'; branches: { when: ConditionGroup; then: Expr }[]; else?: Expr }
  /** JSON_UNQUOTE(JSON_EXTRACT(column, path)), or JSON_EXTRACT alone when `unquote` is false. */
  | { kind: 'json'; column: ColumnRef; path: string; unquote: boolean }
  | {
      kind: 'window';
      fn: WindowFunction;
      /** The value for LAG/LEAD/SUM/AVG/MIN/MAX; COUNT without it counts rows. */
      arg?: Expr;
      /** Rows back (LAG) or ahead (LEAD); 1 when omitted. */
      offset?: number;
      partitionBy: Expr[];
      orderBy: { expr: Expr; direction: 'asc' | 'desc' }[];
    };

/**
 * The left side of a condition, or a sort key. Aggregates are valid in HAVING and ORDER BY
 * only. `output` names a SELECT output column and is valid in ORDER BY only (it is how a
 * UNION is sorted).
 */
export type Operand =
  | { kind: 'column'; column: ColumnRef }
  | { kind: 'aggregate'; aggregate: AggregateExpr }
  | { kind: 'expression'; expr: Expr }
  | { kind: 'output'; name: string };

export const jsonPathSchema = z
  .string()
  .max(JSON_PATH_MAX_LENGTH)
  .regex(JSON_PATH_PATTERN, 'Use a JSON path such as $.a.b or $.items[0]');

const orderDirectionSchema = z.enum(['asc', 'desc']);

export const exprSchema: z.ZodType<Expr> = z.lazy(() =>
  z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('column'), column: columnRefSchema }),
    z.object({ kind: z.literal('value'), value: scalarSchema }),
    z.object({ kind: z.literal('aggregate'), aggregate: aggregateSchema }),
    z.object({
      kind: z.literal('function'),
      fn: z.enum(SCALAR_FUNCTIONS),
      args: z.array(exprSchema).max(16),
    }),
    z.object({
      kind: z.literal('arithmetic'),
      op: z.enum(ARITHMETIC_OPERATORS),
      left: exprSchema,
      right: exprSchema,
    }),
    z.object({
      kind: z.literal('cast'),
      expr: exprSchema,
      as: z.enum(CAST_TYPES),
      scale: z.number().int().min(0).max(CAST_MAX_SCALE).optional(),
    }),
    z.object({
      kind: z.literal('case'),
      branches: z
        .array(z.object({ when: conditionGroupSchema, then: exprSchema }))
        .min(1)
        .max(32),
      else: exprSchema.optional(),
    }),
    z.object({
      kind: z.literal('json'),
      column: columnRefSchema,
      path: jsonPathSchema,
      unquote: z.boolean(),
    }),
    z.object({
      kind: z.literal('window'),
      fn: z.enum(WINDOW_FUNCTIONS),
      arg: exprSchema.optional(),
      offset: z.number().int().min(1).max(WINDOW_MAX_OFFSET).optional(),
      partitionBy: z.array(exprSchema).max(8),
      orderBy: z.array(z.object({ expr: exprSchema, direction: orderDirectionSchema })).max(8),
    }),
  ]),
);

const outputNameSchema = z.string().min(1).max(64);

export const operandSchema: z.ZodType<Operand> = z.lazy(() =>
  z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('column'), column: columnRefSchema }),
    z.object({ kind: z.literal('aggregate'), aggregate: aggregateSchema }),
    z.object({ kind: z.literal('expression'), expr: exprSchema }),
    z.object({ kind: z.literal('output'), name: outputNameSchema }),
  ]),
);

export const COMPARISON_OPERATORS = ['eq', 'neq', 'gt', 'gte', 'lt', 'lte'] as const;
/**
 * Text matching on the literal text the user typed: the server escapes `%`, `_` and its
 * escape character, so `user_id` matches only `user_id` (unlike a raw LIKE pattern).
 */
export const TEXT_MATCH_OPERATORS = ['contains', 'notContains', 'startsWith', 'endsWith'] as const;
export const PATTERN_OPERATORS = ['like', 'notLike', 'regexp', ...TEXT_MATCH_OPERATORS] as const;
export const LIST_OPERATORS = ['in', 'notIn'] as const;
export const RANGE_OPERATORS = ['between', 'notBetween'] as const;
export const NULL_OPERATORS = ['isNull', 'isNotNull'] as const;
export const CONDITION_OPERATORS = [
  ...COMPARISON_OPERATORS,
  ...PATTERN_OPERATORS,
  ...LIST_OPERATORS,
  ...RANGE_OPERATORS,
  ...NULL_OPERATORS,
] as const;
export type ComparisonOperator = (typeof COMPARISON_OPERATORS)[number];
export type ConditionOperator = (typeof CONDITION_OPERATORS)[number];

/** SQL text of each operator, shared by the compiler and the UI. */
export const OPERATOR_SQL: Record<ConditionOperator, string> = {
  eq: '=',
  neq: '<>',
  gt: '>',
  gte: '>=',
  lt: '<',
  lte: '<=',
  like: 'LIKE',
  notLike: 'NOT LIKE',
  regexp: 'REGEXP',
  contains: 'contains',
  notContains: 'does not contain',
  startsWith: 'starts with',
  endsWith: 'ends with',
  in: 'IN',
  notIn: 'NOT IN',
  between: 'BETWEEN',
  notBetween: 'NOT BETWEEN',
  isNull: 'IS NULL',
  isNotNull: 'IS NOT NULL',
};

const includes = <T extends string>(list: readonly T[], value: string): value is T =>
  (list as readonly string[]).includes(value);
export const isComparisonOperator = (op: string) => includes(COMPARISON_OPERATORS, op);
export const isPatternOperator = (op: string) => includes(PATTERN_OPERATORS, op);
export const isTextMatchOperator = (op: string) => includes(TEXT_MATCH_OPERATORS, op);
export const isListOperator = (op: string) => includes(LIST_OPERATORS, op);
export const isRangeOperator = (op: string) => includes(RANGE_OPERATORS, op);
export const isNullOperator = (op: string) => includes(NULL_OPERATORS, op);

export interface Condition {
  kind: 'condition';
  left: Operand;
  operator: ConditionOperator;
  /** Comparison and pattern operators: a literal, or (comparisons only) another column. */
  right?: { kind: 'value'; value: Scalar } | { kind: 'column'; column: ColumnRef };
  /** IN / NOT IN: a list of values… */
  values?: Scalar[];
  /** …or a subquery returning one column (exactly one of the two). */
  subquery?: SubquerySpec;
  /** BETWEEN / NOT BETWEEN. */
  range?: [Scalar, Scalar];
}

/** [NOT] EXISTS (subquery). */
export interface ExistsCondition {
  kind: 'exists';
  not: boolean;
  subquery: SubquerySpec;
}

/** [NOT] JSON_CONTAINS(left, candidate[, path]). `candidate` is JSON text, sent as a parameter. */
export interface JsonContainsCondition {
  kind: 'jsonContains';
  left: Operand;
  candidate: string;
  path?: string;
  not: boolean;
}

export type ConditionItem = Condition | ConditionGroup | ExistsCondition | JsonContainsCondition;

export interface ConditionGroup {
  kind: 'group';
  op: 'and' | 'or';
  items: ConditionItem[];
}

/** One FROM/JOIN source. `table` names a table or view, or a WITH query of the statement. */
export interface SelectCore {
  distinct: boolean;
  from: { table: string; alias: string };
  joins: JoinSpec[];
  /** Empty means every column of every table (`SELECT *`). */
  select: SelectItem[];
  where: ConditionGroup | null;
  groupBy: ColumnRef[];
  having: ConditionGroup | null;
}

/**
 * A nested SELECT for IN or EXISTS. It sees only its own tables, except through
 * `correlate`: each pair adds `inner = outer` to its WHERE, linking it to the
 * enclosing query's current row.
 */
export interface SubquerySpec extends SelectCore {
  correlate?: { inner: ColumnRef; outer: ColumnRef }[];
}

export const conditionSchema: z.ZodType<Condition> = z
  .object({
    kind: z.literal('condition'),
    left: operandSchema,
    operator: z.enum(CONDITION_OPERATORS),
    right: z
      .discriminatedUnion('kind', [
        z.object({ kind: z.literal('value'), value: scalarSchema }),
        z.object({ kind: z.literal('column'), column: columnRefSchema }),
      ])
      .optional(),
    values: z.array(scalarSchema).min(1).max(1000).optional(),
    subquery: z.lazy(() => subquerySpecSchema).optional(),
    range: z.tuple([scalarSchema, scalarSchema]).optional(),
  })
  .superRefine((c, ctx) => {
    const needs = (field: 'right' | 'values' | 'range') => {
      if (c[field] === undefined) {
        ctx.addIssue({
          code: 'custom',
          message: `${OPERATOR_SQL[c.operator]} needs a value`,
          path: [field],
        });
      }
    };
    if (isComparisonOperator(c.operator)) needs('right');
    else if (isPatternOperator(c.operator)) {
      needs('right');
      if (c.right?.kind === 'column') {
        ctx.addIssue({ code: 'custom', message: 'Pattern must be a value', path: ['right'] });
      }
    } else if (isListOperator(c.operator)) {
      if (c.subquery !== undefined && c.values !== undefined) {
        ctx.addIssue({
          code: 'custom',
          message: `${OPERATOR_SQL[c.operator]} takes a list of values or a subquery, not both`,
          path: ['subquery'],
        });
      } else if (c.subquery === undefined) needs('values');
    } else if (isRangeOperator(c.operator)) needs('range');
    if (c.subquery !== undefined && !isListOperator(c.operator)) {
      ctx.addIssue({
        code: 'custom',
        message: 'Only IN and NOT IN take a subquery',
        path: ['subquery'],
      });
    }
  });

export const existsConditionSchema: z.ZodType<ExistsCondition> = z.lazy(() =>
  z.object({ kind: z.literal('exists'), not: z.boolean(), subquery: subquerySpecSchema }),
);

export const jsonContainsConditionSchema: z.ZodType<JsonContainsCondition> = z.object({
  kind: z.literal('jsonContains'),
  left: operandSchema,
  candidate: z
    .string()
    .max(65_535)
    .refine((text) => {
      try {
        JSON.parse(text);
        return true;
      } catch {
        return false;
      }
    }, 'Enter valid JSON, e.g. "dark", 42, true or ["a"]'),
  path: z
    .string()
    .max(JSON_PATH_MAX_LENGTH)
    .regex(JSON_EXACT_PATH_PATTERN, 'Use a JSON path without wildcards, such as $.a.b')
    .optional(),
  not: z.boolean(),
});

export const conditionGroupSchema: z.ZodType<ConditionGroup> = z.lazy(() =>
  z.object({
    kind: z.literal('group'),
    op: z.enum(['and', 'or']),
    items: z
      .array(
        z.union([
          conditionSchema,
          conditionGroupSchema,
          existsConditionSchema,
          jsonContainsConditionSchema,
        ]),
      )
      .max(100),
  }),
);

export const JOIN_TYPES = ['inner', 'left', 'right', 'cross'] as const;
export type JoinType = (typeof JOIN_TYPES)[number];

export const joinSchema = z.object({
  type: z.enum(JOIN_TYPES),
  table: identifierSchema,
  alias: tableAliasSchema,
  /** Conditions are ANDed. Must be empty for CROSS JOIN and non-empty otherwise. */
  on: z
    .array(
      z.object({
        left: columnRefSchema,
        operator: z.enum(COMPARISON_OPERATORS),
        right: columnRefSchema,
      }),
    )
    .max(16),
});
export type JoinSpec = z.infer<typeof joinSchema>;

export const selectItemSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('column'),
    column: columnRefSchema,
    alias: outputAliasSchema.optional(),
  }),
  z.object({
    kind: z.literal('aggregate'),
    aggregate: aggregateSchema,
    alias: outputAliasSchema.optional(),
  }),
  /** A computed column. Always named, so UNION, WITH and ORDER BY can refer to it. */
  z.object({
    kind: z.literal('expression'),
    expr: exprSchema,
    alias: outputAliasSchema,
  }),
]);
export type SelectItem = z.infer<typeof selectItemSchema>;

const selectCoreShape = {
  distinct: z.boolean(),
  from: z.object({ table: identifierSchema, alias: tableAliasSchema }),
  joins: z.array(joinSchema).max(15),
  /** Empty means every column of every table (`SELECT *`). */
  select: z.array(selectItemSchema).max(200),
  where: conditionGroupSchema.nullable(),
  groupBy: z.array(columnRefSchema).max(32),
  having: conditionGroupSchema.nullable(),
};

export const selectCoreSchema: z.ZodType<SelectCore> = z.lazy(() => z.object(selectCoreShape));

export const subquerySpecSchema: z.ZodType<SubquerySpec> = z.lazy(() =>
  z.object({
    ...selectCoreShape,
    correlate: z
      .array(z.object({ inner: columnRefSchema, outer: columnRefSchema }))
      .max(8)
      .optional(),
  }),
);

/** Name of a WITH query; it is used like a table name, so it follows the alias rules. */
export const cteNameSchema = tableAliasSchema;

export const querySpecSchema = z.object({
  ...selectCoreShape,
  orderBy: z.array(z.object({ expr: operandSchema, direction: orderDirectionSchema })).max(16),
  limit: z.number().int().min(1).max(QUERY_MAX_LIMIT),
  offset: z.number().int().min(0).max(1_000_000_000),
  /** WITH name AS (…), in order: each may read the ones before it. Not recursive. */
  with: z
    .array(z.object({ name: cteNameSchema, query: selectCoreSchema }))
    .max(QUERY_MAX_CTES)
    .optional(),
  /**
   * Further SELECTs combined with this one. ORDER BY (output names only), LIMIT and
   * OFFSET then apply to the combined result.
   */
  union: z
    .array(z.object({ all: z.boolean(), query: selectCoreSchema }))
    .max(QUERY_MAX_UNION_PARTS)
    .optional(),
  /** Cassandra only: WHERE relations, CQL selectors, ALLOW FILTERING and limits (cql-query.ts). */
  cql: cqlQueryOptionsSchema.optional(),
});
export type QuerySpec = z.infer<typeof querySpecSchema>;

export const compiledQuerySchema = z.object({
  /** Exactly what is sent to MySQL: values appear as `?` placeholders. */
  sql: z.string(),
  params: z.array(scalarSchema),
  /** The same statement with values written inline, for reading and copying. */
  displaySql: z.string(),
});
export type CompiledQuery = z.infer<typeof compiledQuerySchema>;

export const queryExecuteRequestSchema = z.object({
  query: querySpecSchema,
  /** Client-generated id, used to cancel the run. */
  executionId: z.uuid(),
  /** Cassandra: continue from the previous page's `pageState`. */
  pageState: cqlPageStateSchema.optional(),
});

/** A result cell. Binary data is summarised rather than sent in full. */
export const cellSchema = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.null(),
  z.object({ binary: z.string(), bytes: z.number() }),
]);
export type Cell = z.infer<typeof cellSchema>;

export const resultColumnSchema = z.object({
  name: z.string(),
  /** Alias of the table the column comes from; null for computed columns. */
  table: z.string().nullable(),
  dataType: z.string(),
  numeric: z.boolean(),
});
export type ResultColumn = z.infer<typeof resultColumnSchema>;

export const queryResultSchema = z.object({
  sql: z.string(),
  displaySql: z.string(),
  columns: z.array(resultColumnSchema),
  rows: z.array(z.array(cellSchema)),
  rowCount: z.number(),
  durationMs: z.number(),
  limit: z.number(),
  offset: z.number(),
  /** Cassandra: where the next page continues; null when this was the last page. */
  pageState: z.string().nullable().optional(),
});
export type QueryResult = z.infer<typeof queryResultSchema>;

export const queryCancelResponseSchema = z.object({ cancelled: z.boolean() });

/** Most rows one export writes. */
export const EXPORT_MAX_ROWS = 1_000_000;
/** `sql` (INSERT statements) is offered for PostgreSQL connections. */
export const EXPORT_FORMATS = ['csv', 'json', 'sql'] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];

/**
 * Prepares a download. `scope: "page"` writes exactly the spec's LIMIT/OFFSET; `"all"`
 * ignores them and writes every matching row (up to EXPORT_MAX_ROWS) in the spec's order.
 */
export const exportRequestSchema = z.object({
  query: querySpecSchema,
  format: z.enum(EXPORT_FORMATS),
  scope: z.enum(['page', 'all']),
  /** Base name of the file, without extension. Sanitised by the server. */
  fileName: z.string().min(1).max(120),
});
export type ExportRequest = z.infer<typeof exportRequestSchema>;

export const exportTicketSchema = z.object({
  /** Same-origin URL that streams the file once, within a minute. */
  url: z.string(),
  expiresAt: z.string(),
});
export type ExportTicket = z.infer<typeof exportTicketSchema>;
