import type { ColumnInfo, DatabaseSchema, Expr, QuerySpec, TableInfo } from '@jarvis/shared';
import { querySpecSchema, toPgDateFormat } from '@jarvis/shared';
import { describe, expect, it } from 'vitest';
import { type AppError } from '../errors/app-error.js';
import { compilePgQuery, toPgJsonPath } from './pg-compiler.js';

function column(name: string, dataType = 'text'): ColumnInfo {
  return {
    name,
    position: 1,
    dataType,
    columnType: dataType,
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
  };
}

function table(name: string, columns: ColumnInfo[]): TableInfo {
  return {
    name,
    type: 'table',
    engine: null,
    rowEstimate: 0,
    dataBytes: 0,
    indexBytes: 0,
    collation: null,
    comment: '',
    createdAt: null,
    updatedAt: null,
    autoIncrement: null,
    columns,
    primaryKey: ['id'],
    indexes: [],
    foreignKeys: [],
    checks: [],
  };
}

const schema: DatabaseSchema = {
  database: 'shop',
  tables: [
    table('heroes', [
      column('id', 'integer'),
      column('name'),
      column('alias', 'varchar'),
      column('profile', 'jsonb'),
      column('joined_on', 'date'),
      column('powers', 'text[]'),
    ]),
    table('suits', [
      column('id', 'integer'),
      column('hero_id', 'integer'),
      column('mark'),
      column('weight_kg', 'numeric'),
      column('made_at', 'timestamptz'),
    ]),
    table('Odd"Name', [column('id', 'bigint'), column('we"ird')]),
  ],
  relationships: [],
  routines: [],
  triggers: [],
  loadedAt: '',
};

const col = (table: string, name: string) => ({ table, column: name });
const colOp = (table: string, name: string) => ({
  kind: 'column' as const,
  column: col(table, name),
});
const colExpr = (table: string, name: string): Expr => ({
  kind: 'column',
  column: col(table, name),
});
const val = (value: string | number | boolean): Expr => ({ kind: 'value', value });
const fn = (name: string, ...args: Expr[]): Expr =>
  ({ kind: 'function', fn: name, args }) as unknown as Expr;

function spec(overrides: Partial<QuerySpec> = {}): QuerySpec {
  return querySpecSchema.parse({
    distinct: false,
    from: { table: 'heroes', alias: 'h' },
    joins: [],
    select: [],
    where: null,
    groupBy: [],
    having: null,
    orderBy: [],
    limit: 100,
    offset: 0,
    ...overrides,
  });
}

const compile = (overrides: Partial<QuerySpec> = {}, serverVersion?: string) =>
  compilePgQuery(spec(overrides), schema, { serverVersion });

/** The SQL of one computed column `x`. */
const exprSql = (expr: Expr) => {
  const { sql, params } = compile({ select: [{ kind: 'expression', expr, alias: 'x' }] });
  return {
    sql: sql
      .split('\n')[1]!
      .trim()
      .replace(/ AS "x",?$/, ''),
    params,
  };
};

const refusal = (run: () => unknown) => {
  try {
    run();
  } catch (error) {
    return error as AppError;
  }
  throw new Error('expected the compiler to refuse');
};

describe('compilePgQuery', () => {
  it('quotes identifiers with double quotes and qualifies tables by schema', () => {
    expect(compile()).toEqual({
      sql: 'SELECT\n  *\nFROM "shop"."heroes" AS "h"\nLIMIT 100',
      params: [],
      displaySql: 'SELECT\n  *\nFROM "shop"."heroes" AS "h"\nLIMIT 100',
    });
    const odd = compile({
      from: { table: 'Odd"Name', alias: 'o' },
      select: [{ kind: 'column', column: col('o', 'we"ird') }],
    });
    expect(odd.sql).toContain('"o"."we""ird"');
    expect(odd.sql).toContain('FROM "shop"."Odd""Name" AS "o"');
  });

  it('writes the alias as the table was given it (quoted aliases are case-sensitive)', () => {
    const { sql } = compile({
      from: { table: 'heroes', alias: 'H' },
      select: [{ kind: 'column', column: col('h', 'name') }],
    });
    expect(sql).toContain('"H"."name"');
  });

  it('refuses names PostgreSQL would truncate', () => {
    const long = 'a'.repeat(64);
    const error = refusal(() => compile({ from: { table: 'heroes', alias: long } }));
    expect(error.code).toBe('VALIDATION_FAILED');
    expect(error.message).toMatch(/63-byte/);
  });

  it('numbers parameters $1…$n in text order, across WHERE, subqueries, CTEs and UNION', () => {
    const result = compile({
      with: [
        {
          name: 'big',
          query: {
            distinct: false,
            from: { table: 'suits', alias: 's' },
            joins: [],
            select: [
              { kind: 'column', column: col('s', 'hero_id') },
              { kind: 'column', column: col('s', 'mark') },
            ],
            where: {
              kind: 'group',
              op: 'and',
              items: [
                {
                  kind: 'condition',
                  left: colOp('s', 'weight_kg'),
                  operator: 'gt',
                  right: { kind: 'value', value: '20' },
                },
              ],
            },
            groupBy: [],
            having: null,
          },
        },
      ],
      from: { table: 'big', alias: 'b' },
      select: [
        { kind: 'column', column: col('b', 'hero_id') },
        { kind: 'column', column: col('b', 'mark') },
      ],
      where: {
        kind: 'group',
        op: 'and',
        items: [
          {
            kind: 'condition',
            left: colOp('b', 'hero_id'),
            operator: 'in',
            subquery: {
              distinct: false,
              from: { table: 'heroes', alias: 'h2' },
              joins: [],
              select: [{ kind: 'column', column: col('h2', 'id') }],
              where: {
                kind: 'group',
                op: 'and',
                items: [
                  {
                    kind: 'condition',
                    left: colOp('h2', 'name'),
                    operator: 'startsWith',
                    right: { kind: 'value', value: '50%_off!' },
                  },
                ],
              },
              groupBy: [],
              having: null,
            },
          },
        ],
      },
      union: [
        {
          all: false,
          query: {
            distinct: false,
            from: { table: 'suits', alias: 's3' },
            joins: [],
            select: [
              { kind: 'column', column: col('s3', 'hero_id') },
              { kind: 'column', column: col('s3', 'mark') },
            ],
            where: {
              kind: 'group',
              op: 'and',
              items: [
                {
                  kind: 'condition',
                  left: colOp('s3', 'mark'),
                  operator: 'eq',
                  right: { kind: 'value', value: "O'Brien" },
                },
              ],
            },
            groupBy: [],
            having: null,
          },
        },
      ],
      orderBy: [{ expr: { kind: 'output', name: 'mark' }, direction: 'asc' }],
      limit: 10,
      offset: 20,
    });
    expect(result.sql).toBe(
      [
        'WITH "big" AS (',
        '  SELECT',
        '    "s"."hero_id",',
        '    "s"."mark"',
        '  FROM "shop"."suits" AS "s"',
        '  WHERE "s"."weight_kg" > $1',
        ')',
        'SELECT',
        '  "b"."hero_id",',
        '  "b"."mark"',
        'FROM "big" AS "b"',
        'WHERE "b"."hero_id" IN (',
        '    SELECT',
        '      "h2"."id"',
        '    FROM "shop"."heroes" AS "h2"',
        `    WHERE "h2"."name" ILIKE $2 ESCAPE '!'`,
        '  )',
        'UNION',
        'SELECT',
        '  "s3"."hero_id",',
        '  "s3"."mark"',
        'FROM "shop"."suits" AS "s3"',
        'WHERE "s3"."mark" = $3',
        'ORDER BY "mark" ASC',
        'LIMIT 10 OFFSET 20',
      ].join('\n'),
    );
    expect(result.params).toEqual([20, '50!%!_off!!%', "O'Brien"]);
    // Inline values are always quoted literals, so they stay untyped like the parameters.
    expect(result.displaySql).toContain(`"s"."weight_kg" > '20'`);
    expect(result.displaySql).toContain(`"s3"."mark" = 'O''Brien'`);
  });

  it('writes backslashes in display values as E-strings', () => {
    const { displaySql } = compile({
      where: {
        kind: 'group',
        op: 'and',
        items: [
          {
            kind: 'condition',
            left: colOp('h', 'name'),
            operator: 'eq',
            right: { kind: 'value', value: "a\\b'c" },
          },
        ],
      },
    });
    expect(displaySql).toContain(`"h"."name" = E'a\\\\b''c'`);
  });

  it('compiles joins, aggregates, GROUP BY, HAVING and DISTINCT', () => {
    const { sql, params } = compile({
      distinct: true,
      joins: [
        {
          type: 'left',
          table: 'suits',
          alias: 's',
          on: [{ left: col('s', 'hero_id'), operator: 'eq', right: col('h', 'id') }],
        },
        { type: 'cross', table: 'Odd"Name', alias: 'o', on: [] },
      ],
      select: [
        { kind: 'column', column: col('h', 'name') },
        { kind: 'aggregate', aggregate: { fn: 'COUNT', column: null, distinct: false } },
        {
          kind: 'aggregate',
          aggregate: { fn: 'SUM', column: col('s', 'weight_kg'), distinct: false },
          alias: 'total',
        },
        {
          kind: 'aggregate',
          aggregate: {
            fn: 'GROUP_CONCAT',
            column: col('s', 'mark'),
            distinct: true,
            separator: ' | ',
          },
          alias: 'marks',
        },
        {
          kind: 'aggregate',
          aggregate: { fn: 'GROUP_CONCAT', column: col('s', 'id'), distinct: false },
          alias: 'ids',
        },
      ],
      groupBy: [col('h', 'name')],
      having: {
        kind: 'group',
        op: 'and',
        items: [
          {
            kind: 'condition',
            left: {
              kind: 'aggregate',
              aggregate: { fn: 'COUNT', column: col('s', 'id'), distinct: true },
            },
            operator: 'gte',
            right: { kind: 'value', value: '2' },
          },
        ],
      },
    });
    expect(sql).toContain('SELECT DISTINCT');
    expect(sql).toContain('LEFT JOIN "shop"."suits" AS "s" ON "s"."hero_id" = "h"."id"');
    expect(sql).toContain('CROSS JOIN "shop"."Odd""Name" AS "o"');
    // PostgreSQL would call it "count"; it gets the builder's label instead.
    expect(sql).toContain('COUNT(*) AS "COUNT(*)"');
    expect(sql).toContain('SUM("s"."weight_kg") AS "total"');
    expect(sql).toContain(`STRING_AGG(DISTINCT "s"."mark", ' | ') AS "marks"`);
    expect(sql).toContain(`STRING_AGG(CAST("s"."id" AS text), ',') AS "ids"`);
    expect(sql).toContain('GROUP BY "h"."name"');
    expect(sql).toContain('HAVING COUNT(DISTINCT "s"."id") >= $1');
    expect(params).toEqual([2]);
  });

  it('sorts a UNION by an unnamed aggregate through its label', () => {
    const core = {
      distinct: false,
      from: { table: 'suits', alias: 's' },
      joins: [],
      select: [
        {
          kind: 'aggregate' as const,
          aggregate: { fn: 'MAX' as const, column: col('s', 'weight_kg'), distinct: false },
        },
      ],
      where: null,
      groupBy: [],
      having: null,
    };
    const { sql } = compile({
      ...core,
      union: [{ all: true, query: core }],
      orderBy: [{ expr: { kind: 'output', name: 'MAX(s.weight_kg)' }, direction: 'desc' }],
    });
    expect(sql).toContain('MAX("s"."weight_kg") AS "MAX(s.weight_kg)"');
    expect(sql).toContain('UNION ALL');
    expect(sql).toContain('ORDER BY "MAX(s.weight_kg)" DESC');
  });

  it('matches text case-insensitively, through the text form of other types', () => {
    const where = (operator: string, value: string, column = 'name') =>
      compile({
        where: {
          kind: 'group',
          op: 'or',
          items: [
            {
              kind: 'condition',
              left: colOp('h', column),
              operator: operator as 'like',
              right: { kind: 'value', value },
            },
          ],
        },
      });
    expect(where('like', 'T%').sql).toContain('WHERE "h"."name" ILIKE $1');
    expect(where('notLike', 'T%').sql).toContain('WHERE "h"."name" NOT ILIKE $1');
    expect(where('regexp', '^t').sql).toContain('WHERE "h"."name" ~* $1');
    const contains = where('contains', '1', 'id');
    expect(contains.sql).toContain(`WHERE CAST("h"."id" AS text) ILIKE $1 ESCAPE '!'`);
    expect(contains.params).toEqual(['%1%']);
    expect(where('notContains', 'a_b', 'alias').sql).toContain(
      `"h"."alias" NOT ILIKE $1 ESCAPE '!'`,
    );
    expect(where('notContains', 'a_b', 'alias').params).toEqual(['%a!_b%']);
    expect(where('endsWith', 'x', 'joined_on').sql).toContain(
      'CAST("h"."joined_on" AS text) ILIKE',
    );
  });

  it('keeps comparisons, lists, ranges and NULL tests untyped so the column decides', () => {
    const { sql, params } = compile({
      where: {
        kind: 'group',
        op: 'and',
        items: [
          { kind: 'condition', left: colOp('h', 'id'), operator: 'in', values: ['1', '2'] },
          {
            kind: 'condition',
            left: colOp('h', 'joined_on'),
            operator: 'between',
            range: ['2026-01-01', '2026-12-31'],
          },
          { kind: 'condition', left: colOp('h', 'profile'), operator: 'isNotNull' },
          {
            kind: 'group',
            op: 'or',
            items: [
              {
                kind: 'condition',
                left: colOp('h', 'name'),
                operator: 'neq',
                right: { kind: 'column', column: col('h', 'alias') },
              },
              {
                kind: 'condition',
                left: colOp('h', 'id'),
                operator: 'lte',
                right: { kind: 'value', value: '9007199254740993' },
              },
            ],
          },
        ],
      },
    });
    expect(sql).toContain('WHERE "h"."id" IN ($1, $2)');
    expect(sql).toContain('AND "h"."joined_on" BETWEEN $3 AND $4');
    expect(sql).toContain('AND "h"."profile" IS NOT NULL');
    expect(sql).toContain('AND ("h"."name" <> "h"."alias" OR "h"."id" <= $5)');
    // Too big for a JS number: stays text, PostgreSQL reads it exactly.
    expect(params).toEqual([1, 2, '2026-01-01', '2026-12-31', '9007199254740993']);
  });

  it('compiles EXISTS with correlation, and NOT EXISTS', () => {
    const { sql } = compile({
      where: {
        kind: 'group',
        op: 'and',
        items: [
          {
            kind: 'exists',
            not: true,
            subquery: {
              distinct: false,
              from: { table: 'suits', alias: 's' },
              joins: [],
              select: [],
              where: null,
              groupBy: [],
              having: null,
              correlate: [{ inner: col('s', 'hero_id'), outer: col('h', 'id') }],
            },
          },
        ],
      },
    });
    expect(sql).toContain(
      'WHERE NOT EXISTS (\n    SELECT\n      1\n    FROM "shop"."suits" AS "s"\n    WHERE "s"."hero_id" = "h"."id"\n  )',
    );
  });

  describe('scalar functions', () => {
    it('types values and converts arguments as PostgreSQL needs', () => {
      expect(exprSql(fn('CONCAT', colExpr('h', 'name'), val(' / '), colExpr('h', 'id'))).sql).toBe(
        '("h"."name" || $1::text || CAST("h"."id" AS text))',
      );
      expect(exprSql(fn('CONCAT', colExpr('h', 'id'))).sql).toBe('CAST("h"."id" AS text)');
      expect(exprSql(fn('UPPER', colExpr('h', 'alias'))).sql).toBe('UPPER("h"."alias")');
      expect(exprSql(fn('LOWER', colExpr('h', 'id'))).sql).toBe('LOWER(CAST("h"."id" AS text))');
      expect(exprSql(fn('TRIM', colExpr('h', 'name'))).sql).toBe('TRIM("h"."name")');
      const sub = exprSql(fn('SUBSTRING', colExpr('h', 'name'), val('2'), val(3)));
      expect(sub.sql).toBe('SUBSTR("h"."name", $1::integer, $2::integer)');
      expect(sub.params).toEqual([2, 3]);
      expect(exprSql(fn('LENGTH', colExpr('h', 'name'))).sql).toBe('OCTET_LENGTH("h"."name")');
      expect(exprSql(fn('CHAR_LENGTH', colExpr('h', 'name'))).sql).toBe('CHAR_LENGTH("h"."name")');
      expect(exprSql(fn('REPLACE', colExpr('h', 'name'), val('a'), val('b'))).sql).toBe(
        'REPLACE("h"."name", $1::text, $2::text)',
      );
    });

    it('leaves COALESCE fallbacks untyped so they take the column type', () => {
      expect(exprSql(fn('COALESCE', colExpr('h', 'joined_on'), val('2020-01-01'))).sql).toBe(
        'COALESCE("h"."joined_on", $1)',
      );
      expect(exprSql(fn('IFNULL', colExpr('h', 'alias'), val('none'))).sql).toBe(
        'COALESCE("h"."alias", $1)',
      );
      expect(exprSql(fn('COALESCE', val('a'), val(1))).sql).toBe('COALESCE($1::text, $2::integer)');
    });

    it('compiles numeric functions', () => {
      expect(exprSql(fn('ROUND', colExpr('h', 'id'))).sql).toBe('ROUND("h"."id")');
      expect(exprSql(fn('ROUND', colExpr('h', 'id'), val('2'))).sql).toBe(
        'ROUND(CAST("h"."id" AS numeric), $1::integer)',
      );
      expect(exprSql(fn('ABS', val('-2.5'))).sql).toBe('ABS($1::numeric)');
      expect(exprSql(fn('ABS', val('-2.5'))).params).toEqual([-2.5]);
      expect(exprSql(fn('CEIL', colExpr('h', 'id'))).sql).toBe('CEIL("h"."id")');
      expect(exprSql(fn('FLOOR', colExpr('h', 'name'))).sql).toBe(
        'FLOOR(CAST("h"."name" AS numeric))',
      );
    });

    it('compiles date functions', () => {
      expect(exprSql(fn('DATE', colExpr('h', 'joined_on'))).sql).toBe(
        'CAST("h"."joined_on" AS date)',
      );
      expect(exprSql(fn('DATE', val('2026-01-02 10:00'))).sql).toBe('$1::date');
      expect(exprSql(fn('YEAR', colExpr('h', 'joined_on'))).sql).toBe(
        'CAST(EXTRACT(YEAR FROM "h"."joined_on") AS integer)',
      );
      expect(exprSql(fn('MONTH', colExpr('h', 'name'))).sql).toBe(
        'CAST(EXTRACT(MONTH FROM CAST("h"."name" AS timestamp)) AS integer)',
      );
      expect(exprSql(fn('DAY', val('2026-01-31'))).sql).toBe(
        'CAST(EXTRACT(DAY FROM $1::timestamp) AS integer)',
      );
      expect(exprSql(fn('DATEDIFF', fn('NOW'), colExpr('h', 'joined_on'))).sql).toBe(
        '(CAST(LOCALTIMESTAMP AS date) - "h"."joined_on")',
      );
      expect(exprSql(fn('CURDATE')).sql).toBe('CURRENT_DATE');
    });

    it('translates DATE_FORMAT to TO_CHAR', () => {
      const result = exprSql(fn('DATE_FORMAT', colExpr('h', 'joined_on'), val('%d %b %Y, %W')));
      expect(result.sql).toBe('TO_CHAR("h"."joined_on", $1::text)');
      expect(result.params).toEqual(['DD" "Mon" "YYYY", "FMDay']);
    });

    it('formats times as they are, and other text as a timestamp', () => {
      const timeSchema = {
        ...schema,
        tables: [table('shifts', [column('id', 'integer'), column('starts', 'time')])],
      };
      const { sql } = compilePgQuery(
        spec({
          from: { table: 'shifts', alias: 's' },
          select: [
            {
              kind: 'expression',
              alias: 'x',
              expr: fn('DATE_FORMAT', colExpr('s', 'starts'), val('%H:%i')),
            },
          ],
        }),
        timeSchema,
      );
      expect(sql).toContain('TO_CHAR("s"."starts", $1::text)');
      expect(exprSql(fn('DATE_FORMAT', colExpr('h', 'name'), val('%Y'))).sql).toBe(
        'TO_CHAR(CAST("h"."name" AS timestamp), $1::text)',
      );
    });

    it('refuses DATE_FORMAT specifiers TO_CHAR cannot express', () => {
      const error = refusal(() => exprSql(fn('DATE_FORMAT', colExpr('h', 'joined_on'), val('%U'))));
      expect(error.code).toBe('BAD_REQUEST');
      expect(error.message).toMatch(/%U has no PostgreSQL equivalent/);
    });
  });

  it('divides exactly and gives NULL for division by zero, like MySQL', () => {
    expect(
      exprSql({ kind: 'arithmetic', op: 'divide', left: colExpr('h', 'id'), right: val('2') }).sql,
    ).toBe('(CAST("h"."id" AS numeric) / NULLIF($1::integer, 0))');
    expect(
      exprSql({ kind: 'arithmetic', op: 'add', left: colExpr('h', 'id'), right: val('1.5') }),
    ).toEqual({ sql: '("h"."id" + $1::numeric)', params: [1.5] });
  });

  it('maps CAST targets to PostgreSQL types and refuses UNSIGNED', () => {
    const cast = (as: string, scale?: number) =>
      exprSql({ kind: 'cast', expr: colExpr('h', 'name'), as, scale } as Expr).sql;
    expect(cast('signed')).toBe('CAST("h"."name" AS bigint)');
    expect(cast('decimal', 3)).toBe('CAST("h"."name" AS NUMERIC(65, 3))');
    expect(cast('char')).toBe('CAST("h"."name" AS text)');
    expect(cast('date')).toBe('CAST("h"."name" AS date)');
    expect(cast('datetime')).toBe('CAST("h"."name" AS timestamp)');
    expect(cast('time')).toBe('CAST("h"."name" AS time)');
    const error = refusal(() => cast('unsigned'));
    expect(error.code).toBe('BAD_REQUEST');
    expect(error.message).toMatch(/no unsigned integers/);
  });

  it('compiles CASE, leaving results untyped when a column decides the type', () => {
    const when = {
      kind: 'group' as const,
      op: 'and' as const,
      items: [
        {
          kind: 'condition' as const,
          left: colOp('h', 'id'),
          operator: 'gt' as const,
          right: { kind: 'value' as const, value: '1' },
        },
      ],
    };
    expect(
      exprSql({ kind: 'case', branches: [{ when, then: val('many') }], else: colExpr('h', 'name') })
        .sql,
    ).toBe('CASE WHEN "h"."id" > $1 THEN $2 ELSE "h"."name" END');
    expect(
      exprSql({ kind: 'case', branches: [{ when, then: val('many') }], else: val('few') }).sql,
    ).toBe('CASE WHEN "h"."id" > $1 THEN $2::text ELSE $3::text END');
  });

  it('reads JSON paths through SQL/JSON paths, still bound', () => {
    const json = (path: string, unquote: boolean) =>
      exprSql({ kind: 'json', column: col('h', 'profile'), path, unquote });
    expect(json('$.city', true)).toEqual({
      sql: `(JSONB_PATH_QUERY_FIRST("h"."profile", $1::jsonpath, '{}', true) #>> '{}')`,
      params: ['strict $."city"'],
    });
    expect(json('$.items[*].sku', false)).toEqual({
      sql: `NULLIF(JSONB_PATH_QUERY_ARRAY("h"."profile", $1::jsonpath, '{}', true), '[]')`,
      params: ['strict $."items"[*]."sku"'],
    });
    // Text columns holding JSON are read as jsonb; other types are refused.
    expect(exprSql({ kind: 'json', column: col('h', 'name'), path: '$', unquote: false }).sql).toBe(
      `JSONB_PATH_QUERY_FIRST(CAST("h"."name" AS jsonb), $1::jsonpath, '{}', true)`,
    );
    expect(
      refusal(() => exprSql({ kind: 'json', column: col('h', 'id'), path: '$', unquote: false }))
        .message,
    ).toMatch(/not a JSON or text column/);
  });

  it('converts MySQL JSON paths', () => {
    expect(toPgJsonPath('$')).toEqual({ path: 'strict $', wildcard: false });
    expect(toPgJsonPath('$.a$b[last]')).toEqual({ path: 'strict $."a$b"[last]', wildcard: false });
    expect(toPgJsonPath('$.*')).toEqual({ path: 'strict $.*', wildcard: true });
  });

  it('compiles JSON contains with @>, with and without a path', () => {
    const { sql, params } = compile({
      where: {
        kind: 'group',
        op: 'and',
        items: [
          {
            kind: 'jsonContains',
            left: colOp('h', 'profile'),
            candidate: '"Queens"',
            path: '$.city',
            not: false,
          },
          { kind: 'jsonContains', left: colOp('h', 'name'), candidate: '{"a":1}', not: true },
        ],
      },
    });
    expect(sql).toContain(
      `WHERE (JSONB_PATH_QUERY_FIRST("h"."profile", $1::jsonpath, '{}', true) @> $2::jsonb)`,
    );
    expect(sql).toContain('AND NOT (CAST("h"."name" AS jsonb) @> $3::jsonb)');
    expect(params).toEqual(['strict $."city"', '"Queens"', '{"a":1}']);
  });

  it('compiles window functions', () => {
    const { sql } = compile({
      select: [
        {
          kind: 'expression',
          alias: 'rank',
          expr: {
            kind: 'window',
            fn: 'DENSE_RANK',
            partitionBy: [colExpr('h', 'alias')],
            orderBy: [{ expr: colExpr('h', 'id'), direction: 'desc' }],
          },
        },
        {
          kind: 'expression',
          alias: 'prev',
          expr: {
            kind: 'window',
            fn: 'LAG',
            arg: colExpr('h', 'name'),
            offset: 2,
            partitionBy: [],
            orderBy: [{ expr: colExpr('h', 'id'), direction: 'asc' }],
          },
        },
      ],
    });
    expect(sql).toContain(
      'DENSE_RANK() OVER (PARTITION BY "h"."alias" ORDER BY "h"."id" DESC) AS "rank"',
    );
    expect(sql).toContain('LAG("h"."name", 2) OVER (ORDER BY "h"."id" ASC) AS "prev"');
  });

  it('gates BIT_XOR on PostgreSQL 14', () => {
    const select = [
      {
        kind: 'aggregate' as const,
        aggregate: { fn: 'BIT_XOR' as const, column: col('h', 'id'), distinct: false },
        alias: 'x',
      },
    ];
    expect(compile({ select }, 'PostgreSQL 17.2').sql).toContain('BIT_XOR("h"."id") AS "x"');
    const error = refusal(() => compile({ select }, 'PostgreSQL 13.9'));
    expect(error.code).toBe('BAD_REQUEST');
    expect(error.message).toMatch(/PostgreSQL 14/);
  });

  it('validates like the MySQL compiler', () => {
    expect(refusal(() => compile({ from: { table: 'nope', alias: 'n' } })).message).toMatch(
      /does not exist in shop/,
    );
    expect(
      refusal(() => compile({ select: [{ kind: 'column', column: col('h', 'missing') }] })).message,
    ).toMatch(/does not exist in heroes/);
    expect(() => compilePgQuery(spec(), schema, { limit: 0 })).toThrow(/Invalid row limit/);
    expect(compilePgQuery(spec({ offset: 50 }), schema, { limit: 5000 }).sql).toMatch(
      /LIMIT 5000$/,
    );
  });
});

describe('toPgDateFormat', () => {
  it('translates specifiers and quotes literal text', () => {
    expect(toPgDateFormat('%Y-%m-%d %H:%i:%s')).toEqual({
      ok: true,
      format: 'YYYY"-"MM"-"DD" "HH24":"MI":"SS',
    });
    expect(toPgDateFormat('%e %M %Y (%a) 100%%')).toEqual({
      ok: true,
      format: 'FMDD" "FMMonth" "YYYY" ("Dy") 100%"',
    });
    expect(toPgDateFormat('Day %D')).toEqual({ ok: true, format: '"Day "FMDDth' });
    expect(toPgDateFormat('%x-W%v')).toEqual({ ok: true, format: 'IYYY"-W"IW' });
    for (const spec of ['%U', '%u', '%V', '%X', '%w']) {
      expect(toPgDateFormat(spec)).toEqual({ ok: false, specifier: spec });
    }
  });
});
