import {
  SCALAR_FUNCTION_INFO,
  aggregateUnsupported,
  castUnsupported,
  toPgDateFormat,
  type AggregateExpr,
  type CastType,
  type ColumnRef,
  type CompiledQuery,
  type Condition,
  type DatabaseSchema,
  type Expr,
  type QueryEngine,
  type QuerySpec,
  type Scalar,
} from '@jarvis/shared';
import { pgQuote } from '../db/postgres.js';
import { AppError } from '../errors/app-error.js';
import {
  SqlCompiler,
  invalid,
  unsupported,
  type CompileOptions,
  type Compiled,
  type ExprContext,
  type OutputColumn,
} from './compiler.js';

/*
 * QuerySpec → PostgreSQL. The same validation and clause structure as the MySQL
 * compiler (compiler.ts), with PostgreSQL spellings:
 *
 *  - identifiers in double quotes (at most 63 bytes, which PostgreSQL would otherwise
 *    truncate silently), values as `$1…$n` in text order;
 *  - node-pg sends every value untyped. Compared with a column (`col = $1`) PostgreSQL
 *    gives the value the column's type, so comparisons stay untyped; inside functions
 *    and arithmetic, values get an explicit type (`$1::integer`, `$2::text`), since
 *    PostgreSQL cannot infer one there;
 *  - MySQL behaviour is kept where the two differ: CONCAT is NULL when any part is
 *    (`||`), `/` divides exactly and gives NULL for division by zero, LENGTH counts
 *    bytes, text matching is case-insensitive (ILIKE, ~*) as MySQL's default
 *    collations are, and works on numbers and dates through their text form;
 *  - JSON paths become SQL/JSON paths in strict mode (`$."a"[0]`), still bound, so a
 *    missing member is NULL as in MySQL; wildcard paths return the array of matches;
 *  - DATE_FORMAT becomes TO_CHAR with the format translated (toPgDateFormat), and
 *    GROUP_CONCAT becomes STRING_AGG.
 *
 * What has no faithful equivalent (CAST AS UNSIGNED, a few DATE_FORMAT specifiers,
 * BIT_XOR before PostgreSQL 14) is refused with a 400 that says why.
 */

/** PostgreSQL truncates longer identifiers, which could make two names collide. */
const PG_MAX_IDENTIFIER_BYTES = 63;

export function pgIdentifier(name: string): string {
  if (name.length === 0 || name.includes('\0')) {
    throw new AppError('VALIDATION_FAILED', 'Invalid identifier');
  }
  if (Buffer.byteLength(name, 'utf8') > PG_MAX_IDENTIFIER_BYTES) {
    throw new AppError(
      'VALIDATION_FAILED',
      `"${name}" is longer than PostgreSQL's ${PG_MAX_IDENTIFIER_BYTES}-byte limit for names`,
    );
  }
  return pgQuote(name);
}

const NUMERIC_TYPES = new Set([
  'smallint',
  'integer',
  'bigint',
  'numeric',
  'decimal',
  'real',
  'double precision',
  'money',
  'oid',
]);
const TEXT_TYPES = new Set(['text', 'varchar', 'char', 'character varying', 'character', 'name']);
const TEMPORAL_TYPES = new Set(['date', 'timestamp', 'timestamptz']);
/** Column types the JSON functions read: JSON itself, or text holding JSON. */
const JSON_SOURCE_TYPES = new Set(['json', 'jsonb', ...TEXT_TYPES]);
const INT4_MAX = 2_147_483_647;

const CAST_TARGET: Record<Exclude<CastType, 'decimal' | 'unsigned'>, string> = {
  signed: 'bigint',
  char: 'text',
  date: 'date',
  datetime: 'timestamp',
  time: 'time',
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

const EXTRACT_FIELD = { YEAR: 'YEAR', MONTH: 'MONTH', DAY: 'DAY' } as const;

/** `$.a.items[0]` → `strict $."a"."items"[0]`; member names are restricted, so quoting is safe. */
export function toPgJsonPath(path: string): { path: string; wildcard: boolean } {
  let out = 'strict $';
  let wildcard = false;
  const rest = path.slice(1);
  const re = /\.([A-Za-z_$][A-Za-z0-9_$]*|\*)|\[(\d{1,9}|\*|last)\]/g;
  for (let m = re.exec(rest); m; m = re.exec(rest)) {
    if (m[1] === '*' || m[2] === '*') wildcard = true;
    if (m[1] !== undefined) out += m[1] === '*' ? '.*' : `."${m[1]}"`;
    else out += `[${m[2]}]`;
  }
  return { path: out, wildcard };
}

class PgCompiler extends SqlCompiler {
  protected override readonly engine: QueryEngine = 'postgres';

  protected override q(name: string): string {
    return pgIdentifier(name);
  }

  /** Quoted aliases are case-sensitive in PostgreSQL: write the one the table was given. */
  protected override aliasText(_ref: ColumnRef, source: { alias: string }): string {
    return source.alias;
  }

  protected override isNumericType(dataType: string): boolean {
    return NUMERIC_TYPES.has(dataType);
  }

  protected override isJsonSource(dataType: string): boolean {
    return JSON_SOURCE_TYPES.has(dataType);
  }

  protected override placeholder(position: number): string {
    return `$${position}`;
  }

  /**
   * Every value is written as a quoted literal, never a bare number: a quoted literal is
   * untyped like the bound parameter, so `varchar_col = '30'` behaves as it does bound.
   * E'' (backslashes doubled) reads the same whatever standard_conforming_strings is.
   */
  protected override displayValue(value: Scalar): string {
    const text = String(value);
    const quoted = text.replace(/'/g, "''");
    return text.includes('\\') ? `E'${quoted.replace(/\\/g, '\\\\')}'` : `'${quoted}'`;
  }

  // ── Values and types ───────────────────────────────────────────────────

  /** A value with an explicit type, for places PostgreSQL cannot infer one. */
  private typed(value: Scalar, numericHint: boolean): Compiled {
    const bound = this.coerce(value, numericHint);
    const slot = this.bind(bound, false);
    if (typeof bound === 'number') {
      const type = !Number.isInteger(bound)
        ? 'numeric'
        : Math.abs(bound) <= INT4_MAX
          ? 'integer'
          : 'bigint';
      return { sql: `${slot}::${type}`, numeric: true, type };
    }
    if (typeof bound === 'boolean')
      return { sql: `${slot}::boolean`, numeric: false, type: 'boolean' };
    return { sql: `${slot}::text`, numeric: false, type: 'text' };
  }

  protected override value(value: Scalar, numericHint: boolean): Compiled {
    return this.typed(value, numericHint);
  }

  /** An argument meant to be `type`: a value is bound as one, anything else converted. */
  private as(
    arg: Expr,
    type: string,
    ctx: ExprContext,
    depth: number,
    accepts: Set<string>,
  ): string {
    if (arg.kind === 'value') {
      const bound = this.coerce(arg.value, type === 'integer' || type === 'numeric');
      return `${this.bind(bound, false)}::${type}`;
    }
    const compiled = this.expr(arg, ctx, depth + 1, type === 'integer' || type === 'numeric');
    return compiled.type !== undefined && accepts.has(compiled.type)
      ? compiled.sql
      : `CAST(${compiled.sql} AS ${type})`;
  }

  private text(arg: Expr, ctx: ExprContext, depth: number): string {
    return this.as(arg, 'text', ctx, depth, TEXT_TYPES);
  }

  private textOf(compiled: Compiled): string {
    return compiled.type !== undefined && TEXT_TYPES.has(compiled.type)
      ? compiled.sql
      : `CAST(${compiled.sql} AS text)`;
  }

  /**
   * Arguments whose type should follow their siblings (COALESCE, CASE results): values
   * stay untyped when another argument has a type, so `COALESCE(created_at, '2020-01-01')`
   * reads the text as a timestamp, as MySQL would.
   */
  private sharedType(args: Expr[], ctx: ExprContext, depth: number): Compiled[] {
    const anyTyped = args.some((a) => a.kind !== 'value');
    return args.map((arg) =>
      arg.kind === 'value' && anyTyped
        ? { sql: this.bind(arg.value, false), numeric: typeof arg.value === 'number' }
        : this.expr(arg, ctx, depth + 1),
    );
  }

  protected override caseResult(x: Expr, all: Expr[], ctx: ExprContext, depth: number): Compiled {
    if (x.kind === 'value' && all.some((a) => a.kind !== 'value')) {
      return { sql: this.bind(x.value, false), numeric: typeof x.value === 'number' };
    }
    return this.expr(x, ctx, depth + 1);
  }

  // ── Functions ──────────────────────────────────────────────────────────

  protected override functionCall(
    e: Extract<Expr, { kind: 'function' }>,
    ctx: ExprContext,
    depth: number,
  ): Compiled {
    const info = SCALAR_FUNCTION_INFO[e.fn];
    const [a, b, c] = e.args;
    const int = (x: Expr) => this.as(x, 'integer', ctx, depth, new Set(['smallint', 'integer']));
    const num = (x: Expr) => this.as(x, 'numeric', ctx, depth, NUMERIC_TYPES);
    const moment = (x: Expr) => this.as(x, 'timestamp', ctx, depth, TEMPORAL_TYPES);
    const date = (x: Expr) => this.as(x, 'date', ctx, depth, new Set(['date']));
    const text = (x: Expr) => this.text(x, ctx, depth);
    const out = (sql: string, type: string): Compiled => ({ sql, numeric: info.numeric, type });

    switch (e.fn) {
      case 'CONCAT':
        // `||` is NULL when any part is NULL, like MySQL's CONCAT (PostgreSQL's concat() skips NULLs).
        return out(
          e.args.length === 1 ? text(a!) : `(${e.args.map((x) => text(x)).join(' || ')})`,
          'text',
        );
      case 'UPPER':
      case 'LOWER':
      case 'TRIM':
        return out(`${e.fn}(${text(a!)})`, 'text');
      case 'SUBSTRING':
        return out(`SUBSTR(${[text(a!), int(b!), ...(c ? [int(c)] : [])].join(', ')})`, 'text');
      case 'LENGTH':
        // MySQL's LENGTH counts bytes.
        return out(`OCTET_LENGTH(${text(a!)})`, 'integer');
      case 'CHAR_LENGTH':
        return out(`CHAR_LENGTH(${text(a!)})`, 'integer');
      case 'REPLACE':
        return out(`REPLACE(${text(a!)}, ${text(b!)}, ${text(c!)})`, 'text');
      case 'COALESCE':
      case 'IFNULL': {
        const args = this.sharedType(e.args, ctx, depth);
        return {
          sql: `COALESCE(${args.map((x) => x.sql).join(', ')})`,
          numeric: args.every((x) => x.numeric),
          type: args.find((x) => x.type !== undefined)?.type,
        };
      }
      case 'ROUND':
        // round(x, n) exists for numeric only.
        return b
          ? out(
              `ROUND(${this.as(a!, 'numeric', ctx, depth, new Set(['numeric']))}, ${int(b)})`,
              'numeric',
            )
          : out(`ROUND(${num(a!)})`, 'numeric');
      case 'ABS':
      case 'CEIL':
      case 'FLOOR':
        return out(`${e.fn}(${num(a!)})`, 'numeric');
      case 'DATE':
        return out(a!.kind === 'value' ? date(a!) : `CAST(${moment(a!)} AS date)`, 'date');
      case 'YEAR':
      case 'MONTH':
      case 'DAY':
        return out(
          `CAST(EXTRACT(${EXTRACT_FIELD[e.fn]} FROM ${moment(a!)}) AS integer)`,
          'integer',
        );
      case 'DATE_FORMAT': {
        // TO_CHAR also formats times and intervals; only other types become timestamps.
        const formattable = new Set([...TEMPORAL_TYPES, 'time', 'timetz', 'interval']);
        const source = this.as(a!, 'timestamp', ctx, depth, formattable);
        return out(`TO_CHAR(${source}, ${this.dateFormat(b!)}::text)`, 'text');
      }
      case 'DATEDIFF':
        // date - date is a whole number of days, as DATEDIFF is.
        return out(`(${date(a!)} - ${date(b!)})`, 'integer');
      case 'NOW':
        return out('LOCALTIMESTAMP', 'timestamp');
      case 'CURDATE':
        return out('CURRENT_DATE', 'date');
    }
  }

  /** The DATE_FORMAT format, checked like MySQL's and translated to TO_CHAR's. */
  protected override dateFormat(arg: Expr): string {
    const slot = super.dateFormat(arg);
    const index = this.params.length - 1;
    const translated = toPgDateFormat(String(this.params[index]));
    if (!translated.ok) {
      unsupported(
        `DATE_FORMAT's ${translated.specifier} has no PostgreSQL equivalent; choose another format.`,
      );
    }
    this.params[index] = translated.format;
    return slot;
  }

  protected override arithmeticSql(
    op: Extract<Expr, { kind: 'arithmetic' }>['op'],
    left: Compiled,
    right: Compiled,
  ): string {
    if (op === 'divide') {
      // MySQL divides exactly (5 / 2 = 2.5) and gives NULL for division by zero.
      const l = left.type === 'numeric' ? left.sql : `CAST(${left.sql} AS numeric)`;
      return `(${l} / NULLIF(${right.sql}, 0))`;
    }
    return `(${left.sql} ${{ add: '+', subtract: '-', multiply: '*' }[op]} ${right.sql})`;
  }

  protected override castSql(inner: Compiled, as: CastType, scale: number | undefined): string {
    const refused = castUnsupported('postgres', as);
    if (refused) unsupported(refused);
    if (as === 'decimal') return `CAST(${inner.sql} AS NUMERIC(65, ${Math.trunc(scale ?? 2)}))`;
    return `CAST(${inner.sql} AS ${CAST_TARGET[as as keyof typeof CAST_TARGET]})`;
  }

  // ── Aggregates ─────────────────────────────────────────────────────────

  protected override aggregateSql(agg: AggregateExpr, inner: Compiled | null): Compiled {
    const refused = aggregateUnsupported('postgres', agg.fn, this.options.serverVersion);
    if (refused) unsupported(refused);
    const distinct = agg.distinct ? 'DISTINCT ' : '';
    if (agg.fn === 'GROUP_CONCAT') {
      // The separator pattern (no quotes, backslashes or NUL) makes this literal safe.
      const separator = agg.separator ?? ',';
      return {
        sql: `STRING_AGG(${distinct}${this.textOf(inner!)}, '${separator}')`,
        numeric: false,
        type: 'text',
      };
    }
    return {
      sql: `${agg.fn}(${distinct}${inner ? inner.sql : '*'})`,
      numeric: NUMERIC_AGGREGATES.has(agg.fn) || (inner?.numeric ?? false),
      type:
        agg.fn === 'COUNT'
          ? 'bigint'
          : agg.fn === 'MIN' || agg.fn === 'MAX'
            ? inner?.type
            : undefined,
    };
  }

  /**
   * PostgreSQL names every unnamed COUNT column "count". Name it as the builder labels
   * it (`COUNT(o.id)`), like MySQL's column header, so a UNION can be sorted by it.
   */
  protected override unnamedAggregate(agg: AggregateExpr): { name: string; alias?: string } {
    const target = agg.column ? `${agg.column.table}.${agg.column.column}` : '*';
    const name = `${agg.fn}(${agg.distinct ? 'DISTINCT ' : ''}${target})`;
    return Buffer.byteLength(name, 'utf8') <= PG_MAX_IDENTIFIER_BYTES
      ? { name, alias: name }
      : { name };
  }

  protected override outputRef(output: OutputColumn, position: number): string {
    // An unnamed output too long to alias is sorted by its position.
    return output.named || this.isAliasable(output.name) ? this.q(output.name) : String(position);
  }

  private isAliasable(name: string): boolean {
    return Buffer.byteLength(name, 'utf8') <= PG_MAX_IDENTIFIER_BYTES;
  }

  // ── JSON ───────────────────────────────────────────────────────────────

  private jsonb(compiled: Compiled): string {
    return compiled.type === 'jsonb' ? compiled.sql : `CAST(${compiled.sql} AS jsonb)`;
  }

  protected override jsonExtract(column: Compiled, path: string, unquote: boolean): string {
    const pg = toPgJsonPath(path);
    const target = this.jsonb(column);
    const slot = this.bind(pg.path, false);
    // `'{}', true`: no path variables, and structural errors (a missing member) give NULL.
    const value = pg.wildcard
      ? `NULLIF(JSONB_PATH_QUERY_ARRAY(${target}, ${slot}::jsonpath, '{}', true), '[]')`
      : `JSONB_PATH_QUERY_FIRST(${target}, ${slot}::jsonpath, '{}', true)`;
    return unquote ? `(${value} #>> '{}')` : value;
  }

  protected override jsonContainsSql(
    left: Compiled,
    candidate: string,
    path: string | undefined,
  ): string {
    const target =
      path === undefined
        ? this.jsonb(left)
        : `JSONB_PATH_QUERY_FIRST(${this.jsonb(left)}, ${this.bind(toPgJsonPath(path).path, false)}::jsonpath, '{}', true)`;
    return `(${target} @> ${this.bind(candidate, false)}::jsonb)`;
  }

  // ── Text matching ──────────────────────────────────────────────────────

  protected override patternSql(
    left: Compiled,
    operator: Condition['operator'],
    value: Scalar,
  ): string {
    const op = operator === 'regexp' ? '~*' : operator === 'notLike' ? 'NOT ILIKE' : 'ILIKE';
    return `${this.textOf(left)} ${op} ${this.bind(String(value), false)}`;
  }

  protected override likeMatch(left: Compiled, not: boolean, pattern: string): string {
    return `${this.textOf(left)} ${not ? 'NOT ' : ''}ILIKE ${this.bind(pattern, false)} ESCAPE '!'`;
  }
}

/** Compiles a validated QuerySpec to PostgreSQL against the schema it targets. */
export function compilePgQuery(
  spec: QuerySpec,
  schema: DatabaseSchema,
  options: CompileOptions = {},
): CompiledQuery {
  if (options.limit !== undefined && (!Number.isSafeInteger(options.limit) || options.limit < 1)) {
    invalid('Invalid row limit');
  }
  return new PgCompiler(schema, options).compile(spec);
}
