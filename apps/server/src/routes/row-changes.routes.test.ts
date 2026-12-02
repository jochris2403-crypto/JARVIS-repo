import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import mysql2 from 'mysql2/promise';
import {
  rowChangesApplyResultSchema,
  rowChangesPreviewSchema,
  type RowChange,
} from '@jarvis/shared';
import { createTestApp, testMysql, type TestApp } from '../test/test-app.js';

const mysql = testMysql();
// Writes go to a throwaway database of their own; jarvis_demo is never touched.
const scratch = `jarvis_rowtest_${randomUUID().slice(0, 8)}`;

async function admin(sql: string, params: unknown[] = []) {
  const connection = await mysql2.createConnection({
    host: mysql!.host,
    port: mysql!.port,
    user: mysql!.user,
    password: mysql!.password,
    database:
      sql.startsWith('CREATE DATABASE') || sql.startsWith('DROP DATABASE') ? undefined : scratch,
    supportBigNumbers: true,
    dateStrings: true,
  });
  try {
    const [rows] = await connection.query(sql, params);
    return rows as Record<string, unknown>[];
  } finally {
    await connection.end();
  }
}

describe.skipIf(!mysql)('row changes endpoints (live MySQL)', () => {
  let ctx: TestApp;
  let writable: string;
  let readOnly: string;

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
  const url = (table: string, step: 'preview' | 'apply', on = writable) =>
    `/api/connections/${on}/databases/${scratch}/tables/${table}/changes/${step}`;
  const preview = (table: string, changes: RowChange[], on?: string) =>
    request(ctx.app)
      .post(url(table, 'preview', on))
      .send({ changes });
  const apply = (table: string, changes: RowChange[], expected: number[], confirm = true) =>
    request(ctx.app)
      .post(url(table, 'apply'))
      .send({ changes, expected, confirm, executionId: randomUUID() });
  /** Preview, then apply with the counts the preview reported. */
  const previewAndApply = async (table: string, changes: RowChange[]) => {
    const shown = rowChangesPreviewSchema.parse((await preview(table, changes).expect(200)).body);
    const res = await apply(
      table,
      changes,
      shown.statements.map((s) => s.matchedRows),
    );
    return { shown, res };
  };
  const ok = (res: { status: number; body: unknown }) => {
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body;
  };

  beforeAll(async () => {
    await admin(`CREATE DATABASE \`${scratch}\``);
    await admin(
      `CREATE TABLE parents (
        id INT AUTO_INCREMENT PRIMARY KEY,
        name VARCHAR(10) NOT NULL,
        price DECIMAL(30,10) NULL,
        big BIGINT UNSIGNED NULL,
        doc JSON NULL,
        bin VARBINARY(64) NULL,
        status ENUM('new','done') NOT NULL DEFAULT 'new',
        created DATETIME(3) NULL,
        doubled INT GENERATED ALWAYS AS (CHAR_LENGTH(name)) VIRTUAL,
        UNIQUE KEY uq_name (name)
      ) ENGINE=InnoDB`,
    );
    await admin(
      `CREATE TABLE children (
        id INT AUTO_INCREMENT PRIMARY KEY,
        parent_id INT NOT NULL,
        CONSTRAINT fk_child_parent FOREIGN KEY (parent_id) REFERENCES parents (id) ON DELETE CASCADE
      ) ENGINE=InnoDB`,
    );
    await admin(
      `CREATE TABLE pins (
        id INT AUTO_INCREMENT PRIMARY KEY,
        parent_id INT NOT NULL,
        CONSTRAINT fk_pin_parent FOREIGN KEY (parent_id) REFERENCES parents (id) ON DELETE RESTRICT
      ) ENGINE=InnoDB`,
    );
    await admin(
      'CREATE TABLE coded (code CHAR(3) NOT NULL, region INT NOT NULL, label VARCHAR(20), UNIQUE KEY uq (code, region))',
    );
    await admin('CREATE TABLE loose (a INT, b INT)');
    await admin('CREATE VIEW parent_names AS SELECT id, name FROM parents');
    ctx = createTestApp();
    writable = await connect(false);
    readOnly = await connect(true);
  });
  afterAll(async () => {
    await ctx?.cleanup();
    await admin(`DROP DATABASE IF EXISTS \`${scratch}\``);
  });
  beforeEach(async () => {
    await admin('DELETE FROM pins');
    await admin('DELETE FROM children');
    await admin('DELETE FROM parents');
    await admin('DELETE FROM coded');
    await admin(
      `INSERT INTO parents (id, name, price, big) VALUES (1, 'alpha', 1.5, 1), (2, 'beta', NULL, NULL), (3, 'gamma', NULL, NULL)`,
    );
  });

  it('previews parameterised statements with readable SQL and affected-row counts', async () => {
    const res = await preview('parents', [
      { kind: 'update', id: 'u1', keys: [{ id: 1 }], values: { name: "o'neil" } },
      { kind: 'delete', id: 'd1', keys: [{ id: 2 }, { id: 3 }, { id: 99 }] },
      { kind: 'insert', id: 'i1', values: { name: 'delta', status: { default: true } } },
    ]).expect(200);
    const shown = rowChangesPreviewSchema.parse(res.body);
    const [update, remove, insert] = shown.statements;
    expect(update!.sql).toBe(
      `UPDATE \`${scratch}\`.\`parents\` SET \`name\` = ? WHERE \`id\` IN (?) LIMIT 1`,
    );
    expect(update!.displaySql).toContain(`SET \`name\` = 'o\\'neil' WHERE \`id\` IN (1)`);
    expect(update).toMatchObject({ requestedRows: 1, matchedRows: 1, warnings: [] });
    expect(remove).toMatchObject({ requestedRows: 3, matchedRows: 2 });
    expect(remove!.warnings[0]).toMatch(/Only 2 of 3 rows still exist/);
    expect(insert!.sql).toBe(
      `INSERT INTO \`${scratch}\`.\`parents\` (\`name\`, \`status\`) VALUES (?, DEFAULT)`,
    );
    expect(insert!.matchedRows).toBe(1);
    // The preview changed nothing.
    expect(await admin('SELECT COUNT(*) AS n FROM parents')).toEqual([{ n: 3 }]);
  });

  it('warns about a vanished row, a duplicate key and cascades through foreign keys', async () => {
    await admin('INSERT INTO children (parent_id) VALUES (1), (1)');
    await admin('INSERT INTO pins (parent_id) VALUES (2)');
    const shown = rowChangesPreviewSchema.parse(
      (
        await preview('parents', [
          { kind: 'update', id: 'gone', keys: [{ id: 42 }], values: { name: 'x' } },
          { kind: 'insert', id: 'dup', values: { name: 'alpha' } },
          { kind: 'delete', id: 'cascade', keys: [{ id: 1 }] },
          { kind: 'delete', id: 'restrict', keys: [{ id: 2 }] },
        ]).expect(200)
      ).body,
    );
    const [gone, dup, cascade, restrict] = shown.statements;
    expect(gone!.matchedRows).toBe(0);
    expect(gone!.warnings[0]).toMatch(/No row matches this key/);
    expect(dup!.warnings.join(' ')).toMatch(/name = 'alpha' already exists/);
    expect(cascade!.cascades).toEqual([
      { table: 'children', constraint: 'fk_child_parent', action: 'CASCADE', rows: 2 },
    ]);
    expect(cascade!.warnings.join(' ')).toMatch(/Also deletes 2 rows in children/);
    expect(restrict!.warnings.join(' ')).toMatch(/MySQL will refuse/);
  });

  it('applies a batch in one transaction and reports affected rows', async () => {
    const { res } = await previewAndApply('parents', [
      {
        kind: 'insert',
        id: 'i1',
        values: { name: 'delta', price: '12345678901234567890.0123456789' },
      },
      {
        kind: 'update',
        id: 'u1',
        keys: [{ id: 1 }],
        values: { name: 'ALPHA', big: '18446744073709551615' },
      },
      { kind: 'update', id: 'same', keys: [{ id: 2 }], values: { name: 'beta' } },
      { kind: 'delete', id: 'd1', keys: [{ id: 3 }] },
    ]);
    const result = rowChangesApplyResultSchema.parse(ok(res));
    const [insert, update, same, remove] = result.results;
    expect(insert).toMatchObject({ kind: 'insert', affectedRows: 1 });
    expect(Number(insert!.insertId)).toBeGreaterThan(3);
    expect(update).toMatchObject({ affectedRows: 1 });
    // mysql2 connects with FOUND_ROWS: affected rows counts matched rows, even when unchanged.
    expect(same!.affectedRows).toBe(1);
    expect(remove).toMatchObject({ kind: 'delete', affectedRows: 1 });
    const rows = await admin('SELECT id, name, price, big FROM parents ORDER BY id');
    expect(rows).toEqual([
      { id: 1, name: 'ALPHA', price: '1.5000000000', big: '18446744073709551615' },
      { id: 2, name: 'beta', price: null, big: null },
      { id: insert!.insertId, name: 'delta', price: '12345678901234567890.0123456789', big: null },
    ]);
  });

  it('round-trips binary, JSON, NULL, DEFAULT and fractional datetimes', async () => {
    const { res } = await previewAndApply('parents', [
      {
        kind: 'update',
        id: 'u',
        keys: [{ id: 2 }],
        values: {
          bin: { hex: '00ff10' },
          doc: '{"n": 12345678901234567890, "s": "é"}',
          created: '2026-02-03 04:05:06.789',
          status: 'done',
          price: null,
        },
      },
    ]);
    ok(res);
    const [row] = await admin(
      'SELECT HEX(bin) AS bin, doc->>"$.s" AS s, JSON_EXTRACT(doc, "$.n") AS n, created, status, price FROM parents WHERE id = 2',
    );
    expect(row).toEqual({
      bin: '00FF10',
      s: 'é',
      n: '12345678901234567890',
      created: '2026-02-03 04:05:06.789',
      status: 'done',
      price: null,
    });
    ok(
      (
        await previewAndApply('parents', [
          { kind: 'update', id: 'd', keys: [{ id: 2 }], values: { status: { default: true } } },
        ])
      ).res,
    );
    expect(await admin('SELECT status FROM parents WHERE id = 2')).toEqual([{ status: 'new' }]);
  });

  it('bulk-updates and bulk-deletes selected rows', async () => {
    const keys = [{ id: 1 }, { id: 2 }, { id: 3 }];
    const set = await previewAndApply('parents', [
      { kind: 'update', id: 'bulk', keys, values: { status: 'done' } },
    ]);
    expect(set.shown.statements[0]!.matchedRows).toBe(3);
    expect(rowChangesApplyResultSchema.parse(ok(set.res)).results[0]!.affectedRows).toBe(3);
    const del = await previewAndApply('parents', [
      { kind: 'delete', id: 'bulk', keys: keys.slice(0, 2) },
    ]);
    expect(rowChangesApplyResultSchema.parse(ok(del.res)).results[0]!.affectedRows).toBe(2);
    expect(await admin('SELECT id FROM parents')).toEqual([{ id: 3 }]);
  });

  it('rolls everything back when the data changed after the preview', async () => {
    const changes: RowChange[] = [
      { kind: 'update', id: 'first', keys: [{ id: 1 }], values: { name: 'changed' } },
      { kind: 'delete', id: 'second', keys: [{ id: 2 }] },
    ];
    const shown = rowChangesPreviewSchema.parse(
      (await preview('parents', changes).expect(200)).body,
    );
    // Someone else deletes row 2 in the meantime.
    await admin('DELETE FROM parents WHERE id = 2');
    const res = await apply(
      'parents',
      changes,
      shown.statements.map((s) => s.matchedRows),
    ).expect(409);
    expect(res.body.error.code).toBe('CONFLICT');
    expect(res.body.error.message).toMatch(
      /Change 2 .*preview found 1 matching row, now there are 0/,
    );
    expect(res.body.error.details).toMatchObject({
      changeId: 'second',
      changeIndex: 1,
      expected: 1,
      actual: 0,
    });
    // The first change was rolled back with it.
    expect(await admin('SELECT name FROM parents WHERE id = 1')).toEqual([{ name: 'alpha' }]);
  });

  it('reports which change MySQL rejected, and keeps nothing', async () => {
    await admin('INSERT INTO pins (parent_id) VALUES (3)');
    const cases: [RowChange, RegExp, string][] = [
      [{ kind: 'insert', id: 'dup', values: { name: 'beta' } }, /same unique key/, 'ER_DUP_ENTRY'],
      [
        { kind: 'delete', id: 'ref', keys: [{ id: 3 }] },
        /reference this row/,
        'ER_ROW_IS_REFERENCED_2',
      ],
      [
        { kind: 'update', id: 'long', keys: [{ id: 2 }], values: { name: 'far too long a name' } },
        /too long/,
        'ER_DATA_TOO_LONG',
      ],
    ];
    for (const [change, message, mysqlCode] of cases) {
      const res = await apply(
        'parents',
        [{ kind: 'update', id: 'ok', keys: [{ id: 1 }], values: { name: 'kept?' } }, change],
        [1, 1],
      ).expect(400);
      expect(res.body.error.code).toBe('DB_QUERY_FAILED');
      expect(res.body.error.message).toMatch(/^Change 2 /);
      expect(res.body.error.message).toMatch(message);
      expect(res.body.error.details).toMatchObject({
        changeId: change.id,
        changeIndex: 1,
        mysqlCode,
      });
    }
    expect(await admin('SELECT name FROM parents WHERE id = 1')).toEqual([{ name: 'alpha' }]);
  });

  it('addresses rows of a table without a primary key by its NOT NULL unique key', async () => {
    const { res } = await previewAndApply('coded', [
      { kind: 'insert', id: 'a', values: { code: 'ABC', region: 1, label: 'one' } },
    ]);
    ok(res);
    const shown = rowChangesPreviewSchema.parse(
      (
        await preview('coded', [
          { kind: 'update', id: 'u', keys: [{ code: 'ABC', region: 1 }], values: { label: 'uno' } },
        ]).expect(200)
      ).body,
    );
    expect(shown.statements[0]!.sql).toContain('WHERE (`code`, `region`) IN ((?, ?)) LIMIT 1');
    expect(shown.statements[0]!.matchedRows).toBe(1);
  });

  it('gives up within the time limit when rows stay locked, saving nothing', async () => {
    const quick = createTestApp({ queryTimeoutMs: 1000 });
    const holder = await mysql2.createConnection({
      host: mysql!.host,
      port: mysql!.port,
      user: mysql!.user,
      password: mysql!.password,
      database: scratch,
    });
    try {
      const { body: profile } = await request(quick.app)
        .post('/api/connections')
        .send({
          name: 'Quick',
          host: mysql!.host,
          port: mysql!.port,
          user: mysql!.user,
          password: mysql!.password,
          ssl: { enabled: false, rejectUnauthorized: true },
          connectTimeoutMs: 5000,
          readOnly: false,
        });
      await request(quick.app).post(`/api/connections/${profile.id}/connect`).expect(200);
      await holder.query('START TRANSACTION');
      await holder.query('SELECT * FROM parents WHERE id = 1 FOR UPDATE');
      const res = await request(quick.app)
        .post(`/api/connections/${profile.id}/databases/${scratch}/tables/parents/changes/apply`)
        .send({
          changes: [
            { kind: 'insert', id: 'i', values: { name: 'zeta' } },
            { kind: 'update', id: 'u', keys: [{ id: 1 }], values: { name: 'x' } },
          ],
          expected: [1, 1],
          confirm: true,
          executionId: randomUUID(),
        })
        .expect(504);
      expect(res.body.error.code).toBe('QUERY_TIMEOUT');
    } finally {
      await holder.query('ROLLBACK').catch(() => undefined);
      await holder.end();
      await quick.cleanup();
    }
    expect(await admin("SELECT COUNT(*) AS n FROM parents WHERE name = 'zeta'")).toEqual([
      { n: 0 },
    ]);
  });

  it('requires confirmation, a writable connection, a table with a key and known columns', async () => {
    const change: RowChange = { kind: 'update', id: 'u', keys: [{ id: 1 }], values: { name: 'x' } };
    expect((await apply('parents', [change], [1], false).expect(428)).body.error.code).toBe(
      'CONFIRMATION_REQUIRED',
    );
    expect((await preview('parents', [change], readOnly).expect(403)).body.error.code).toBe(
      'READ_ONLY',
    );
    await request(ctx.app)
      .post(url('parents', 'apply', readOnly))
      .send({ changes: [change], expected: [1], confirm: true, executionId: randomUUID() })
      .expect(403);
    expect((await preview('parent_names', [change]).expect(400)).body.error.message).toMatch(
      /view/,
    );
    expect(
      (await preview('loose', [{ kind: 'delete', id: 'd', keys: [{ a: 1 }] }]).expect(400)).body
        .error.message,
    ).toMatch(/no primary key/);
    await preview('parents', [{ ...change, values: { nope: 1 } }]).expect(404);
    await preview('parents', [{ ...change, values: { doubled: 4 } }]).expect(400);
    await preview('parents', [{ ...change, keys: [{ name: 'alpha' }] }]).expect(400);
    await preview('missing', [change]).expect(404);
    // Names that try to break out of quoting never reach SQL: they are not in the schema.
    await preview('parents', [{ ...change, values: { 'name` = 1; --': 'x' } }]).expect(404);
    await apply('parents', [change], []).expect(422);
    expect(await admin('SELECT name FROM parents WHERE id = 1')).toEqual([{ name: 'alpha' }]);
  });
});
