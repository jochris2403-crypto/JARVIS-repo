import { randomUUID } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  exportTicketSchema,
  rowChangesApplyResultSchema,
  rowChangesPreviewSchema,
  type QuerySpec,
  type RowChange,
} from '@jarvis/shared';
import { createTestApp, testPostgres, type TestApp } from '../test/test-app.js';

const pgEnv = testPostgres();
const ssl = { enabled: false, rejectUnauthorized: true };
// Every write goes to a scratch schema of its own; the demo schemas are never touched.
const scratch = `stark_test_rows_${randomUUID().slice(0, 8)}`;
const copy = `${scratch}_copy`;
const BIG_ROWS = 20_345;

function textParser(
  res: NodeJS.ReadableStream & { setEncoding: (e: string) => void },
  done: (err: Error | null, body: string) => void,
) {
  let data = '';
  res.setEncoding('utf8');
  res.on('data', (chunk: string) => (data += chunk));
  res.on('end', () => done(null, data));
}

describe.skipIf(!pgEnv)('PostgreSQL row editing and exports (live)', () => {
  let ctx: TestApp;
  let admin: pg.Client;
  let writable: string;
  let readOnly: string;

  const q = async <T extends Record<string, unknown>>(text: string, values: unknown[] = []) =>
    (await admin.query<T>(text, values)).rows;

  const connect = async (app: TestApp, readOnlyFlag: boolean) => {
    const { body } = await request(app.app)
      .post('/api/connections')
      .send({
        engine: 'postgres',
        name: readOnlyFlag ? 'PG read-only' : 'PG',
        host: pgEnv!.host,
        port: pgEnv!.port,
        user: pgEnv!.user,
        password: pgEnv!.password,
        database: pgEnv!.database,
        ssl,
        connectTimeoutMs: 5000,
        readOnly: readOnlyFlag,
      })
      .expect(201);
    await request(app.app).post(`/api/connections/${body.id}/connect`).expect(200);
    return body.id as string;
  };

  const url = (table: string, step: 'preview' | 'apply', on = writable) =>
    `/api/connections/${on}/databases/${scratch}/tables/${encodeURIComponent(table)}/changes/${step}`;
  const preview = (table: string, changes: RowChange[], on?: string) =>
    request(ctx.app)
      .post(url(table, 'preview', on))
      .send({ changes });
  const apply = (
    table: string,
    changes: RowChange[],
    expected: number[],
    options: { confirm?: boolean; on?: string; executionId?: string; app?: TestApp } = {},
  ) =>
    request((options.app ?? ctx).app)
      .post(url(table, 'apply', options.on))
      .send({
        changes,
        expected,
        confirm: options.confirm ?? true,
        executionId: options.executionId ?? randomUUID(),
      });
  const ok = (res: { status: number; body: unknown }) => {
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body;
  };
  const previewAndApply = async (table: string, changes: RowChange[]) => {
    const shown = rowChangesPreviewSchema.parse(ok(await preview(table, changes)));
    const res = await apply(
      table,
      changes,
      shown.statements.map((s) => s.matchedRows),
    );
    return { shown, result: rowChangesApplyResultSchema.parse(ok(res)) };
  };

  beforeAll(async () => {
    admin = new pg.Client({
      host: pgEnv!.host,
      port: pgEnv!.port,
      user: pgEnv!.user,
      password: pgEnv!.password,
      database: pgEnv!.database,
    });
    await admin.connect();
    const s = `"${scratch}"`;
    // Every table exists before the first request: the app caches the schema.
    await admin.query(`
      CREATE SCHEMA ${s};
      CREATE TYPE ${s}.mood AS ENUM ('happy', 'sad', 'it''s complicated');
      CREATE TABLE ${s}.items (
        id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        name text NOT NULL,
        flag boolean,
        price numeric(12,2),
        doc jsonb,
        at timestamptz,
        plain_at timestamp,
        tags text[],
        raw bytea,
        mood ${s}.mood,
        uid uuid DEFAULT gen_random_uuid(),
        total numeric GENERATED ALWAYS AS (price * 2) STORED
      );
      CREATE TABLE ${s}.serials (id serial PRIMARY KEY, label text, n bigint);
      CREATE TABLE ${s}.pairs (a integer, b text, note text, PRIMARY KEY (a, b));
      CREATE TABLE ${s}.by_uuid (id uuid PRIMARY KEY, label text);
      CREATE TABLE ${s}.children (
        id serial PRIMARY KEY,
        item_id integer REFERENCES ${s}.items (id) ON DELETE CASCADE
      );
      CREATE TABLE ${s}.loose (a integer, b text);
      CREATE TABLE ${s}.flagged (code text NOT NULL, active boolean, note text);
      CREATE UNIQUE INDEX flagged_active_code ON ${s}.flagged (code) WHERE active;
      CREATE VIEW ${s}.item_names AS SELECT id, name FROM ${s}.items;
      CREATE TABLE ${s}.big (id integer PRIMARY KEY, pad text);
      INSERT INTO ${s}.big SELECT i, repeat('x', 50) FROM generate_series(1, ${BIG_ROWS}) AS i;
      INSERT INTO ${s}.pairs VALUES (1, 'x', 'one'), (2, 'y', 'two'), (3, 'z', 'three');
      INSERT INTO ${s}.serials (label, n) VALUES ('a', 1), ('b', 2), ('c', 3), ('d', 4);
      INSERT INTO ${s}.loose VALUES (1, 'a');
      INSERT INTO ${s}.flagged VALUES ('a', true, 'on'), ('a', false, 'off');
    `);
    ctx = createTestApp();
    writable = await connect(ctx, false);
    readOnly = await connect(ctx, true);
  }, 30_000);

  afterAll(async () => {
    await ctx?.cleanup();
    if (admin) {
      await admin.query(`DROP SCHEMA IF EXISTS "${scratch}" CASCADE`).catch(() => undefined);
      await admin.query(`DROP SCHEMA IF EXISTS "${copy}" CASCADE`).catch(() => undefined);
      await admin.end();
    }
  });

  it('previews $n statements with PostgreSQL literals and counts', async () => {
    const shown = rowChangesPreviewSchema.parse(
      ok(
        await preview('pairs', [
          { kind: 'insert', id: 'i', values: { a: 9, b: "it's", note: 'C:\\dir' } },
          { kind: 'update', id: 'u', keys: [{ a: 1, b: 'x' }], values: { note: 'uno' } },
          {
            kind: 'delete',
            id: 'd',
            keys: [
              { a: 2, b: 'y' },
              { a: 99, b: 'none' },
            ],
          },
        ]),
      ),
    );
    const [insert, update, del] = shown.statements;
    expect(insert!.sql).toBe(
      `INSERT INTO "${scratch}"."pairs" ("a", "b", "note") VALUES ($1, $2, $3)`,
    );
    expect(insert!.displaySql).toBe(
      `INSERT INTO "${scratch}"."pairs" ("a", "b", "note") VALUES (9, 'it''s', E'C:\\\\dir')`,
    );
    expect(update!.sql).toBe(
      `UPDATE "${scratch}"."pairs" SET "note" = $1 WHERE ("a", "b") IN (($2, $3))`,
    );
    expect(update!.matchedRows).toBe(1);
    expect(del!.requestedRows).toBe(2);
    expect(del!.matchedRows).toBe(1);
    expect(del!.warnings.join(' ')).toMatch(/Only 1 of 2 rows/);
    // Preview never writes.
    expect(await q(`SELECT note FROM "${scratch}".pairs WHERE a = 1`)).toEqual([{ note: 'one' }]);
  });

  it('writes every key type and reads it back exactly', async () => {
    const { shown, result } = await previewAndApply('items', [
      {
        kind: 'insert',
        id: 'i',
        values: {
          name: 'widget',
          flag: 1,
          price: '12.50',
          doc: '{"big": 12345678901234567890, "list": [1, "two"]}',
          at: '2026-01-31 09:30:00.123+05:30',
          plain_at: '2026-01-31 09:30:00',
          tags: '{a,"b c",NULL}',
          raw: { hex: '00ff10' },
          mood: "it's complicated",
          uid: { default: true },
        },
      },
    ]);
    expect(shown.statements[0]!.sql).toMatch(/RETURNING "id"$/);
    expect(shown.statements[0]!.displaySql).toContain(`TRUE, '12.50'`);
    expect(shown.statements[0]!.displaySql).toContain(`'\\x00ff10'::bytea`);
    expect(result.results[0]!.affectedRows).toBe(1);
    const id = result.results[0]!.insertId;
    expect(typeof id).toBe('number');
    const [row] = await q(
      `SELECT name, flag, price::text, doc->>'big' AS big, doc->'list'->>1 AS two,
              to_char(at AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS.MS') AS at_utc,
              plain_at::text, tags[2] AS tag2, tags[3] IS NULL AS tag3_null,
              encode(raw, 'hex') AS raw, mood::text, uid IS NOT NULL AS has_uid, total::text
         FROM "${scratch}".items WHERE id = $1`,
      [id],
    );
    expect(row).toEqual({
      name: 'widget',
      flag: true,
      price: '12.50',
      big: '12345678901234567890',
      two: 'two',
      at_utc: '2026-01-31 04:00:00.123',
      plain_at: '2026-01-31 09:30:00',
      tag2: 'b c',
      tag3_null: true,
      raw: '00ff10',
      mood: "it's complicated",
      has_uid: true,
      total: '25.00',
    });

    // Update by key: boolean, NULL, DEFAULT and a cleared array.
    const { result: updated } = await previewAndApply('items', [
      {
        kind: 'update',
        id: 'u',
        keys: [{ id: id as number }],
        values: { flag: false, doc: null, tags: '{}', price: '0.10' },
      },
    ]);
    expect(updated.results[0]).toMatchObject({ affectedRows: 1, changedRows: null });
    expect(
      await q(
        `SELECT flag, doc, cardinality(tags) AS n, total::text FROM "${scratch}".items WHERE id = $1`,
        [id],
      ),
    ).toEqual([{ flag: false, doc: null, n: 0, total: '0.20' }]);
  });

  it('keys rows by uuid and by composite keys, and bulk-updates and bulk-deletes', async () => {
    const uid = randomUUID();
    await previewAndApply('by_uuid', [
      { kind: 'insert', id: 'i', values: { id: uid, label: 'first' } },
    ]);
    await previewAndApply('by_uuid', [
      { kind: 'update', id: 'u', keys: [{ id: uid }], values: { label: 'renamed' } },
    ]);
    expect(await q(`SELECT label FROM "${scratch}".by_uuid WHERE id = $1`, [uid])).toEqual([
      { label: 'renamed' },
    ]);

    const { shown, result } = await previewAndApply('serials', [
      {
        kind: 'update',
        id: 'bulk',
        keys: [{ id: 1 }, { id: 2 }, { id: 3 }],
        values: { n: '9007199254740993' },
      },
      { kind: 'delete', id: 'del', keys: [{ id: 3 }, { id: 4 }] },
      { kind: 'insert', id: 'ins', values: { label: 'e' } },
    ]);
    expect(shown.statements.map((s) => s.matchedRows)).toEqual([3, 2, 1]);
    expect(result.results.map((r) => r.affectedRows)).toEqual([3, 2, 1]);
    expect(result.results[2]!.insertId).toBe(5);
    expect(await q(`SELECT id, label, n FROM "${scratch}".serials ORDER BY id`)).toEqual([
      { id: 1, label: 'a', n: '9007199254740993' },
      { id: 2, label: 'b', n: '9007199254740993' },
      { id: 5, label: 'e', n: null },
    ]);

    await previewAndApply('pairs', [
      { kind: 'update', id: 'u', keys: [{ a: 3, b: 'z' }], values: { note: 'drei' } },
    ]);
    expect(await q(`SELECT note FROM "${scratch}".pairs WHERE a = 3`)).toEqual([{ note: 'drei' }]);
  });

  it('warns about cascades through foreign keys and applies them', async () => {
    const [parent] = await q<{ id: number }>(
      `INSERT INTO "${scratch}".items (name) VALUES ('parent') RETURNING id`,
    );
    const id = parent!.id;
    await q(`INSERT INTO "${scratch}".children (item_id) VALUES ($1), ($1)`, [id]);
    const { shown } = await previewAndApply('items', [{ kind: 'delete', id: 'd', keys: [{ id }] }]);
    expect(shown.statements[0]!.cascades).toEqual([
      expect.objectContaining({ table: 'children', action: 'CASCADE', rows: 2 }),
    ]);
    expect(shown.statements[0]!.warnings.join(' ')).toMatch(/Also deletes 2 rows in children/);
    expect(await q(`SELECT count(*)::int AS n FROM "${scratch}".children`)).toEqual([{ n: 0 }]);
  });

  it('refuses identity and generated columns, read-only connections, views and tables without a key', async () => {
    expect(
      (
        await preview('items', [{ kind: 'insert', id: 'i', values: { id: 5, name: 'x' } }]).expect(
          400,
        )
      ).body.error.message,
    ).toMatch(/GENERATED ALWAYS/);
    expect(
      (
        await preview('items', [
          { kind: 'insert', id: 'i', values: { name: 'x', total: '1' } },
        ]).expect(400)
      ).body.error.message,
    ).toMatch(/generated column/);

    const change: RowChange = {
      kind: 'update',
      id: 'u',
      keys: [{ a: 1, b: 'x' }],
      values: { note: 'nope' },
    };
    expect((await preview('pairs', [change], readOnly).expect(403)).body.error.code).toBe(
      'READ_ONLY',
    );
    expect(
      (await apply('pairs', [change], [1], { on: readOnly }).expect(403)).body.error.code,
    ).toBe('READ_ONLY');
    expect(
      (await apply('pairs', [change], [1], { confirm: false }).expect(428)).body.error.code,
    ).toBe('CONFIRMATION_REQUIRED');
    expect(
      (await preview('item_names', [{ kind: 'delete', id: 'd', keys: [{ id: 1 }] }]).expect(400))
        .body.error.message,
    ).toMatch(/view/);
    expect(
      (await preview('loose', [{ kind: 'delete', id: 'd', keys: [{ a: 1 }] }]).expect(400)).body
        .error.message,
    ).toMatch(/no primary key/);
    // Inserting into a table without a key still works.
    await previewAndApply('loose', [{ kind: 'insert', id: 'i', values: { a: 2, b: 'b' } }]);
    // Names that try to break out of quoting never reach SQL: they are not in the schema.
    await preview('pairs', [{ ...change, values: { 'note" = 1; --': 'x' } }]).expect(404);
    expect(await q(`SELECT note FROM "${scratch}".pairs WHERE a = 1`)).toEqual([{ note: 'one' }]);
  });

  it('never writes more rows than were chosen, even when the preview showed more', async () => {
    // A partial unique index looks like a key, but two rows share code 'a'.
    const changes: RowChange[] = [
      { kind: 'update', id: 'u', keys: [{ code: 'a' }], values: { note: 'both?' } },
    ];
    const shown = rowChangesPreviewSchema.parse(ok(await preview('flagged', changes)));
    expect(shown.statements[0]).toMatchObject({ requestedRows: 1, matchedRows: 2 });
    expect(shown.statements[0]!.warnings.join(' ')).toMatch(/more than the 1 chosen/);
    const res = await apply('flagged', changes, [2]).expect(409);
    expect(res.body.error.message).toMatch(/matches 2 rows, more than the 1 chosen/);
    expect(await q(`SELECT note FROM "${scratch}".flagged ORDER BY note`)).toEqual([
      { note: 'off' },
      { note: 'on' },
    ]);
  });

  it('rolls everything back when the data changed after the preview', async () => {
    const changes: RowChange[] = [
      { kind: 'insert', id: 'i', values: { a: 50, b: 'new', note: 'kept?' } },
      {
        kind: 'update',
        id: 'u',
        keys: [
          { a: 1, b: 'x' },
          { a: 3, b: 'z' },
        ],
        values: { note: 'changed' },
      },
    ];
    const shown = rowChangesPreviewSchema.parse(ok(await preview('pairs', changes)));
    expect(shown.statements[1]!.matchedRows).toBe(2);
    // Another session deletes one of the rows in between.
    await q(`DELETE FROM "${scratch}".pairs WHERE a = 3`);
    const res = await apply(
      'pairs',
      changes,
      shown.statements.map((s) => s.matchedRows),
    ).expect(409);
    expect(res.body.error.code).toBe('CONFLICT');
    expect(res.body.error.message).toMatch(/^Change 2 \(update of 2 rows\)/);
    expect(res.body.error.details).toMatchObject({ changeIndex: 1, expected: 2, actual: 1 });
    expect(await q(`SELECT count(*)::int AS n FROM "${scratch}".pairs WHERE a = 50`)).toEqual([
      { n: 0 },
    ]);
    expect(await q(`SELECT note FROM "${scratch}".pairs WHERE a = 1`)).toEqual([{ note: 'one' }]);
  });

  it('names the change PostgreSQL rejected, and keeps nothing', async () => {
    const res = await apply(
      'pairs',
      [
        { kind: 'insert', id: 'ok', values: { a: 60, b: 'fine' } },
        { kind: 'insert', id: 'dup', values: { a: 1, b: 'x' } },
      ],
      [1, 1],
    ).expect(400);
    expect(res.body.error.code).toBe('DB_QUERY_FAILED');
    expect(res.body.error.message).toMatch(
      /^Change 2 \(insert\) failed: A row with the same unique key/,
    );
    expect(res.body.error.message).toMatch(/PostgreSQL said/);
    expect(res.body.error.details).toMatchObject({ changeId: 'dup', sqlState: '23505' });
    expect(await q(`SELECT count(*)::int AS n FROM "${scratch}".pairs WHERE a = 60`)).toEqual([
      { n: 0 },
    ]);

    const bad = await apply(
      'items',
      [{ kind: 'insert', id: 'm', values: { name: 'x', mood: 'angry' } }],
      [1],
    ).expect(400);
    expect(bad.body.error.details).toMatchObject({ changeId: 'm', sqlState: '22P02' });
  });

  it('gives up within the time limit when rows stay locked, and can be cancelled', async () => {
    const quick = createTestApp({ queryTimeoutMs: 1000 });
    const holder = new pg.Client({
      host: pgEnv!.host,
      port: pgEnv!.port,
      user: pgEnv!.user,
      password: pgEnv!.password,
      database: pgEnv!.database,
    });
    await holder.connect();
    try {
      const quickId = await connect(quick, false);
      await holder.query('BEGIN');
      await holder.query(`SELECT * FROM "${scratch}".pairs WHERE a = 1 FOR UPDATE`);
      const changes: RowChange[] = [
        { kind: 'insert', id: 'i', values: { a: 70, b: 'zeta' } },
        { kind: 'update', id: 'u', keys: [{ a: 1, b: 'x' }], values: { note: 'locked' } },
      ];
      const timedOut = await apply('pairs', changes, [1, 1], { on: quickId, app: quick }).expect(
        504,
      );
      expect(timedOut.body.error.code).toBe('QUERY_TIMEOUT');

      // Cancelling a waiting apply stops it at once and saves nothing.
      const executionId = randomUUID();
      const pending = apply('pairs', changes, [1, 1], { executionId }).then((r) => r);
      await new Promise((resolve) => setTimeout(resolve, 400));
      expect(await ctx.services.rowChangesService.cancel(executionId)).toBe(true);
      const cancelled = await pending;
      expect(cancelled.status).toBe(409);
      expect(cancelled.body.error.code).toBe('QUERY_CANCELLED');
    } finally {
      await holder.query('ROLLBACK').catch(() => undefined);
      await holder.end();
      await quick.cleanup();
    }
    expect(await q(`SELECT count(*)::int AS n FROM "${scratch}".pairs WHERE a = 70`)).toEqual([
      { n: 0 },
    ]);
  });

  describe('exports', () => {
    const spec = (table: string, overrides: Partial<QuerySpec> = {}): QuerySpec => ({
      distinct: false,
      from: { table, alias: 't' },
      joins: [],
      select: [],
      where: null,
      groupBy: [],
      having: null,
      orderBy: [
        { expr: { kind: 'column', column: { table: 't', column: 'id' } }, direction: 'asc' },
      ],
      limit: 1,
      offset: 0,
      ...overrides,
    });
    const download = async (body: object, on = writable) => {
      const res = await request(ctx.app)
        .post(`/api/connections/${on}/databases/${scratch}/exports`)
        .send(body);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const file = await request(ctx.app)
        .get(exportTicketSchema.parse(res.body).url)
        .buffer(true)
        .parse(textParser as never)
        .expect(200);
      return { text: file.body as string, headers: file.headers };
    };

    beforeAll(async () => {
      await q(`DELETE FROM "${scratch}".items`);
      await q(
        `INSERT INTO "${scratch}".items (name, flag, price, doc, at, plain_at, tags, raw, mood)
         VALUES ('plain', true, 1.50, '{"a": 1}', '2026-01-31 09:30:00+00', '2026-01-31 09:30:00', '{x,"y z"}', '\\x0102', 'happy'),
                ($1, false, NULL, '[1, "two"]', NULL, NULL, '{}', NULL, NULL),
                ('', NULL, 0, NULL, NULL, NULL, NULL, NULL, 'it''s complicated'),
                ('back\\slash', NULL, NULL, '{"s": "q\\"uote"}', NULL, NULL, '{"a\\\\b"}', '\\x', NULL)`,
        ['has, comma and "quotes"\nand a newline'],
      );
    });

    it('streams CSV of the filtered, sorted query in batches', async () => {
      const { text, headers } = await download({
        query: spec('items', {
          select: ['id', 'name', 'flag', 'price', 'raw'].map((column) => ({
            kind: 'column' as const,
            column: { table: 't', column },
          })),
          where: {
            kind: 'group',
            op: 'and',
            items: [
              {
                kind: 'condition',
                left: { kind: 'column', column: { table: 't', column: 'name' } },
                operator: 'neq',
                right: { kind: 'value', value: '' },
              },
            ],
          },
          orderBy: [
            { expr: { kind: 'column', column: { table: 't', column: 'id' } }, direction: 'desc' },
          ],
        }),
        format: 'csv',
        scope: 'all',
        fileName: 'items',
      });
      expect(headers['content-type']).toBe('text/csv; charset=utf-8');
      const lines = text.slice(1).split('\r\n');
      expect(lines[0]).toBe('id,name,flag,price,raw');
      expect(lines).toHaveLength(5); // header, 3 rows, trailing empty
      expect(lines[1]).toMatch(/^\d+,back\\slash,,,""$/);
      expect(text).toContain(',"has, comma and ""quotes""\nand a newline",false,,\r\n');
      expect(lines.at(-2)).toMatch(/^\d+,plain,true,1\.50,0102$/);

      const big = await download({
        query: spec('big'),
        format: 'csv',
        scope: 'all',
        fileName: 'big',
      });
      const bigLines = big.text.slice(1).trimEnd().split('\r\n');
      expect(bigLines).toHaveLength(BIG_ROWS + 1);
      expect(bigLines.at(-1)).toBe(`${BIG_ROWS},${'x'.repeat(50)}`);

      const page = await download({
        query: spec('big', { limit: 10, offset: 20 }),
        format: 'csv',
        scope: 'page',
        fileName: 'page',
      });
      expect(page.text.slice(1).trimEnd().split('\r\n').slice(1, 2)).toEqual([
        `21,${'x'.repeat(50)}`,
      ]);
    });

    it('writes JSON with jsonb as values and NULLs kept', async () => {
      const { text, headers } = await download({
        query: spec('items'),
        format: 'json',
        scope: 'all',
        fileName: 'items',
      });
      expect(headers['content-type']).toBe('application/json; charset=utf-8');
      const rows = JSON.parse(text) as Record<string, unknown>[];
      expect(rows).toHaveLength(4);
      expect(rows[0]).toMatchObject({
        name: 'plain',
        flag: true,
        price: '1.50',
        doc: { a: 1 },
        tags: '{x,"y z"}',
        raw: '0102',
        mood: 'happy',
        total: '3.00',
      });
      expect(rows[1]).toMatchObject({ doc: [1, 'two'], price: null, at: null });
    });

    it('writes SQL INSERTs that re-import into a copy of the table', async () => {
      const { text, headers } = await download({
        query: spec('items'),
        format: 'sql',
        scope: 'all',
        fileName: 'items',
      });
      expect(headers['content-type']).toBe('application/sql; charset=utf-8');
      expect(headers['content-disposition']).toContain('items.sql');
      expect(text).toMatch(/\nBEGIN;\n/);
      expect(text.trimEnd().endsWith('COMMIT;')).toBe(true);
      expect(text).toContain(`INSERT INTO "${scratch}"."items" ("id", "name"`);
      expect(text).toContain('OVERRIDING SYSTEM VALUE');
      // The generated column is left out; PostgreSQL computes it again.
      expect(text).not.toContain('"total"');
      expect(text).toContain(`E'back\\\\slash'`);

      await q(`CREATE SCHEMA "${copy}"`);
      await q(`CREATE TABLE "${copy}".items (LIKE "${scratch}".items INCLUDING ALL)`);
      await admin.query(text.replaceAll(`"${scratch}"."items"`, `"${copy}"."items"`));
      const read = (schema: string) =>
        q(`SELECT to_jsonb(t) - 'uid' AS row, uid FROM "${schema}".items AS t ORDER BY id`);
      const [original, copied] = await Promise.all([read(scratch), read(copy)]);
      expect(copied).toEqual(original);
      expect(copied).toHaveLength(4);
    });

    it('stops an aborted download and leaves the connection usable', async () => {
      const server = http.createServer(ctx.app).listen(0, '127.0.0.1');
      await new Promise((resolve) => server.once('listening', resolve));
      const port = (server.address() as AddressInfo).port;
      try {
        // More aborts than the pool has sessions: each must give its session back.
        for (let i = 0; i < 12; i++) {
          const res = await request(ctx.app)
            .post(`/api/connections/${writable}/databases/${scratch}/exports`)
            .send({ query: spec('big'), format: 'json', scope: 'all', fileName: 'big' })
            .expect(200);
          const path = exportTicketSchema.parse(res.body).url;
          await new Promise<void>((resolve) => {
            const req = http.get({ host: '127.0.0.1', port, path }, (response) => {
              response.once('data', () => {
                req.destroy();
                resolve();
              });
            });
            req.on('error', () => resolve());
          });
          await new Promise((r) => setTimeout(r, 50));
        }
        const { text } = await download({
          query: spec('big', { limit: 5 }),
          format: 'csv',
          scope: 'page',
          fileName: 'after',
        });
        expect(text.slice(1).trimEnd().split('\r\n')).toHaveLength(6);
      } finally {
        server.close();
      }
    }, 60_000);

    it('refuses SQL exports that do not map onto one table', async () => {
      const res = await request(ctx.app)
        .post(`/api/connections/${writable}/databases/${scratch}/exports`)
        .send({
          query: spec('item_names'),
          format: 'sql',
          scope: 'all',
          fileName: 'v',
        })
        .expect(400);
      expect(res.body.error.message).toMatch(/view/);
    });
  });
});
