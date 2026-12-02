import http from 'node:http';
import type { AddressInfo } from 'node:net';
import mysql2 from 'mysql2/promise';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { exportTicketSchema, type QuerySpec } from '@jarvis/shared';
import { contentDisposition, csvField } from '../services/export.service.js';
import { createTestApp, testMysql, type TestApp } from '../test/test-app.js';

const mysql = testMysql();
const ODD_DB = 'jarvis_export_test';
const ODD_TABLE = 'odd "name", ünïcode';
const BIG_TABLE = 'big';
const BIG_ROWS = 60_000;

describe('csv and file names', () => {
  it('quotes only what needs quoting and keeps NULL apart from empty text', () => {
    expect(csvField(null)).toBe('');
    expect(csvField('')).toBe('""');
    expect(csvField('plain')).toBe('plain');
    expect(csvField('a,b')).toBe('"a,b"');
    expect(csvField('say "hi"')).toBe('"say ""hi"""');
    expect(csvField('line\nbreak')).toBe('"line\nbreak"');
    expect(csvField(12.5)).toBe('12.5');
    expect(csvField(Buffer.from([0xde, 0xad]))).toBe('dead');
    expect(csvField({ a: 1 })).toBe('"{""a"":1}"');
  });

  it('builds a safe Content-Disposition for any table name', () => {
    expect(contentDisposition('orders', 'csv')).toBe(
      `attachment; filename="orders.csv"; filename*=UTF-8''orders.csv`,
    );
    const odd = contentDisposition('a/b "c" ü\n', 'json');
    expect(odd).toContain('filename="a_b _c_ _');
    expect(odd).toContain("filename*=UTF-8''a_b%20_c_%20%C3%BC");
    expect(odd).not.toMatch(/[\r\n]/);
  });
});

describe.skipIf(!mysql)('exports (live MySQL)', () => {
  let ctx: TestApp;
  let base: string;
  let connectionId: string;

  const root = () =>
    mysql2.createConnection({
      host: mysql!.host,
      port: mysql!.port,
      user: mysql!.user,
      password: mysql!.password,
      multipleStatements: false,
    });

  beforeAll(async () => {
    const conn = await root();
    await conn.query(`DROP DATABASE IF EXISTS \`${ODD_DB}\``);
    await conn.query(`CREATE DATABASE \`${ODD_DB}\``);
    await conn.query(
      `CREATE TABLE \`${ODD_DB}\`.\`${ODD_TABLE}\` (id INT PRIMARY KEY, label VARCHAR(40) NULL, amount DECIMAL(20,4), raw VARBINARY(8), doc JSON)`,
    );
    await conn.query(`INSERT INTO \`${ODD_DB}\`.\`${ODD_TABLE}\` VALUES ?`, [
      [
        [1, 'plain', '1.5000', Buffer.from([1, 2]), JSON.stringify({ a: 1 })],
        [2, 'has, comma and "quotes"\nand a newline', '12345678901234.1234', null, null],
        [3, '', '0', null, null],
        [4, null, null, null, null],
      ],
    ]);
    await conn.query(`CREATE TABLE \`${ODD_DB}\`.${BIG_TABLE} (id INT PRIMARY KEY, pad CHAR(100))`);
    await conn.query('SET SESSION cte_max_recursion_depth = 100000');
    await conn.query(
      `INSERT INTO \`${ODD_DB}\`.${BIG_TABLE}
         WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${BIG_ROWS})
       SELECT i, REPEAT('x', 100) FROM n`,
    );
    await conn.end();
  }, 60_000);

  afterAll(async () => {
    const conn = await root();
    await conn.query(`DROP DATABASE IF EXISTS \`${ODD_DB}\``);
    await conn.end();
  });

  beforeEach(async () => {
    ctx = createTestApp();
    const { body: profile } = await request(ctx.app)
      .post('/api/connections')
      .send({
        name: 'Dev',
        host: mysql!.host,
        port: mysql!.port,
        user: mysql!.user,
        password: mysql!.password,
        ssl: { enabled: false, rejectUnauthorized: true },
        connectTimeoutMs: 5000,
        readOnly: false,
      });
    connectionId = profile.id;
    await request(ctx.app).post(`/api/connections/${connectionId}/connect`).expect(200);
    base = `/api/connections/${connectionId}/databases/${ODD_DB}`;
  });
  afterEach(() => ctx.cleanup());

  const spec = (table: string, overrides: Partial<QuerySpec> = {}): QuerySpec => ({
    distinct: false,
    from: { table, alias: 't' },
    joins: [],
    select: [],
    where: null,
    groupBy: [],
    having: null,
    orderBy: [{ expr: { kind: 'column', column: { table: 't', column: 'id' } }, direction: 'asc' }],
    limit: 1,
    offset: 0,
    ...overrides,
  });

  const prepare = async (body: object) => {
    const res = await request(ctx.app).post(`${base}/exports`).send(body).expect(200);
    return exportTicketSchema.parse(res.body).url;
  };

  it('streams every matching row as CSV, ignoring the page limit for "all"', async () => {
    const url = await prepare({
      query: spec(ODD_TABLE),
      format: 'csv',
      scope: 'all',
      fileName: ODD_TABLE,
    });
    const res = await request(ctx.app)
      .get(url)
      .buffer(true)
      .parse(textParser as never)
      .expect(200);
    expect(res.headers['content-type']).toBe('text/csv; charset=utf-8');
    expect(res.headers['content-disposition']).toContain(
      "filename*=UTF-8''odd%20_name_%2C%20%C3%BCn%C3%AFcode.csv",
    );
    const text = res.body as string;
    expect(text.charCodeAt(0)).toBe(0xfeff);
    const lines = text.slice(1).split('\r\n');
    expect(lines[0]).toBe('id,label,amount,raw,doc');
    expect(lines[1]).toMatch(/^1,plain,1\.5000,0102,"\{""a"": ?1\}"$/);
    // Quotes, commas and the newline stay inside one quoted field; decimals keep every digit.
    expect(text).toContain('2,"has, comma and ""quotes""\nand a newline",12345678901234.1234,,');
    expect(text).toContain('\r\n3,"",0.0000,,\r\n');
    expect(text).toContain('\r\n4,,,,\r\n');
  });

  it('writes valid JSON, with NULLs and exact decimals', async () => {
    const url = await prepare({
      query: spec(ODD_TABLE),
      format: 'json',
      scope: 'all',
      fileName: 'x',
    });
    const res = await request(ctx.app)
      .get(url)
      .buffer(true)
      .parse(textParser as never)
      .expect(200);
    const rows = JSON.parse(res.body as string) as Record<string, unknown>[];
    expect(rows).toHaveLength(4);
    expect(rows[1]).toMatchObject({ id: 2, amount: '12345678901234.1234', raw: null });
    expect(rows[0]).toMatchObject({ raw: '0102', doc: { a: 1 } });
    expect(rows[3]).toEqual({ id: 4, label: null, amount: null, raw: null, doc: null });
  });

  it('writes exactly the page for "page", and an empty result as just the header', async () => {
    const page = await prepare({
      query: spec(ODD_TABLE, { limit: 2, offset: 1 }),
      format: 'json',
      scope: 'page',
      fileName: 'p',
    });
    const res = await request(ctx.app)
      .get(page)
      .buffer(true)
      .parse(textParser as never);
    expect((JSON.parse(res.body as string) as { id: number }[]).map((r) => r.id)).toEqual([2, 3]);

    const none = await prepare({
      query: spec(ODD_TABLE, {
        where: {
          kind: 'group',
          op: 'and',
          items: [
            {
              kind: 'condition',
              left: { kind: 'column', column: { table: 't', column: 'id' } },
              operator: 'gt',
              right: { kind: 'value', value: 100 },
            },
          ],
        },
      }),
      format: 'csv',
      scope: 'all',
      fileName: 'n',
    });
    const empty = await request(ctx.app)
      .get(none)
      .buffer(true)
      .parse(textParser as never);
    expect((empty.body as string).slice(1)).toBe('id,label,amount,raw,doc\r\n');
  });

  it('uses each download link once', async () => {
    const url = await prepare({
      query: spec(ODD_TABLE),
      format: 'csv',
      scope: 'all',
      fileName: 'x',
    });
    await request(ctx.app).get(url).expect(200);
    const again = await request(ctx.app).get(url).expect(404);
    expect(again.body.error.message).toMatch(/expired/);
    await request(ctx.app).get('/api/exports/not-a-token').expect(422);
  });

  it('validates the spec against the schema before issuing a link', async () => {
    const res = await request(ctx.app)
      .post(`${base}/exports`)
      .send({ query: spec('no_such_table'), format: 'csv', scope: 'all', fileName: 'x' });
    expect(res.status).toBe(422);
  });

  it('requires an open session', async () => {
    await request(ctx.app).post(`/api/connections/${connectionId}/disconnect`).expect(200);
    const res = await request(ctx.app)
      .post(`${base}/exports`)
      .send({ query: spec(ODD_TABLE), format: 'csv', scope: 'all', fileName: 'x' });
    expect(res.body.error.code).toBe('NOT_CONNECTED');
  });

  it('streams large tables, and an aborted download leaves the pool usable', async () => {
    const server = http.createServer(ctx.app).listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    const port = (server.address() as AddressInfo).port;
    try {
      // Full download: every row arrives.
      const full = await prepare({
        query: spec(BIG_TABLE),
        format: 'csv',
        scope: 'all',
        fileName: 'big',
      });
      const lines = await new Promise<number>((resolve, reject) => {
        http
          .get({ host: '127.0.0.1', port, path: full }, (res) => {
            let count = 0;
            res.on('data', (chunk: Buffer) => {
              for (const byte of chunk) if (byte === 10) count++;
            });
            res.on('end', () => resolve(count));
          })
          .on('error', reject);
      });
      expect(lines).toBe(BIG_ROWS + 1);

      // Abort after the first chunk, several times over: more than the pool's 5 connections.
      for (let i = 0; i < 7; i++) {
        const url = await prepare({
          query: spec(BIG_TABLE),
          format: 'json',
          scope: 'all',
          fileName: 'big',
        });
        await new Promise<void>((resolve) => {
          const req = http.get({ host: '127.0.0.1', port, path: url }, (res) => {
            res.once('data', () => {
              req.destroy();
              resolve();
            });
          });
          req.on('error', () => resolve());
        });
        // Give the server a moment to notice and clean up.
        await new Promise((r) => setTimeout(r, 50));
      }
      const after = await request(ctx.app).get(`${base}/schema`).expect(200);
      expect(after.body.tables).toHaveLength(2);
    } finally {
      server.close();
    }
  }, 60_000);
});

function textParser(
  res: NodeJS.ReadableStream & { setEncoding: (e: string) => void },
  done: (err: Error | null, body: string) => void,
) {
  let data = '';
  res.setEncoding('utf8');
  res.on('data', (chunk: string) => (data += chunk));
  res.on('end', () => done(null, data));
}
