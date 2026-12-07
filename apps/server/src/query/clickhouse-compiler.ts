import type {
  CastType,
  CompiledQuery,
  Condition,
  DatabaseSchema,
  QuerySpec,
  Scalar,
} from '@jarvis/shared';
import { chLiteral, chQuote, inlineParams } from '../db/clickhouse.js';
import { AppError } from '../errors/app-error.js';
import { SqlCompiler, unsupported, type Compiled, type CompileOptions } from './compiler.js';

const CLICKHOUSE_CAST: Record<CastType, string> = {
  signed: 'Int64',
  unsigned: 'UInt64',
  decimal: 'Decimal',
  char: 'String',
  date: 'Date',
  datetime: 'DateTime',
  time: 'String',
};

const NUMERIC = /^(U?Int(8|16|32|64|128|256)|Float(32|64)|BFloat16|Decimal(32|64|128|256)?)$/;

/**
 * The visual builder (and the Workshop's Browse mode) for ClickHouse: the MySQL
 * compiler, with ClickHouse's spelling where the two differ. Values are inlined as
 * escaped ClickHouse literals, since ClickHouse's HTTP interface has no `?` binding.
 */
class ClickHouseCompiler extends SqlCompiler {
  protected override q(name: string): string {
    return chQuote(name);
  }

  protected override isNumericType(dataType: string): boolean {
    return NUMERIC.test(dataType);
  }

  protected override displayValue(value: Scalar): string {
    return chLiteral(value);
  }

  protected override castSql(inner: Compiled, as: CastType, scale: number | undefined): string {
    const type = as === 'decimal' ? `Decimal(38, ${Math.trunc(scale ?? 2)})` : CLICKHOUSE_CAST[as];
    return `CAST(${inner.sql} AS ${type})`;
  }

  protected override jsonExtract(column: Compiled, path: string, unquote: boolean): string {
    // SQL-standard JSON functions: JSON_VALUE returns the scalar as text, JSON_QUERY the JSON.
    return `${unquote ? 'JSON_VALUE' : 'JSON_QUERY'}(${column.sql}, ${this.bind(path, false)})`;
  }

  protected override patternSql(
    left: Compiled,
    operator: Condition['operator'],
    value: Scalar,
  ): string {
    if (operator === 'regexp') return `match(${left.sql}, ${this.bind(value, false)})`;
    return super.patternSql(left, operator, value);
  }

  /**
   * ClickHouse LIKE has no ESCAPE clause: a backslash escapes `%` and `_`. The pattern
   * arrives escaped with `!` (the MySQL compiler's choice) and is translated.
   */
  protected override likeMatch(left: Compiled, not: boolean, pattern: string): string {
    const translated = pattern
      .replace(/\\/g, '\\\\')
      .replace(/!([!%_])/g, (_, ch: string) => (ch === '!' ? '!' : `\\${ch}`));
    return `${left.sql} ${not ? 'NOT ' : ''}LIKE ${this.bind(translated, false)}`;
  }

  protected override jsonContainsSql(): string {
    unsupported(
      'ClickHouse has no JSON_CONTAINS; filter on a JSON path with "JSON value" instead.',
    );
  }
}

export function compileClickHouseQuery(
  spec: QuerySpec,
  schema: DatabaseSchema,
  options: CompileOptions = {},
): CompiledQuery {
  if (options.limit !== undefined && (!Number.isSafeInteger(options.limit) || options.limit < 1)) {
    throw new AppError('VALIDATION_FAILED', 'Invalid row limit');
  }
  const compiled = new ClickHouseCompiler(schema, options).compile(spec);
  // What runs is exactly what is shown: the values are inlined.
  const sql = inlineParams(compiled.sql, compiled.params);
  return { sql, params: [], displaySql: sql };
}
