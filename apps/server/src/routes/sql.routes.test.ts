import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import mysql2 from 'mysql2/promise';
import { SQL_MAX_ROWS, sqlResultSchema } from '@jarvis/shared';
import { createTestApp, testMysql, type TestApp } from '../test/test-app.js';

const mysql = testMysql();
// Writes go to a throwaway database of their own: other test files read the demo
// schema in parallel and must never see these tables.
const scratch = `jarvis_sqltest_${randomUUID().slice(0, 8)}`;
const table = 'items';

async function admin(sql: string) {
  const connection = await mysql2.createConnection({
    host: mysql!.host,
    port: mysql!.port,
    user: mysql!.user,
    password: mysql!.password,
  });
  try {
    await connection.query(sql);
  } finally {
    await connection.end();
  }
}

describe.skipIf(!mysql)('typed SQL endpoint (live MySQL)', () => {
  let ctx: TestApp;
  let writable: string;
  let readOnly: string;
  let connectionIds: { writable: string; readOnly: string };

  const connect = async (readOnlyFlag: boolean) => {
    const { body: profile } = await request(ctx.app)
      .post('/api/connections')
      .send({
        name: readOnlyFlag ? 'Read-only' : 'Dev',
        host: mysql!.host,
        port: mysql!.port,
        user: mysql!.user,
        password: mysql!.password,
        ssl: { enabled: false, rejectUnauthorized: true },
        connectTimeoutMs: 5000,
        readOnly: readOnlyFlag,
      });
    await request(ctx.app).post(`/api/connections/${profile.id}/connect`).expect(200);
    return profile.id as string;
  };
  const url = (id: string, database = scratch) =>
    `/api/connections/${id}/databases/${database}/sql/execute`;
  const run = (
    sql: string,
    options: { confirmWrite?: boolean; on?: string; database?: string } = {},
  ) =>
    request(ctx.app)
      .post(url(options.on ?? writable, options.database))
      .send({ sql, executionId: randomUUID(), confirmWrite: options.confirmWrite ?? false });
  const write = (sql: string) => run(sql, { confirmWrite: true }).expect(200);

  beforeAll(async () => {
    await admin(`CREATE DATABASE \`${scratch}\``);
    ctx = createTestApp();
    connectionIds = { writable: await connect(false), readOnly: await connect(true) };
    writable = connectionIds.writable;
    await run(
      `CREATE TABLE \`${table}\` (id INT AUTO_INCREMENT PRIMARY KEY, name VARCHAR(40) NOT NULL)`,
      { confirmWrite: true },
    ).expect(200);
  });
  afterAll(async () => {
    await ctx.cleanup();
    await admin(`DROP DATABASE IF EXISTS \`${scratch}\``);
  });
  beforeEach(() => {
    writable = connectionIds.writable;
    readOnly = connectionIds.readOnly;
  });
  afterEach(async () => {
    await write(`DELETE FROM \`${table}\` WHERE id > 0`);
  });

  it('runs a typed SELECT in the chosen database without confirmation', async () => {
    const res = await run('select contact_id, first_name from ContactDetails order by 1;', {
      database: mysql!.database,
    }).expect(200);
    const result = sqlResultSchema.parse(res.body);
    expect(result).toMatchObject({ kind: 'rows', statement: 'SELECT', truncated: false });
    if (result.kind !== 'rows') throw new Error('expected rows');
    expect(result.columns.map((c) => c.name)).toEqual(['contact_id', 'first_name']);
    expect(result.rows[0]).toEqual([1, 'Asha']);
  });

  it('runs SHOW and DESCRIBE', async () => {
    const show = sqlResultSchema.parse((await run('SHOW TABLES').expect(200)).body);
    expect(show.kind).toBe('rows');
    const describe = sqlResultSchema.parse((await run(`DESCRIBE \`${table}\``).expect(200)).body);
    expect(describe.kind === 'rows' && describe.rowCount).toBe(2);
  });

  it('asks for confirmation before INSERT, UPDATE and DELETE', async () => {
    const res = await run(`UPDATE \`${table}\` SET name = 'x'`).expect(428);
    expect(res.body.error.code).toBe('CONFIRMATION_REQUIRED');
    expect(res.body.error.details).toMatchObject({ statement: 'UPDATE' });
    expect(res.body.error.details.warnings[0]).toMatch(/every row/);
    await run(`INSERT INTO \`${table}\` (name) VALUES ('a')`).expect(428);
    await run(`DELETE FROM \`${table}\``).expect(428);
  });

  it('inserts, updates and deletes once confirmed, reporting affected rows', async () => {
    const insert = sqlResultSchema.parse(
      (await write(`INSERT INTO \`${table}\` (name) VALUES ('a'), ('b'), ('c')`)).body,
    );
    expect(insert).toMatchObject({ kind: 'ok', statement: 'INSERT', affectedRows: 3 });
    expect(insert.kind === 'ok' && Number(insert.insertId)).toBeGreaterThan(0);

    const update = sqlResultSchema.parse(
      (await write(`UPDATE \`${table}\` SET name = 'z' WHERE name IN ('a', 'b', 'z')`)).body,
    );
    expect(update).toMatchObject({ kind: 'ok', affectedRows: 2, changedRows: 2 });

    const remove = sqlResultSchema.parse(
      (await write(`DELETE FROM \`${table}\` WHERE name = 'z'`)).body,
    );
    expect(remove).toMatchObject({ kind: 'ok', statement: 'DELETE', affectedRows: 2 });

    const left = sqlResultSchema.parse(
      (await run(`SELECT name FROM \`${table}\``).expect(200)).body,
    );
    expect(left.kind === 'rows' && left.rows).toEqual([['c']]);
  });

  it('reports schema changes so the client can reload the schema', async () => {
    const alter = sqlResultSchema.parse(
      (await write(`ALTER TABLE \`${table}\` ADD COLUMN note VARCHAR(10) NULL`)).body,
    );
    expect(alter).toMatchObject({ kind: 'ok', schemaChanged: true });
    await write(`ALTER TABLE \`${table}\` DROP COLUMN note`);
  });

  it('stops reading after the row limit and says so', async () => {
    const res = await run(
      // 100 × 100 = 10,000 rows (recursion alone is capped at 1,000 levels).
      'WITH RECURSIVE n (i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 100) SELECT a.i FROM n a CROSS JOIN n b',
    );
    expect(res.body).toMatchObject({ kind: 'rows' });
    const result = sqlResultSchema.parse(res.body);
    expect(result).toMatchObject({ kind: 'rows', rowCount: SQL_MAX_ROWS, truncated: true });
  });

  it('refuses several statements, transactions and session settings', async () => {
    const several = await run('SELECT 1; DELETE FROM t').expect(400);
    expect(several.body.error.message).toMatch(/one statement at a time/);
    expect((await run('BEGIN').expect(400)).body.error.message).toMatch(/Transactions/);
    await run('SET @x = 1').expect(400);
    await run('USE mysql').expect(400);
  });

  it('returns MySQL errors with their code', async () => {
    const res = await run('SELECT * FROM no_such_table_here').expect(400);
    expect(res.body.error.code).toBe('DB_QUERY_FAILED');
    expect(res.body.error.details.mysqlCode).toBe('ER_NO_SUCH_TABLE');
  });

  it('does not leak session state between statements', async () => {
    await write(`CREATE TEMPORARY TABLE \`${table}_tmp\` (id INT)`);
    const res = await run(`SELECT * FROM \`${table}_tmp\``).expect(400);
    expect(res.body.error.details.mysqlCode).toBe('ER_NO_SUCH_TABLE');
  });

  describe('on a read-only connection', () => {
    it('allows reads', async () => {
      const res = await run('SELECT COUNT(*) AS n FROM ContactDetails', {
        on: readOnly,
        database: mysql!.database,
      }).expect(200);
      expect(sqlResultSchema.parse(res.body).kind).toBe('rows');
    });

    it.each([
      `UPDATE \`${table}\` SET name = 'x' WHERE id = 1`,
      `DROP TABLE \`${table}\``,
      'CALL some_procedure()',
      `WITH x AS (SELECT 1) DELETE FROM \`${table}\``,
    ])('refuses %j even when confirmed', async (sql) => {
      const res = await run(sql, { on: readOnly, confirmWrite: true }).expect(403);
      expect(res.body.error.code).toBe('READ_ONLY');
    });

    it('has MySQL refuse a write even if it got past classification', async () => {
      // Straight to the executor, as if the classifier had called this UPDATE a read.
      const attempt = ctx.services.sqlService['executor'].executeText({
        executionId: randomUUID(),
        connectionId: readOnly,
        database: scratch,
        sql: `UPDATE \`${table}\` SET name = 'x'`,
        readOnly: true,
        maxRows: 10,
      });
      await expect(attempt).rejects.toMatchObject({
        details: { mysqlCode: 'ER_CANT_EXECUTE_IN_READ_ONLY_TRANSACTION' },
      });
    });
  });

  it("runs the builder's displaySql to the same rows as the QuerySpec (Edit as SQL)", async () => {
    await write(
      `INSERT INTO \`${table}\` (name) VALUES ('it''s'), ('back\\\\slash'), ('50%'), ('a_b'), ('plain')`,
    );
    const value = (v: string) => ({
      kind: 'condition' as const,
      left: { kind: 'column' as const, column: { table: 'i', column: 'name' } },
      operator: 'contains' as const,
      right: { kind: 'value' as const, value: v },
    });
    const spec = {
      distinct: false,
      from: { table, alias: 'i' },
      joins: [],
      select: [],
      where: { kind: 'group', op: 'or', items: ["'", '\\', '%', '_'].map(value) },
      groupBy: [],
      having: null,
      orderBy: [
        {
          expr: { kind: 'column', column: { table: 'i', column: 'name' } },
          direction: 'asc',
        },
      ],
      limit: 100,
      offset: 0,
    };
    const base = `/api/connections/${writable}/databases/${scratch}/query`;
    const compiled = await request(ctx.app).post(`${base}/compile`).send(spec).expect(200);
    const viaSpec = await request(ctx.app)
      .post(`${base}/execute`)
      .send({ query: spec, executionId: randomUUID() })
      .expect(200);
    const viaText = sqlResultSchema.parse((await run(compiled.body.displaySql).expect(200)).body);
    expect(viaSpec.body.rows.map((r: unknown[]) => r[1])).toEqual([
      '50%',
      'a_b',
      'back\\slash',
      "it's",
    ]);
    expect(viaText.kind === 'rows' && viaText.rows).toEqual(viaSpec.body.rows);
  });

  it('can be cancelled through the shared cancel endpoint', async () => {
    const executionId = randomUUID();
    const pending = request(ctx.app)
      .post(url(writable))
      .send({ sql: 'SELECT SLEEP(5)', executionId })
      // supertest only sends once the request is awaited or then'd.
      .then((r) => r);
    await new Promise((resolve) => setTimeout(resolve, 300));
    const cancel = await request(ctx.app)
      .post(`/api/query-executions/${executionId}/cancel`)
      .expect(200);
    expect(cancel.body).toEqual({ cancelled: true });
    const res = await pending;
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('QUERY_CANCELLED');
  });
});
