import mysql from 'mysql2/promise';
import {
  ARITHMETIC_SQL,
  CAST_SQL,
  DATE_FORMAT_MAX_LENGTH,
  DATE_FORMAT_PATTERN,
  OFFSET_WINDOW_FUNCTIONS,
  OPERATOR_SQL,
  QUERY_MAX_CONDITION_DEPTH,
  QUERY_MAX_EXPRESSION_DEPTH,
  QUERY_MAX_SUBQUERY_DEPTH,
  RANKING_WINDOW_FUNCTIONS,
  SCALAR_FUNCTION_INFO,
  SQL_FEATURE_LABEL,
  isComparisonOperator,
  isListOperator,
  isNullOperator,
  isRangeOperator,
  isTextMatchOperator,
  serverSupports,
  type AggregateExpr,
  type ColumnRef,
  type CompiledQuery,
  type Condition,
  type ConditionGroup,
  type DatabaseSchema,
  type ExistsCondition,
  type Expr,
  type JsonContainsCondition,
  type Operand,
  type QuerySpec,
  type Scalar,
  type SelectCore,
  type SqlFeature,
  type SubquerySpec,
  type QueryEngine,
  type CastType,
  featureRequirement,
} from '@jarvis/shared';
import { AppError } from '../errors/app-error.js';
import { quoteIdentifier as q } from './identifiers.js';

/*
 * QuerySpec → SQL.
 *
 * Safety model:
 *  - Table and column names must exist in the introspected schema (or be an
 *    output column of a WITH query of the same statement); anything else is
 *    rejected before any SQL is produced.
 *  - Identifiers are emitted only through quoteIdentifier().
 *  - Function names, operators, CAST targets and keywords come from fixed
 *    tables (see query-functions.ts), never from the request.
 *  - Every literal becomes a `?` parameter, including JSON paths and DATE_FORMAT
 *    formats. The only values written into the SQL text are LIMIT/OFFSET, the
 *    LAG/LEAD offset and the CAST decimal scale (validated integers), and the
 *    GROUP_CONCAT separator (restricted by the schema to characters that are
 *    safe inside a string literal in any SQL mode).
 *  - `displaySql` inlines escaped values for humans to read. The builder never runs it;
 *    "Edit as SQL" copies it into the SQL editor, where it runs as typed SQL.
 */

const NUMERIC_TYPES = new Set([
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
  'year',
]);
/** Column types JSON_EXTRACT can read: JSON itself, or text holding JSON. */
const JSON_SOURCE_TYPES = new Set([
  'json',
  'char',
  'varchar',
  'tinytext',
  'text',
  'mediumtext',
  'longtext',
]);
const NUMERIC_LITERAL = /^-?\d+(\.\d+)?$/;
const JOIN_SQL = {
  inner: 'INNER JOIN',
  left: 'LEFT JOIN',
  right: 'RIGHT JOIN',
  cross: 'CROSS JOIN',
};
/** Aggregates whose result is numeric whatever the input column is. */
const NUMERIC_AGGREGATES = new Set([
  'COUNT',
  'SUM',
  'AVG',
  'STDDEV_POP',
  'STDDEV_SAMP',
  'VAR_POP',
  'VAR_SAMP',
  'BIT_AND',
  'BIT_OR',
  'BIT_XOR',
]);

export function invalid(message: string): never {
  throw new AppError('VALIDATION_FAILED', message);
}

/** A feature the target engine has no faithful equivalent for (400, not a validation error). */
export function unsupported(message: string): never {
  throw new AppError('BAD_REQUEST', message);
}

const indent = (text: string, spaces: number) =>
  text
    .split('\n')
    .map((line) => ' '.repeat(spaces) + line)
    .join('\n');

export interface Compiled {
  sql: string;
  /** Whether values compared with this expression should be sent as numbers. */
  numeric: boolean;
  /** Lower-case SQL type when known (dialects that need explicit casts use it). */
  type?: string;
}

export interface SourceColumn {
  name: string;
  numeric: boolean;
  /** Lower-case MySQL type; unknown for computed columns of a WITH query. */
  dataType?: string;
}

/** A table, view or WITH query in FROM/JOIN. */
export interface Source {
  /** What error messages call it. */
  label: string;
  columns: SourceColumn[];
}

/** A source as one query sees it, under the alias it was given. */
interface ScopedSource extends Source {
  alias: string;
}

/** The tables visible to one SELECT. Subqueries get a child scope. */
export interface Scope {
  tables: Map<string, ScopedSource>;
  parent: Scope | null;
  /** Subquery nesting: 0 for the statement's own SELECTs. */
  depth: number;
}

export interface OutputColumn extends SourceColumn {
  /** False for an unnamed aggregate, whose name MySQL derives from its text. */
  named: boolean;
}

/** Where an expression appears, which decides what it may contain. */
export interface ExprContext {
  scope: Scope;
  /** Aggregates are allowed (SELECT, HAVING, ORDER BY). */
  aggregates: boolean;
  /** Window functions are allowed (SELECT, ORDER BY). */
  windows: boolean;
  /** Output columns ORDER BY may name. */
  outputs?: OutputColumn[];
}

export interface CompiledCore {
  sql: string;
  outputs: OutputColumn[];
  scope: Scope;
}

/**
 * The MySQL compiler. Engine differences (quoting, placeholders, function and operator
 * spellings, casts, JSON) sit behind protected methods that a dialect subclass
 * overrides (see pg-compiler.ts); validation and clause structure are shared.
 */
export class SqlCompiler {
  protected readonly engine: QueryEngine = 'mysql';
  protected readonly params: Scalar[] = [];
  /** WITH queries compiled so far, by name; later ones and the main query can read them. */
  protected readonly ctes = new Map<string, Source>();

  constructor(
    protected readonly schema: DatabaseSchema,
    protected readonly options: CompileOptions = {},
  ) {}

  // ── Dialect hooks (MySQL here) ──────────────────────────────────────────

  protected q(name: string): string {
    return q(name);
  }

  /** The alias written before a column: MySQL keeps the spelling the request used. */
  protected aliasText(ref: ColumnRef, _source: ScopedSource): string {
    return ref.table;
  }

  protected isNumericType(dataType: string): boolean {
    return NUMERIC_TYPES.has(dataType);
  }

  protected isJsonSource(dataType: string): boolean {
    return JSON_SOURCE_TYPES.has(dataType);
  }

  protected placeholder(_position: number): string {
    return '?';
  }

  protected displayValue(value: Scalar): string {
    return mysql.escape(value);
  }

  /** A literal in an expression. */
  protected value(value: Scalar, numericHint: boolean): Compiled {
    return { sql: this.bind(value, numericHint), numeric: typeof value === 'number' };
  }

  /** The output name of an unnamed aggregate, and the alias to write for it (if any). */
  protected unnamedAggregate(
    _agg: AggregateExpr,
    compiled: Compiled,
  ): { name: string; alias?: string } {
    return { name: compiled.sql };
  }

  protected aggregateSql(agg: AggregateExpr, inner: Compiled | null): Compiled {
    const distinct = agg.distinct ? 'DISTINCT ' : '';
    // The separator pattern (no quotes, backslashes or NUL) makes this literal safe in any SQL mode.
    const separator =
      agg.fn === 'GROUP_CONCAT' && agg.separator !== undefined
        ? ` SEPARATOR '${agg.separator}'`
        : '';
    return {
      sql: `${agg.fn}(${distinct}${inner ? inner.sql : '*'}${separator})`,
      numeric:
        NUMERIC_AGGREGATES.has(agg.fn) || (agg.fn !== 'GROUP_CONCAT' && (inner?.numeric ?? false)),
    };
  }

  protected functionCall(
    e: Extract<Expr, { kind: 'function' }>,
    ctx: ExprContext,
    depth: number,
  ): Compiled {
    const info = SCALAR_FUNCTION_INFO[e.fn];
    const args = e.args.map((arg, index) => {
      if (index === info.formatArg) return this.dateFormat(arg);
      return this.expr(arg, ctx, depth + 1, info.numericArgs?.includes(index) ?? false).sql;
    });
    return { sql: `${e.fn}(${args.join(', ')})`, numeric: info.numeric };
  }

  protected arithmeticSql(
    op: Extract<Expr, { kind: 'arithmetic' }>['op'],
    left: Compiled,
    right: Compiled,
  ): string {
    return `(${left.sql} ${ARITHMETIC_SQL[op]} ${right.sql})`;
  }

  protected castSql(inner: Compiled, as: CastType, scale: number | undefined): string {
    // Validated integer (0–30), so it can be written into the text.
    const type = as === 'decimal' ? `DECIMAL(65, ${Math.trunc(scale ?? 2)})` : CAST_SQL[as];
    return `CAST(${inner.sql} AS ${type})`;
  }

  protected jsonExtract(column: Compiled, path: string, unquote: boolean): string {
    const extract = `JSON_EXTRACT(${column.sql}, ${this.bind(path, false)})`;
    return unquote ? `JSON_UNQUOTE(${extract})` : extract;
  }

  /** LIKE / NOT LIKE / REGEXP with the user's own pattern. */
  protected patternSql(left: Compiled, operator: Condition['operator'], value: Scalar): string {
    return `${left.sql} ${OPERATOR_SQL[operator]} ${this.bind(value, false)}`;
  }

  /** The LIKE keyword for literal text matching, and the text form of the left side. */
  protected likeMatch(left: Compiled, not: boolean, pattern: string): string {
    return `${left.sql} ${not ? 'NOT ' : ''}LIKE ${this.bind(pattern, false)} ESCAPE '!'`;
  }

  protected jsonContainsSql(left: Compiled, candidate: string, path: string | undefined): string {
    const at = path !== undefined ? `, ${this.bind(path, false)}` : '';
    return `JSON_CONTAINS(${left.sql}, ${this.bind(candidate, false)}${at})`;
  }

  /** An ORDER BY reference to an output column. */
  protected outputRef(output: OutputColumn, _position: number): string {
    return this.q(output.name);
  }

  // ── Shared compilation ─────────────────────────────────────────────────

  compile(spec: QuerySpec): CompiledQuery {
    const lines: string[] = [];

    if (spec.with && spec.with.length > 0) {
      this.requireFeature('cte');
      const definitions = spec.with.map((cte, index) => {
        const key = cte.name.toLowerCase();
        if (this.schema.tables.some((t) => t.name.toLowerCase() === key)) {
          invalid(`A table named "${cte.name}" already exists; give the WITH query another name`);
        }
        if (this.ctes.has(key)) invalid(`Two WITH queries are named "${cte.name}"`);
        const core = this.core(cte.query, this.rootScope());
        const seen = new Set<string>();
        for (const column of core.outputs) {
          if (!column.named) {
            invalid(
              `Name every aggregate in the WITH query "${cte.name}" (${column.name} has no name)`,
            );
          }
          if (seen.has(column.name.toLowerCase())) {
            invalid(
              `The WITH query "${cte.name}" has two columns named "${column.name}"; rename one of them`,
            );
          }
          seen.add(column.name.toLowerCase());
        }
        this.ctes.set(key, { label: cte.name, columns: core.outputs });
        return `${index === 0 ? 'WITH ' : ''}${this.q(cte.name)} AS (\n${indent(core.sql, 2)}\n)`;
      });
      lines.push(definitions.join(',\n'));
    }

    const main = this.core(spec, this.rootScope());
    lines.push(main.sql);

    const unions = spec.union ?? [];
    unions.forEach((part, index) => {
      const core = this.core(part.query, this.rootScope());
      if (core.outputs.length !== main.outputs.length) {
        invalid(
          `UNION query ${index + 2} returns ${core.outputs.length} column${core.outputs.length === 1 ? '' : 's'} but the first query returns ${main.outputs.length}. Every part of a UNION must return the same number of columns.`,
        );
      }
      lines.push(part.all ? 'UNION ALL' : 'UNION', core.sql);
    });

    if (spec.orderBy.length > 0) {
      const ctx: ExprContext = {
        scope: main.scope,
        aggregates: true,
        windows: true,
        outputs: main.outputs,
      };
      const keys = spec.orderBy.map((key) => {
        if (unions.length > 0 && key.expr.kind !== 'output') {
          invalid('A UNION can only be sorted by its output columns');
        }
        return `${this.operand(key.expr, ctx, 'ORDER BY').sql} ${key.direction === 'desc' ? 'DESC' : 'ASC'}`;
      });
      lines.push(`ORDER BY ${keys.join(', ')}`);
    }

    // Validated integers (see querySpecSchema); placeholders in LIMIT are unreliable in prepared statements.
    const limit = Math.trunc(this.options.limit ?? spec.limit);
    const offset = Math.trunc(this.options.limit === undefined ? spec.offset : 0);
    lines.push(`LIMIT ${limit}${offset > 0 ? ` OFFSET ${offset}` : ''}`);

    // Parameters are numbered in the order they were bound, which is not always the order
    // they appear in the text; `?` binds by position, so emit them in text order.
    const template = lines.join('\n');
    const params: Scalar[] = [];
    const sql = template.replace(PLACEHOLDER, (_, index: string) => {
      params.push(this.params[Number(index)]!);
      return this.placeholder(params.length);
    });
    return {
      sql,
      params,
      displaySql: template.replace(PLACEHOLDER, (_, index: string) =>
        this.displayValue(this.params[Number(index)]!),
      ),
    };
  }

  protected rootScope(): Scope {
    return { tables: new Map(), parent: null, depth: 0 };
  }

  protected requireFeature(feature: SqlFeature): void {
    const version = this.options.serverVersion;
    if (serverSupports(version, feature, this.engine) === false) {
      invalid(
        `${SQL_FEATURE_LABEL[feature]} need ${featureRequirement(this.engine)}; this server runs ${version}.`,
      );
    }
  }

  /** One SELECT … FROM … [WHERE] [GROUP BY] [HAVING], without ORDER BY or LIMIT. */
  protected core(
    core: SelectCore,
    scope: Scope,
    extra: {
      /** Conditions ANDed into WHERE (subquery correlation). */
      where?: (scope: Scope) => string[];
      /** EXISTS ignores the select list; `SELECT 1` says so. */
      selectOne?: boolean;
    } = {},
  ): CompiledCore {
    const lines: string[] = [];

    // FROM and JOIN are resolved first: every other clause refers to their aliases.
    const from = this.registerTable(scope, core.from.table, core.from.alias);
    const joins = core.joins.map((join) => {
      const target = this.registerTable(scope, join.table, join.alias);
      if (join.type === 'cross') {
        if (join.on.length > 0) invalid('A CROSS JOIN cannot have conditions');
        return `  ${JOIN_SQL.cross} ${target}`;
      }
      if (join.on.length === 0) {
        invalid(`The join to "${join.alias}" needs at least one condition`);
      }
      const on = join.on
        .map(
          (c) =>
            `${this.column(scope, c.left).sql} ${OPERATOR_SQL[c.operator]} ${this.column(scope, c.right).sql}`,
        )
        .join(' AND ');
      return `  ${JOIN_SQL[join.type]} ${target} ON ${on}`;
    });

    const selectCtx: ExprContext = { scope, aggregates: true, windows: true };
    const outputs: OutputColumn[] = [];
    let selectList: string[];
    if (core.select.length === 0) {
      selectList = ['*'];
      for (const source of scope.tables.values()) {
        outputs.push(...source.columns.map((c) => ({ ...c, named: true })));
      }
    } else {
      selectList = core.select.map((item) => {
        let compiled: Compiled;
        let name: string;
        if (item.kind === 'column') {
          compiled = this.column(scope, item.column);
          name = item.alias ?? item.column.column;
        } else if (item.kind === 'aggregate') {
          compiled = this.aggregate(scope, item.aggregate);
          if (item.alias === undefined) {
            const unnamed = this.unnamedAggregate(item.aggregate, compiled);
            name = unnamed.name;
            if (unnamed.alias !== undefined) {
              outputs.push({ name, numeric: compiled.numeric, named: false });
              return `${compiled.sql} AS ${this.q(unnamed.alias)}`;
            }
          } else name = item.alias;
        } else {
          compiled = this.expr(item.expr, selectCtx, 0);
          name = item.alias;
        }
        outputs.push({
          name,
          numeric: compiled.numeric,
          named: item.alias !== undefined || item.kind === 'column',
        });
        return item.alias ? `${compiled.sql} AS ${this.q(item.alias)}` : compiled.sql;
      });
    }
    lines.push(core.distinct ? 'SELECT DISTINCT' : 'SELECT');
    lines.push((extra.selectOne ? ['1'] : selectList).map((item) => `  ${item}`).join(',\n'));
    lines.push(`FROM ${from}`, ...joins);

    const where = core.where
      ? this.group(core.where, { scope, aggregates: false, windows: false }, 0, true)
      : null;
    const correlations = extra.where?.(scope) ?? [];
    const whereParts = [...correlations];
    if (where) {
      // The user's conditions may be ORed; keep them together when the correlation is ANDed on.
      const ored = core.where!.op === 'or' && core.where!.items.length > 1;
      whereParts.unshift(ored && correlations.length > 0 ? `(${where})` : where);
    }
    if (whereParts.length > 0) lines.push(`WHERE ${whereParts.join('\n  AND ')}`);

    if (core.groupBy.length > 0) {
      lines.push(`GROUP BY ${core.groupBy.map((ref) => this.column(scope, ref).sql).join(', ')}`);
    }

    const having = core.having
      ? this.group(core.having, { scope, aggregates: true, windows: false }, 0, true)
      : null;
    if (having) lines.push(`HAVING ${having}`);

    return { sql: lines.join('\n'), outputs, scope };
  }

  /** Validates a table (or WITH query) and alias, and returns its FROM/JOIN fragment. */
  protected registerTable(scope: Scope, name: string, alias: string): string {
    // MySQL table aliases are case-insensitive on some platforms; treat them so everywhere.
    const key = alias.toLowerCase();
    if (scope.tables.has(key)) invalid(`The alias "${alias}" is used more than once`);
    for (let outer = scope.parent; outer; outer = outer.parent) {
      if (outer.tables.has(key)) {
        invalid(
          `The alias "${alias}" is already used by the outer query; give the subquery's table another alias`,
        );
      }
    }

    const cte = this.ctes.get(name.toLowerCase());
    if (cte) {
      scope.tables.set(key, { ...cte, alias });
      return alias === cte.label ? this.q(cte.label) : `${this.q(cte.label)} AS ${this.q(alias)}`;
    }
    const table = this.schema.tables.find((t) => t.name === name);
    if (!table) invalid(`Table "${name}" does not exist in ${this.schema.database}`);
    scope.tables.set(key, {
      label: table.name,
      alias,
      columns: table.columns.map((c) => ({
        name: c.name,
        numeric: this.isNumericType(c.dataType.toLowerCase()),
        dataType: c.dataType.toLowerCase(),
      })),
    });
    const qualified = `${this.q(this.schema.database)}.${this.q(table.name)}`;
    return alias === table.name ? qualified : `${qualified} AS ${this.q(alias)}`;
  }

  /** Resolves a column of a table in this scope (not an outer one). */
  protected column(scope: Scope, ref: ColumnRef): Compiled & { dataType?: string } {
    const source = scope.tables.get(ref.table.toLowerCase());
    if (!source) invalid(`"${ref.table}" is not a table in this query`);
    const info = source.columns.find((c) => c.name === ref.column);
    if (!info) invalid(`Column "${ref.column}" does not exist in ${source.label}`);
    return {
      sql: `${this.q(this.aliasText(ref, source))}.${this.q(info.name)}`,
      numeric: info.numeric,
      dataType: info.dataType,
      type: info.dataType,
    };
  }

  protected aggregate(scope: Scope, agg: AggregateExpr): Compiled {
    const inner = agg.column ? this.column(scope, agg.column) : null;
    return this.aggregateSql(agg, inner);
  }

  protected operand(operand: Operand, ctx: ExprContext, clause: string): Compiled {
    switch (operand.kind) {
      case 'column':
        return this.column(ctx.scope, operand.column);
      case 'aggregate':
        if (!ctx.aggregates) invalid('Aggregates cannot be used in WHERE; use HAVING');
        return this.aggregate(ctx.scope, operand.aggregate);
      case 'expression':
        return this.expr(operand.expr, ctx, 0);
      case 'output': {
        const output = ctx.outputs?.find(
          (o) => o.name.toLowerCase() === operand.name.toLowerCase(),
        );
        if (!ctx.outputs) invalid(`Output columns can only be named in ORDER BY, not ${clause}`);
        if (!output) invalid(`"${operand.name}" is not an output column of the query`);
        return {
          sql: this.outputRef(output, ctx.outputs.indexOf(output) + 1),
          numeric: output.numeric,
        };
      }
    }
  }

  /** Compiles a computed expression. `numericHint` binds numeric-looking values as numbers. */
  protected expr(e: Expr, ctx: ExprContext, depth: number, numericHint = false): Compiled {
    if (depth > QUERY_MAX_EXPRESSION_DEPTH) invalid('Expressions are nested too deeply');
    const sub = (x: Expr, hint = false, inner: ExprContext = ctx) =>
      this.expr(x, inner, depth + 1, hint);

    switch (e.kind) {
      case 'column':
        return this.column(ctx.scope, e.column);
      case 'value':
        return this.value(e.value, numericHint);
      case 'aggregate':
        if (!ctx.aggregates) invalid('Aggregates cannot be used in WHERE; use HAVING');
        return this.aggregate(ctx.scope, e.aggregate);
      case 'function': {
        const info = SCALAR_FUNCTION_INFO[e.fn];
        if (e.args.length < info.minArgs || e.args.length > info.maxArgs) {
          const range =
            info.minArgs === info.maxArgs
              ? `${info.minArgs}`
              : `${info.minArgs} to ${info.maxArgs}`;
          invalid(`${e.fn} takes ${range} argument${info.maxArgs === 1 ? '' : 's'}`);
        }
        return this.functionCall(e, ctx, depth);
      }
      case 'arithmetic': {
        const left = sub(e.left, true);
        const right = sub(e.right, true);
        return { sql: this.arithmeticSql(e.op, left, right), numeric: true };
      }
      case 'cast': {
        const inner = sub(e.expr);
        return {
          sql: this.castSql(inner, e.as, e.scale),
          numeric: e.as === 'signed' || e.as === 'unsigned' || e.as === 'decimal',
        };
      }
      case 'case': {
        const thens: Compiled[] = [];
        const result = (x: Expr) =>
          this.caseResult(
            x,
            [...e.branches.map((b) => b.then), ...(e.else ? [e.else] : [])],
            ctx,
            depth,
          );
        const branches = e.branches.map((branch) => {
          const when = this.group(branch.when, ctx, 0);
          if (!when) invalid('Each WHEN of a CASE needs at least one condition');
          const then = result(branch.then);
          thens.push(then);
          return `WHEN ${when} THEN ${then.sql}`;
        });
        const otherwise = e.else ? result(e.else) : null;
        if (otherwise) thens.push(otherwise);
        return {
          sql: `CASE ${branches.join(' ')}${otherwise ? ` ELSE ${otherwise.sql}` : ''} END`,
          numeric: thens.every((t) => t.numeric),
        };
      }
      case 'json': {
        const column = this.column(ctx.scope, e.column);
        if (column.dataType !== undefined && !this.isJsonSource(column.dataType)) {
          invalid(`${e.column.table}.${e.column.column} is not a JSON or text column`);
        }
        return { sql: this.jsonExtract(column, e.path, e.unquote), numeric: false };
      }
      case 'window': {
        if (!ctx.windows) {
          invalid('Window functions can only be used in the selected columns and the sort order');
        }
        this.requireFeature('window');
        // Window functions cannot contain window functions.
        const inner: ExprContext = { ...ctx, windows: false };
        let call: string;
        let numeric = true;
        if (RANKING_WINDOW_FUNCTIONS.includes(e.fn)) {
          if (e.arg) invalid(`${e.fn} takes no value`);
          call = `${e.fn}()`;
        } else if (e.fn === 'COUNT' && !e.arg) {
          call = 'COUNT(*)';
        } else {
          if (!e.arg) invalid(`${e.fn} needs a value`);
          const arg = sub(e.arg, false, inner);
          numeric = e.fn === 'SUM' || e.fn === 'AVG' || e.fn === 'COUNT' || arg.numeric;
          // Validated integer (1–1000); MySQL wants a literal here.
          const offset =
            OFFSET_WINDOW_FUNCTIONS.includes(e.fn) && e.offset !== undefined
              ? `, ${Math.trunc(e.offset)}`
              : '';
          if (e.offset !== undefined && !OFFSET_WINDOW_FUNCTIONS.includes(e.fn)) {
            invalid(`Only LAG and LEAD take a row offset`);
          }
          call = `${e.fn}(${arg.sql}${offset})`;
        }
        const over: string[] = [];
        if (e.partitionBy.length > 0) {
          over.push(
            `PARTITION BY ${e.partitionBy.map((p) => sub(p, false, inner).sql).join(', ')}`,
          );
        }
        if (e.orderBy.length > 0) {
          const keys = e.orderBy.map(
            (o) => `${sub(o.expr, false, inner).sql} ${o.direction === 'desc' ? 'DESC' : 'ASC'}`,
          );
          over.push(`ORDER BY ${keys.join(', ')}`);
        }
        return { sql: `${call} OVER (${over.join(' ')})`, numeric };
      }
    }
  }

  /** One result of a CASE; `_all` is every THEN/ELSE result (dialects type values by them). */
  protected caseResult(x: Expr, _all: Expr[], ctx: ExprContext, depth: number): Compiled {
    return this.expr(x, ctx, depth + 1);
  }

  /** DATE_FORMAT's format: a value from the restricted pattern, still sent as a parameter. */
  protected dateFormat(arg: Expr): string {
    if (
      arg.kind !== 'value' ||
      typeof arg.value !== 'string' ||
      arg.value.length > DATE_FORMAT_MAX_LENGTH ||
      !DATE_FORMAT_PATTERN.test(arg.value)
    ) {
      invalid('DATE_FORMAT needs a format such as %Y-%m-%d (no quotes or backslashes)');
    }
    return this.bind(arg.value, false);
  }

  /**
   * Binds a literal. Numeric-looking text compared with a numeric expression is
   * sent as a number so it reads naturally (`age > 30`, not `age > '30'`);
   * values that would lose precision as a JS number stay as text and MySQL
   * converts them.
   */
  protected bind(value: Scalar, numeric: boolean): string {
    this.params.push(this.coerce(value, numeric));
    return `\u0000${this.params.length - 1}\u0000`;
  }

  /** The value as it will be bound: numeric-looking text becomes a number when `numeric`. */
  protected coerce(value: Scalar, numeric: boolean): Scalar {
    if (numeric && typeof value === 'string' && NUMERIC_LITERAL.test(value.trim())) {
      const n = Number(value);
      if (Number.isFinite(n) && String(n) === value.trim()) return n;
    }
    return value;
  }

  /** A nested SELECT for IN / EXISTS, in parentheses, laid out over several lines. */
  protected subquery(sub: SubquerySpec, ctx: ExprContext, selectOne: boolean): CompiledCore {
    const depth = ctx.scope.depth + 1;
    if (depth > QUERY_MAX_SUBQUERY_DEPTH) invalid('Subqueries are nested too deeply');
    const scope: Scope = { tables: new Map(), parent: ctx.scope, depth };
    return this.core(sub, scope, {
      selectOne,
      where: (inner) =>
        (sub.correlate ?? []).map((pair) => {
          const innerColumn = this.column(inner, pair.inner);
          if (!inner.parent) invalid('A correlated subquery needs an outer query');
          const outerColumn = this.column(inner.parent, pair.outer);
          return `${innerColumn.sql} = ${outerColumn.sql}`;
        }),
    });
  }

  protected wrap(core: CompiledCore): string {
    return `(\n${indent(core.sql, 4)}\n  )`;
  }

  protected condition(c: Condition, ctx: ExprContext): string {
    const left = this.operand(c.left, ctx, ctx.aggregates ? 'HAVING' : 'WHERE');
    const op = OPERATOR_SQL[c.operator];

    if (isNullOperator(c.operator)) return `${left.sql} ${op}`;
    if (isListOperator(c.operator)) {
      if (c.subquery) {
        const sub = this.subquery(c.subquery, ctx, false);
        if (sub.outputs.length !== 1) {
          invalid(
            `The ${op} subquery must return exactly one column; it returns ${sub.outputs.length}`,
          );
        }
        return `${left.sql} ${op} ${this.wrap(sub)}`;
      }
      if (!c.values?.length) invalid(`${op} needs at least one value`);
      return `${left.sql} ${op} (${c.values.map((v) => this.bind(v, left.numeric)).join(', ')})`;
    }
    if (isRangeOperator(c.operator)) {
      if (!c.range) invalid(`${op} needs two values`);
      return `${left.sql} ${op} ${this.bind(c.range[0], left.numeric)} AND ${this.bind(c.range[1], left.numeric)}`;
    }
    if (!c.right) invalid(`${op} needs a value`);
    if (c.right.kind === 'column') {
      if (!isComparisonOperator(c.operator)) invalid(`${op} needs a value, not a column`);
      return `${left.sql} ${op} ${this.column(ctx.scope, c.right.column).sql}`;
    }
    if (isTextMatchOperator(c.operator)) return this.textMatch(left, c.operator, c.right.value);
    if (c.operator === 'like' || c.operator === 'notLike' || c.operator === 'regexp') {
      return this.patternSql(left, c.operator, c.right.value);
    }
    // Patterns are always text, even against numeric columns.
    return `${left.sql} ${op} ${this.bind(c.right.value, left.numeric && isComparisonOperator(c.operator))}`;
  }

  protected exists(c: ExistsCondition, ctx: ExprContext): string {
    return `${c.not ? 'NOT EXISTS' : 'EXISTS'} ${this.wrap(this.subquery(c.subquery, ctx, true))}`;
  }

  protected jsonContains(c: JsonContainsCondition, ctx: ExprContext): string {
    const left = this.operand(c.left, ctx, 'WHERE');
    const call = this.jsonContainsSql(left, c.candidate, c.path);
    return c.not ? `NOT ${call}` : call;
  }

  /**
   * contains / starts with / ends with: the user's text is matched literally. `!` is the
   * escape character because, unlike a backslash, its meaning does not depend on the
   * NO_BACKSLASH_ESCAPES SQL mode. The pattern is a bound parameter like any value.
   */
  protected textMatch(left: Compiled, operator: Condition['operator'], value: Scalar): string {
    const literal = String(value).replace(/[!%_]/g, (ch) => `!${ch}`);
    const pattern =
      operator === 'startsWith'
        ? `${literal}%`
        : operator === 'endsWith'
          ? `%${literal}`
          : `%${literal}%`;
    return this.likeMatch(left, operator === 'notContains', pattern);
  }

  /** Renders a condition group, or null when it contains no conditions. */
  protected group(
    group: ConditionGroup,
    ctx: ExprContext,
    depth: number,
    top = false,
  ): string | null {
    if (depth > QUERY_MAX_CONDITION_DEPTH) invalid('Conditions are nested too deeply');
    const parts: string[] = [];
    for (const item of group.items) {
      if (item.kind === 'condition') {
        parts.push(this.condition(item, ctx));
      } else if (item.kind === 'exists') {
        parts.push(this.exists(item, ctx));
      } else if (item.kind === 'jsonContains') {
        parts.push(this.jsonContains(item, ctx));
      } else {
        const inner = this.group(item, ctx, depth + 1);
        // Parenthesise nested groups so precedence is always explicit.
        if (inner) parts.push(item.items.length > 1 ? `(${inner})` : inner);
      }
    }
    if (parts.length === 0) return null;
    const op = group.op === 'or' ? 'OR' : 'AND';
    return parts.join(top ? `\n  ${op} ` : ` ${op} `);
  }
}

// NUL never appears in generated SQL (identifiers reject it), so it safely delimits parameter slots.
// eslint-disable-next-line no-control-regex
const PLACEHOLDER = /\u0000(\d+)\u0000/g;

/** Compiles a validated QuerySpec against the schema of the database it targets. */
export interface CompileOptions {
  /**
   * Replaces the spec's LIMIT (and drops its OFFSET). Exports use it to read every
   * matching row up to their own cap; QuerySpec itself stays capped at 1,000 rows.
   */
  limit?: number;
  /**
   * The connected server's version. When known, features it lacks (window functions and
   * WITH before MySQL 8.0) are rejected with an explanation instead of a MySQL syntax error.
   */
  serverVersion?: string | null;
}

export function compileQuery(
  spec: QuerySpec,
  schema: DatabaseSchema,
  options: CompileOptions = {},
): CompiledQuery {
  if (options.limit !== undefined && (!Number.isSafeInteger(options.limit) || options.limit < 1)) {
    throw new AppError('VALIDATION_FAILED', 'Invalid row limit');
  }
  return new SqlCompiler(schema, options).compile(spec);
}
