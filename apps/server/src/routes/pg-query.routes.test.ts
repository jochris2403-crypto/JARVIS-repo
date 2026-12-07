import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, testPostgres, type TestApp } from '../test/test-app.js';

const pg = testPostgres();

/*
 * The visual query builder on PostgreSQL, against the dev `stark_demo` database. The
 * demo tables (public.heroes, public.suits, shop.*) are only read; the slow query for
 * the cancel test reads a scratch schema of its own, dropped afterwards.
 */

type Spec = Record<string, unknown>;

const col = (table: string, column: string) => ({ table, column });
const colOp = (table: string, column: string) => ({ kind: 'column', column: col(table, column) });
const colExpr = colOp;
const val = (value: string | number | boolean) => ({ kind: 'value', value });

const core = (overrides: Spec = {}): Spec => ({
  distinct: false,
  from: { table: 'heroes', alias: 'h' },
  joins: [],
  select: [],
  where: null,
  groupBy: [],
  having: null,
  ...overrides,
});
const spec = (overrides: Spec = {}): Spec => ({
  ...core(),
  orderBy: [],
  limit: 100,
  offset: 0,
  ...overrides,
});
const where = (...items: Spec[]) => ({ kind: 'group', op: 'and', items });

describe.skipIf(!pg)('Visual query builder on PostgreSQL (live)', () => {
  let ctx: TestApp;
  let id: string;
  const scratch = `stark_test_${randomUUID().slice(0, 8)}`;

  const run = (query: Spec, database = 'public', executionId = randomUUID()) =>
    request(ctx.app)
      .post(`/api/connections/${id}/databases/${database}/query/execute`)
      .send({ query, executionId });
  const rows = async (query: Spec, database = 'public') => {
    const res = await run(query, database);
    if (res.status !== 200) throw new Error(`${res.status}: ${JSON.stringify(res.body)}`);
    return res.body.rows as unknown[][];
  };
  const sql = (text: string, database = 'public', confirmWrite = false) =>
    request(ctx.app)
      .post(`/api/connections/${id}/databases/${database}/sql/execute`)
      .send({ sql: text, executionId: randomUUID(), confirmWrite });

  beforeAll(async () => {
    ctx = createTestApp();
    const { body } = await request(ctx.app)
      .post('/api/connections')
      .send({
        engine: 'postgres',
        name: 'PG builder',
        host: pg!.host,
        port: pg!.port,
        user: pg!.user,
        password: pg!.password,
        database: pg!.database,
        ssl: { enabled: false, rejectUnauthorized: true },
        connectTimeoutMs: 5000,
        readOnly: false,
      })
      .expect(201);
    id = body.id;
    await request(ctx.app).post(`/api/connections/${id}/connect`).expect(200);
    await request(ctx.app).get(`/api/connections/${id}/databases/public/schema`).expect(200);
    await request(ctx.app).get(`/api/connections/${id}/databases/shop/schema`).expect(200);
  });

  afterAll(async () => {
    await sql(`DROP SCHEMA IF EXISTS "${scratch}" CASCADE`, 'public', true);
    await ctx.cleanup();
  });

  it('compiles PostgreSQL for the preview', async () => {
    const { body } = await request(ctx.app)
      .post(`/api/connections/${id}/databases/public/query/compile`)
      .send(
        spec({
          select: [{ kind: 'column', column: col('h', 'name') }],
          where: where({
            kind: 'condition',
            left: colOp('h', 'name'),
            operator: 'contains',
            right: { kind: 'value', value: 'stark' },
          }),
        }),
      )
      .expect(200);
    expect(body.sql).toBe(
      `SELECT\n  "h"."name"\nFROM "public"."heroes" AS "h"\nWHERE "h"."name" ILIKE $1 ESCAPE '!'\nLIMIT 100`,
    );
    expect(body.params).toEqual(['%stark%']);
    expect(body.displaySql).toContain(`ILIKE '%stark%' ESCAPE '!'`);
  });

  it('joins, groups, aggregates (STRING_AGG) and filters groups', async () => {
    const result = await rows(
      spec({
        joins: [
          {
            type: 'left',
            table: 'suits',
            alias: 's',
            on: [{ left: col('s', 'hero_id'), operator: 'eq', right: col('h', 'id') }],
          },
        ],
        select: [
          { kind: 'column', column: col('h', 'name') },
          {
            kind: 'aggregate',
            aggregate: { fn: 'COUNT', column: col('s', 'id'), distinct: false },
          },
          {
            kind: 'aggregate',
            aggregate: {
              fn: 'GROUP_CONCAT',
              column: col('s', 'mark'),
              distinct: true,
              separator: '; ',
            },
            alias: 'marks',
          },
          {
            kind: 'aggregate',
            aggregate: { fn: 'SUM', column: col('s', 'weight_kg'), distinct: false },
            alias: 'kg',
          },
        ],
        groupBy: [col('h', 'name')],
        having: where({
          kind: 'condition',
          left: {
            kind: 'aggregate',
            aggregate: { fn: 'COUNT', column: col('s', 'id'), distinct: false },
          },
          operator: 'gte',
          right: { kind: 'value', value: '1' },
        }),
        orderBy: [{ expr: colOp('h', 'name'), direction: 'desc' }],
      }),
    );
    expect(result).toEqual([
      ['Tony Stark', '2', 'Mark III; Mark L', '265.50'],
      ['Peter Parker', '1', 'Iron Spider', '12.30'],
    ]);
  });

  it('names unnamed aggregates like the builder, and sorts a UNION by them', async () => {
    const part = core({
      from: { table: 'suits', alias: 's' },
      select: [
        {
          kind: 'aggregate',
          aggregate: { fn: 'MAX', column: col('s', 'weight_kg'), distinct: false },
        },
      ],
    });
    const res = await run(
      spec({
        ...part,
        union: [
          {
            all: true,
            query: core({
              from: { table: 'suits', alias: 's' },
              select: [
                {
                  kind: 'aggregate',
                  aggregate: { fn: 'MIN', column: col('s', 'weight_kg'), distinct: false },
                },
              ],
            }),
          },
        ],
        orderBy: [{ expr: { kind: 'output', name: 'MAX(s.weight_kg)' }, direction: 'asc' }],
      }),
    ).expect(200);
    expect(res.body.columns.map((c: { name: string }) => c.name)).toEqual(['MAX(s.weight_kg)']);
    expect(res.body.rows).toEqual([['12.30'], ['225.50']]);
  });

  it('runs DISTINCT, IN lists, BETWEEN, LIKE (case-insensitive) and regular expressions', async () => {
    expect(
      await rows(
        spec({
          distinct: true,
          from: { table: 'suits', alias: 's' },
          select: [{ kind: 'column', column: col('s', 'hero_id') }],
          orderBy: [{ expr: colOp('s', 'hero_id'), direction: 'asc' }],
        }),
      ),
    ).toEqual([[1], [2]]);
    const names = (condition: Spec) =>
      rows(
        spec({
          select: [{ kind: 'column', column: col('h', 'name') }],
          where: where(condition),
          orderBy: [{ expr: colOp('h', 'id'), direction: 'asc' }],
        }),
      ).then((r) => r.map((x) => x[0]));
    expect(
      await names({
        kind: 'condition',
        left: colOp('h', 'id'),
        operator: 'in',
        values: ['1', '3'],
      }),
    ).toEqual(['Tony Stark', 'Natasha Romanoff']);
    expect(
      await names({
        kind: 'condition',
        left: colOp('h', 'id'),
        operator: 'between',
        range: [2, 3],
      }),
    ).toEqual(['Peter Parker', 'Natasha Romanoff']);
    expect(
      await names({
        kind: 'condition',
        left: colOp('h', 'alias'),
        operator: 'like',
        right: val('%MAN'),
      }),
    ).toEqual(
      ['Iron Man', 'Spider-Man'].map((a) => (a === 'Iron Man' ? 'Tony Stark' : 'Peter Parker')),
    );
    expect(
      await names({
        kind: 'condition',
        left: colOp('h', 'name'),
        operator: 'regexp',
        right: val('^(tony|nat)'),
      }),
    ).toEqual(['Tony Stark', 'Natasha Romanoff']);
    expect(
      await names({
        kind: 'condition',
        left: colOp('h', 'joined_on'),
        operator: 'contains',
        right: val('-'),
      }),
    ).toHaveLength(3);
  });

  it('runs computed columns: functions, casts, arithmetic, CASE and DATE_FORMAT', async () => {
    const computed = (alias: string, expr: Spec) => ({ kind: 'expression', alias, expr });
    const res = await run(
      spec({
        select: [
          computed('label', {
            kind: 'function',
            fn: 'CONCAT',
            args: [
              { kind: 'function', fn: 'UPPER', args: [colExpr('h', 'alias')] },
              val(' #'),
              colExpr('h', 'id'),
            ],
          }),
          computed('initial', {
            kind: 'function',
            fn: 'SUBSTRING',
            args: [colExpr('h', 'name'), val('1'), val('1')],
          }),
          computed('bytes', { kind: 'function', fn: 'LENGTH', args: [colExpr('h', 'name')] }),
          computed('half', {
            kind: 'arithmetic',
            op: 'divide',
            left: colExpr('h', 'id'),
            right: val('2'),
          }),
          computed('by_zero', {
            kind: 'arithmetic',
            op: 'divide',
            left: colExpr('h', 'id'),
            right: val(0),
          }),
          computed('rounded', {
            kind: 'function',
            fn: 'ROUND',
            args: [
              {
                kind: 'arithmetic',
                op: 'multiply',
                left: colExpr('h', 'id'),
                right: val('1.2345'),
              },
              val(2),
            ],
          }),
          computed('as_text', { kind: 'cast', expr: colExpr('h', 'id'), as: 'char' }),
          computed('as_dec', { kind: 'cast', expr: colExpr('h', 'id'), as: 'decimal', scale: 2 }),
          computed('year', { kind: 'function', fn: 'YEAR', args: [colExpr('h', 'joined_on')] }),
          computed('formatted', {
            kind: 'function',
            fn: 'DATE_FORMAT',
            args: [val('2026-01-31 14:05:09'), val('%d %b %Y %H:%i (%W)')],
          }),
          computed('days', {
            kind: 'function',
            fn: 'DATEDIFF',
            args: [val('2026-02-01'), val('2026-01-01')],
          }),
          computed('fallback', {
            kind: 'function',
            fn: 'IFNULL',
            args: [colExpr('h', 'joined_on'), val('2000-01-01')],
          }),
          computed('size', {
            kind: 'case',
            branches: [
              {
                when: where({
                  kind: 'condition',
                  left: colOp('h', 'id'),
                  operator: 'gt',
                  right: val('1'),
                }),
                then: val('later'),
              },
            ],
            else: val('first'),
          }),
        ],
        orderBy: [{ expr: colOp('h', 'id'), direction: 'asc' }],
        limit: 1,
      }),
    ).expect(200);
    const [row] = res.body.rows as unknown[][];
    const byName = Object.fromEntries(
      res.body.columns.map((c: { name: string }, i: number) => [c.name, row![i]]),
    );
    expect(byName).toMatchObject({
      label: 'IRON MAN #1',
      initial: 'T',
      bytes: 10,
      half: expect.stringMatching(/^0\.50*$/),
      by_zero: null,
      rounded: '1.23',
      as_text: '1',
      as_dec: '1.00',
      year: 2026,
      formatted: '31 Jan 2026 14:05 (Saturday)',
      days: 31,
      size: 'first',
    });
    expect(String(byName.fallback)).toMatch(/^2026-12-0\d$/);
  });

  it('reads JSON values and filters with JSON contains', async () => {
    const result = await rows(
      spec({
        select: [
          { kind: 'column', column: col('h', 'name') },
          {
            kind: 'expression',
            alias: 'city',
            expr: { kind: 'json', column: col('h', 'profile'), path: '$.city', unquote: true },
          },
          {
            kind: 'expression',
            alias: 'raw',
            expr: { kind: 'json', column: col('h', 'profile'), path: '$.city', unquote: false },
          },
          {
            kind: 'expression',
            alias: 'missing',
            expr: { kind: 'json', column: col('h', 'profile'), path: '$.nope[0]', unquote: true },
          },
        ],
        where: where({
          kind: 'jsonContains',
          left: colOp('h', 'profile'),
          candidate: '"Queens"',
          path: '$.city',
          not: false,
        }),
      }),
    );
    expect(result).toEqual([['Peter Parker', 'Queens', '"Queens"', null]]);
    const notMalibu = await rows(
      spec({
        select: [{ kind: 'column', column: col('h', 'name') }],
        where: where({
          kind: 'jsonContains',
          left: colOp('h', 'profile'),
          candidate: '{"city":"Malibu"}',
          not: true,
        }),
      }),
    );
    expect(notMalibu).toEqual([['Peter Parker']]);
  });

  it('runs IN and EXISTS subqueries, WITH queries and window functions', async () => {
    const withSuits = (not: boolean) =>
      rows(
        spec({
          select: [{ kind: 'column', column: col('h', 'name') }],
          where: where({
            kind: 'exists',
            not,
            subquery: {
              ...core({ from: { table: 'suits', alias: 's' } }),
              correlate: [{ inner: col('s', 'hero_id'), outer: col('h', 'id') }],
            },
          }),
          orderBy: [{ expr: colOp('h', 'id'), direction: 'asc' }],
        }),
      );
    expect(await withSuits(false)).toEqual([['Tony Stark'], ['Peter Parker']]);
    expect(await withSuits(true)).toEqual([['Natasha Romanoff']]);

    const heavy = await rows(
      spec({
        select: [{ kind: 'column', column: col('h', 'name') }],
        where: where({
          kind: 'condition',
          left: colOp('h', 'id'),
          operator: 'in',
          subquery: core({
            from: { table: 'suits', alias: 's' },
            select: [{ kind: 'column', column: col('s', 'hero_id') }],
            where: where({
              kind: 'condition',
              left: colOp('s', 'weight_kg'),
              operator: 'gt',
              right: val('100'),
            }),
          }),
        }),
      }),
    );
    expect(heavy).toEqual([['Tony Stark']]);

    const ranked = await rows(
      spec({
        with: [
          {
            name: 'light',
            query: core({
              from: { table: 'suits', alias: 's' },
              select: [
                { kind: 'column', column: col('s', 'mark') },
                { kind: 'column', column: col('s', 'hero_id') },
                { kind: 'column', column: col('s', 'weight_kg') },
              ],
              where: where({
                kind: 'condition',
                left: colOp('s', 'weight_kg'),
                operator: 'lt',
                right: val('100'),
              }),
            }),
          },
        ],
        from: { table: 'light', alias: 'l' },
        select: [
          { kind: 'column', column: col('l', 'mark') },
          {
            kind: 'expression',
            alias: 'n',
            expr: {
              kind: 'window',
              fn: 'ROW_NUMBER',
              partitionBy: [],
              orderBy: [{ expr: colExpr('l', 'weight_kg'), direction: 'desc' }],
            },
          },
          {
            kind: 'expression',
            alias: 'running',
            expr: {
              kind: 'window',
              fn: 'SUM',
              arg: colExpr('l', 'weight_kg'),
              partitionBy: [],
              orderBy: [{ expr: colExpr('l', 'weight_kg'), direction: 'desc' }],
            },
          },
        ],
        orderBy: [{ expr: { kind: 'output', name: 'n' }, direction: 'asc' }],
      }),
    );
    expect(ranked).toEqual([
      ['Mark L', '1', '40.00'],
      ['Iron Spider', '2', '52.30'],
    ]);
  });

  it('pages with LIMIT and OFFSET, and counts like the Data Explorer', async () => {
    const page = await rows(
      spec({
        select: [{ kind: 'column', column: col('h', 'id') }],
        orderBy: [{ expr: colOp('h', 'id'), direction: 'asc' }],
        limit: 1,
        offset: 1,
      }),
    );
    expect(page).toEqual([[2]]);
    const count = await rows(
      spec({
        select: [
          {
            kind: 'aggregate',
            aggregate: { fn: 'COUNT', column: null, distinct: false },
            alias: 'rows',
          },
        ],
        where: where({
          kind: 'condition',
          left: colOp('h', 'name'),
          operator: 'contains',
          right: val('ar'),
        }),
        limit: 1,
      }),
    );
    // Tony Stark, Peter Parker
    expect(count).toEqual([['2']]);
    const shop = await rows(
      spec({
        from: { table: 'orders', alias: 'o' },
        joins: [
          {
            type: 'inner',
            table: 'order_items',
            alias: 'i',
            on: [{ left: col('i', 'order_id'), operator: 'eq', right: col('o', 'id') }],
          },
          {
            type: 'inner',
            table: 'products',
            alias: 'p',
            on: [{ left: col('p', 'id'), operator: 'eq', right: col('i', 'product_id') }],
          },
        ],
        select: [
          { kind: 'column', column: col('p', 'title') },
          {
            kind: 'expression',
            alias: 'line_total',
            expr: {
              kind: 'arithmetic',
              op: 'multiply',
              left: colExpr('p', 'price'),
              right: colExpr('i', 'quantity'),
            },
          },
        ],
      }),
      'shop',
    );
    expect(shop).toEqual([['Web fluid', '50.00']]);
  });

  it('runs the "Edit as SQL" text in the SQL editor with the same result', async () => {
    const query = spec({
      select: [
        { kind: 'column', column: col('h', 'name') },
        {
          kind: 'expression',
          alias: 'tag',
          expr: { kind: 'function', fn: 'CONCAT', args: [colExpr('h', 'alias'), val("'s")] },
        },
      ],
      where: where(
        { kind: 'condition', left: colOp('h', 'id'), operator: 'gte', right: val('2') },
        {
          kind: 'condition',
          left: colOp('h', 'name'),
          operator: 'notContains',
          right: val('100%'),
        },
      ),
      orderBy: [{ expr: colOp('h', 'id'), direction: 'asc' }],
    });
    const built = await run(query).expect(200);
    const typed = await sql(built.body.displaySql).expect(200);
    expect(typed.body.rows).toEqual(built.body.rows);
    expect(built.body.rows).toEqual([
      ['Peter Parker', "Spider-Man's"],
      ['Natasha Romanoff', "Black Widow's"],
    ]);
  });

  it('refuses what PostgreSQL cannot express with a 400 that says why', async () => {
    const unsigned = await run(
      spec({
        select: [
          {
            kind: 'expression',
            alias: 'x',
            expr: { kind: 'cast', expr: colExpr('h', 'id'), as: 'unsigned' },
          },
        ],
      }),
    ).expect(400);
    expect(unsigned.body.error.message).toMatch(/no unsigned integers/);
    const week = await run(
      spec({
        select: [
          {
            kind: 'expression',
            alias: 'x',
            expr: {
              kind: 'function',
              fn: 'DATE_FORMAT',
              args: [colExpr('h', 'joined_on'), val('%U')],
            },
          },
        ],
      }),
    ).expect(400);
    expect(week.body.error.message).toMatch(/%U has no PostgreSQL equivalent/);
    // Mistakes in the spec itself are validation errors, as on MySQL.
    await run(spec({ from: { table: 'nope', alias: 'n' } })).expect(422);
  });

  it('cancels a running builder query', async () => {
    await sql(`CREATE SCHEMA "${scratch}"`, 'public', true).expect(200);
    await sql(
      'CREATE TABLE numbers AS SELECT n FROM generate_series(1, 20000) AS n',
      scratch,
      true,
    ).expect(200);
    await request(ctx.app).get(`/api/connections/${id}/databases/${scratch}/schema`).expect(200);

    const executionId = randomUUID();
    const slow = run(
      spec({
        from: { table: 'numbers', alias: 'a' },
        joins: [{ type: 'cross', table: 'numbers', alias: 'b', on: [] }],
        select: [{ kind: 'aggregate', aggregate: { fn: 'COUNT', column: null, distinct: false } }],
        where: where({
          kind: 'condition',
          left: colOp('a', 'n'),
          operator: 'contains',
          right: val('9'),
        }),
      }),
      scratch,
      executionId,
    ).then((r) => r);
    let cancelled = false;
    for (let i = 0; i < 50 && !cancelled; i++) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      const res = await request(ctx.app)
        .post(`/api/query-executions/${executionId}/cancel`)
        .expect(200);
      cancelled = res.body.cancelled;
    }
    expect(cancelled).toBe(true);
    const res = await slow;
    expect(res.body.error.code).toBe('QUERY_CANCELLED');
  });

  it('stamps history and saved queries with the connection engine', async () => {
    const entry = await request(ctx.app)
      .post('/api/history')
      .send({
        connectionId: id,
        database: 'public',
        mode: 'visual',
        sql: 'SELECT 1',
        builder: { version: 1, state: {} },
        startedAt: new Date().toISOString(),
        durationMs: 3,
        status: 'success',
      })
      .expect(201);
    expect(entry.body.engine).toBe('postgres');
    // The engine cannot be claimed by the client.
    await request(ctx.app)
      .post('/api/history')
      .send({
        connectionId: id,
        engine: 'mysql',
        database: 'public',
        mode: 'sql',
        sql: 'SELECT 1',
        startedAt: new Date().toISOString(),
        durationMs: 3,
        status: 'success',
      })
      .expect(422);
    const saved = await request(ctx.app)
      .post('/api/saved-queries')
      .send({
        name: 'PG heroes',
        connectionId: id,
        database: 'public',
        mode: 'sql',
        sql: 'SELECT 1',
      })
      .expect(201);
    expect(saved.body.engine).toBe('postgres');
  });
});
