import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import mysql2 from 'mysql2/promise';
import {
  charsetListSchema,
  manageApplyResultSchema,
  managedDatabaseListSchema,
  managePreviewSchema,
  type ManageOperation,
} from '@jarvis/shared';
import { createTestApp, testMysql, type TestApp } from '../test/test-app.js';

const mysql = testMysql();
// Throwaway databases only; the demo schema is never touched.
const suffix = randomUUID().replaceAll('-', '').slice(0, 12);
const scratch = `jarvis_managetest_${suffix}`;
const created = `jarvis_managetest_${suffix}_new`;

async function admin<T = unknown>(sql: string): Promise<T> {
  const connection = await mysql2.createConnection({
    host: mysql!.host,
    port: mysql!.port,
    user: mysql!.user,
    password: mysql!.password,
  });
  try {
    const [rows] = await connection.query(sql);
    return rows as T;
  } finally {
    await connection.end();
  }
}

describe.skipIf(!mysql)('database management endpoints (live MySQL)', () => {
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
  const preview = (operation: ManageOperation, on = writable) =>
    request(ctx.app).post(`/api/connections/${on}/manage/preview`).send({ operation });
  const apply = (
    operation: ManageOperation,
    options: { confirm?: boolean; confirmText?: string; on?: string } = {},
  ) =>
    request(ctx.app)
      .post(`/api/connections/${options.on ?? writable}/manage/apply`)
      .send({ operation, confirm: options.confirm ?? true, confirmText: options.confirmText });
  const schema = async () =>
    (await request(ctx.app).get(`/api/connections/${writable}/databases/${scratch}/schema`))
      .body as {
      tables: { name: string; type: string }[];
      routines: { name: string; type: string }[];
    };

  beforeAll(async () => {
    ctx = createTestApp();
    writable = await connect(false);
    readOnly = await connect(true);
    // The scratch database is created through the endpoint under test.
    await apply({ action: 'createDatabase', name: scratch }).expect(200);
    await admin(
      `CREATE TABLE \`${scratch}\`.items (id INT AUTO_INCREMENT PRIMARY KEY, name VARCHAR(40) NOT NULL)`,
    );
    await admin(
      `CREATE TABLE \`${scratch}\`.item_tags (id INT PRIMARY KEY, item_id INT NOT NULL,
         FOREIGN KEY (item_id) REFERENCES items (id))`,
    );
    await admin(`INSERT INTO \`${scratch}\`.items (name) VALUES ('a'), ('b'), ('c')`);
  });
  afterAll(async () => {
    await ctx.cleanup();
    await admin(`DROP DATABASE IF EXISTS \`${scratch}\``);
    await admin(`DROP DATABASE IF EXISTS \`${created}\``);
  });

  it('lists databases with object counts', async () => {
    const res = await request(ctx.app).get(`/api/connections/${writable}/manage/databases`);
    expect(res.status).toBe(200);
    const { databases } = managedDatabaseListSchema.parse(res.body);
    const mine = databases.find((d) => d.name === scratch);
    expect(mine).toMatchObject({ system: false, tables: 2, views: 0, connectionDefault: false });
    expect(databases.find((d) => d.name === 'information_schema')?.system).toBe(true);
  });

  it('lists character sets and collations', async () => {
    const res = await request(ctx.app).get(`/api/connections/${writable}/manage/charsets`);
    const list = charsetListSchema.parse(res.body);
    expect(list.charsets.some((c) => c.name === 'utf8mb4')).toBe(true);
    expect(list.collations.some((c) => c.name === 'utf8mb4_bin' && c.charset === 'utf8mb4')).toBe(
      true,
    );
  });

  it('creates a database with a charset and collation, then drops it with typed confirmation', async () => {
    const create = {
      action: 'createDatabase',
      name: created,
      charset: 'utf8mb4',
      collation: 'utf8mb4_bin',
    } as const;
    const plan = managePreviewSchema.parse((await preview(create).expect(200)).body);
    expect(plan.statements).toEqual([
      `CREATE DATABASE \`${created}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_bin`,
    ]);
    expect(plan.risk).toBe('safe');
    manageApplyResultSchema.parse((await apply(create).expect(200)).body);
    const rows = await admin<{ c: string }[]>(
      `SELECT DEFAULT_COLLATION_NAME AS c FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = '${created}'`,
    );
    expect(rows[0]?.c).toBe('utf8mb4_bin');

    expect((await apply(create)).status).toBe(409);

    const drop = { action: 'dropDatabase', name: created } as const;
    const dropPlan = managePreviewSchema.parse((await preview(drop).expect(200)).body);
    expect(dropPlan).toMatchObject({ risk: 'destructive', typedConfirmation: created });
    expect(dropPlan.consequences.join(' ')).toMatch(/cannot be undone/);
    // Without confirmation, or with the wrong name typed, nothing happens.
    expect((await apply(drop, { confirm: false })).status).toBe(428);
    expect((await apply(drop, { confirmText: 'nope' })).body.error.code).toBe(
      'CONFIRMATION_REQUIRED',
    );
    await apply(drop, { confirmText: created }).expect(200);
    const after = await admin<unknown[]>(
      `SELECT 1 FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = '${created}'`,
    );
    expect(after).toHaveLength(0);
  });

  it('rejects unknown character sets and mismatched collations', async () => {
    const res = await preview({ action: 'createDatabase', name: created, charset: 'nosuch' });
    expect(res.status).toBe(422);
    const mismatch = await preview({
      action: 'createDatabase',
      name: created,
      charset: 'latin1',
      collation: 'utf8mb4_bin',
    });
    expect(mismatch.status).toBe(422);
    expect(mismatch.body.error.message).toMatch(/belongs to utf8mb4/);
  });

  it('never drops system databases', async () => {
    for (const name of ['mysql', 'information_schema']) {
      const res = await preview({ action: 'dropDatabase', name });
      expect(res.status).toBe(403);
    }
  });

  it("refuses to drop the connection's own default database", async () => {
    const { body: profile } = await request(ctx.app)
      .post('/api/connections')
      .send({
        name: 'Scratch default',
        host: mysql!.host,
        port: mysql!.port,
        user: mysql!.user,
        password: mysql!.password,
        database: scratch,
        ssl: { enabled: false, rejectUnauthorized: true },
        connectTimeoutMs: 5000,
        readOnly: false,
      });
    await request(ctx.app).post(`/api/connections/${profile.id}/connect`).expect(200);
    const list = await request(ctx.app).get(`/api/connections/${profile.id}/manage/databases`);
    expect(list.body.databases.find((d: { name: string }) => d.name === scratch)).toMatchObject({
      connectionDefault: true,
    });
    const res = await preview({ action: 'dropDatabase', name: scratch }, profile.id as string);
    expect(res.status).toBe(403);
    expect(res.body.error.message).toMatch(/default database/);
  });

  it('refuses every change on a read-only connection', async () => {
    const res = await apply({ action: 'createDatabase', name: created }, { on: readOnly });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('READ_ONLY');
    const p = await preview({ action: 'dropDatabase', name: scratch }, readOnly);
    expect(p.body.error.code).toBe('READ_ONLY');
  });

  it('copies a table structure with CREATE TABLE … LIKE', async () => {
    const op = {
      action: 'copyTable',
      database: scratch,
      table: 'item_tags',
      newName: 'item_tags_copy',
    } as const;
    const plan = managePreviewSchema.parse((await preview(op).expect(200)).body);
    expect(plan.statements).toEqual([
      `CREATE TABLE \`${scratch}\`.\`item_tags_copy\` LIKE \`${scratch}\`.\`item_tags\``,
    ]);
    expect(plan.consequences.join(' ')).toMatch(/Foreign keys are not copied/);
    await apply(op).expect(200);
    expect((await schema()).tables.map((t) => t.name)).toContain('item_tags_copy');
    expect((await apply(op)).status).toBe(409);
  });

  it('explains why a referenced table cannot be truncated, and truncates one that can', async () => {
    const blocked = { action: 'truncateTable', database: scratch, table: 'items' } as const;
    const plan = managePreviewSchema.parse((await preview(blocked).expect(200)).body);
    expect(plan.consequences[0]).toMatch(/item_tags/);
    const res = await apply(blocked, { confirmText: 'items' });
    expect(res.status).toBe(400);
    expect(res.body.error.message).toMatch(/foreign key/i);

    await admin(`INSERT INTO \`${scratch}\`.item_tags VALUES (1, 1)`);
    const ok = { action: 'truncateTable', database: scratch, table: 'item_tags' } as const;
    expect((await apply(ok)).status).toBe(428);
    await apply(ok, { confirmText: 'item_tags' }).expect(200);
    const rows = await admin<unknown[]>(`SELECT * FROM \`${scratch}\`.item_tags`);
    expect(rows).toHaveLength(0);
  });

  it('creates, renames and drops a view whose SELECT uses unqualified names', async () => {
    const op = {
      action: 'createView',
      database: scratch,
      name: 'item_names',
      select: 'SELECT name FROM items ORDER BY id -- trailing comment',
      algorithm: 'MERGE',
      security: 'INVOKER',
      checkOption: 'CASCADED',
    } as const;
    const plan = managePreviewSchema.parse((await preview(op).expect(200)).body);
    expect(plan.statements[0]).toBe(
      `CREATE ALGORITHM = MERGE SQL SECURITY INVOKER VIEW \`${scratch}\`.\`item_names\` AS\nSELECT name FROM items ORDER BY id -- trailing comment\nWITH CASCADED CHECK OPTION`,
    );
    await apply(op).expect(200);
    // `items` resolved to the scratch database, not the connection's default.
    const rows = await admin<{ name: string }[]>(`SELECT name FROM \`${scratch}\`.item_names`);
    expect(rows.map((r) => r.name)).toEqual(['a', 'b', 'c']);

    expect((await apply({ ...op, checkOption: 'NONE' })).status).toBe(409);
    const replace = await preview({ ...op, orReplace: true, checkOption: 'NONE' });
    expect(replace.body.risk).toBe('caution');

    await apply({
      action: 'renameView',
      database: scratch,
      name: 'item_names',
      newName: 'item_labels',
    }).expect(200);
    expect((await schema()).tables.map((t) => t.name)).toContain('item_labels');
    await apply({ action: 'dropView', database: scratch, name: 'item_labels' }).expect(200);
    expect((await schema()).tables.map((t) => t.name)).not.toContain('item_labels');
  });

  it('accepts only one read-only SELECT as a view body', async () => {
    const base = { action: 'createView', database: scratch, name: 'bad_view' } as const;
    for (const select of [
      'DELETE FROM items',
      'SELECT 1; DROP TABLE items',
      'SELECT 1 INTO OUTFILE "/tmp/x"',
      'SHOW TABLES',
    ]) {
      const res = await preview({ ...base, select });
      expect(res.status, select).toBe(422);
    }
  });

  it('creates a procedure and a deterministic function, shows a definition, and drops them', async () => {
    const proc = {
      action: 'createRoutine',
      database: scratch,
      kind: 'procedure',
      name: 'count_items',
      parameters: [
        { name: 'min_id', mode: 'IN', type: 'int' },
        { name: 'total', mode: 'OUT', type: 'bigint unsigned' },
      ],
      dataAccess: 'READS SQL DATA',
      comment: "Counts items; it's safe",
      body: 'BEGIN\n  SELECT COUNT(*) INTO total FROM items WHERE id >= min_id;\nEND;',
    } satisfies ManageOperation;
    const plan = managePreviewSchema.parse((await preview(proc).expect(200)).body);
    expect(plan.statements[0]).toContain(
      `CREATE PROCEDURE \`${scratch}\`.\`count_items\`(IN \`min_id\` INT, OUT \`total\` BIGINT UNSIGNED)`,
    );
    expect(plan.statements[0]).toContain("COMMENT 'Counts items; it\\'s safe'");
    await apply(proc).expect(200);

    const fn = {
      action: 'createRoutine',
      database: scratch,
      kind: 'function',
      name: 'double_it',
      parameters: [{ name: 'n', type: 'decimal(10,2)' }],
      returns: 'decimal(12,2)',
      deterministic: true,
      dataAccess: 'NO SQL',
      body: 'RETURN n * 2',
    } satisfies ManageOperation;
    const fnPlan = managePreviewSchema.parse((await preview(fn).expect(200)).body);
    expect(fnPlan.statements[0]).toBe(
      `CREATE FUNCTION \`${scratch}\`.\`double_it\`(\`n\` DECIMAL(10,2))\nRETURNS DECIMAL(12,2)\nDETERMINISTIC\nNO SQL\nSQL SECURITY DEFINER\nRETURN n * 2`,
    );
    const fnRes = await apply(fn);
    if (fnRes.status === 200) {
      const value = await admin<{ v: string }[]>(`SELECT \`${scratch}\`.double_it(2.5) AS v`);
      expect(value[0]?.v).toBe('5.00');
    } else {
      // The dev account has no SUPER while binary logging is on: MySQL refuses every function.
      expect(fnRes.body.error.details.errno).toBe(1419);
      expect(fnPlan.consequences.join(' ')).toMatch(/SUPER/);
    }

    const ddl = await request(ctx.app).get(
      `/api/connections/${writable}/databases/${scratch}/objects/procedure/count_items/ddl`,
    );
    expect(ddl.body.ddl).toContain('SELECT COUNT(*) INTO total');

    await apply({
      action: 'dropRoutine',
      database: scratch,
      kind: 'procedure',
      name: 'count_items',
    }).expect(200);
    if (fnRes.status === 200) {
      await apply({
        action: 'dropRoutine',
        database: scratch,
        kind: 'function',
        name: 'double_it',
      }).expect(200);
    }
    expect((await schema()).routines).toHaveLength(0);
  });

  it('explains the binary-log rule for non-deterministic functions', async () => {
    const res = await apply({
      action: 'createRoutine',
      database: scratch,
      kind: 'function',
      name: 'nondet',
      returns: 'int',
      body: 'RETURN 1',
    });
    // The dev account lacks SUPER; with log_bin_trust_function_creators on it would succeed.
    if (res.status === 200) return;
    expect(res.status).toBe(400);
    expect(res.body.error.message).toMatch(/DETERMINISTIC, NO SQL or READS SQL DATA/);
  });

  it('rejects unsafe types, stray statements and DELIMITER in bodies', async () => {
    const base = {
      action: 'createRoutine',
      database: scratch,
      kind: 'procedure',
      name: 'p_bad',
    } as const;
    const cases: Partial<ManageOperation>[] = [
      { parameters: [{ name: 'a', type: 'int; DROP TABLE items' }], body: 'SELECT 1' },
      { parameters: [{ name: 'a', type: "enum('x')" }], body: 'SELECT 1' },
      { body: 'BEGIN SELECT 1; END; DROP TABLE items' },
      { body: 'SELECT 1; DROP TABLE items' },
      { body: 'DELIMITER //\nBEGIN SELECT 1; END //' },
      { returns: 'int', body: 'SELECT 1' },
    ];
    for (const extra of cases) {
      const res = await preview({ ...base, ...extra } as ManageOperation);
      expect(res.status, JSON.stringify(extra)).toBe(422);
    }
    // The tables are untouched.
    expect((await schema()).tables.map((t) => t.name)).toContain('items');
  });

  it('previews a trigger and reports the privilege MySQL asks for', async () => {
    const op = {
      action: 'createTrigger',
      database: scratch,
      name: 'items_upper',
      table: 'items',
      timing: 'BEFORE',
      event: 'INSERT',
      body: 'SET NEW.name = UPPER(NEW.name)',
    } as const;
    const plan = managePreviewSchema.parse((await preview(op).expect(200)).body);
    expect(plan.statements[0]).toBe(
      `CREATE TRIGGER \`${scratch}\`.\`items_upper\` BEFORE INSERT ON \`${scratch}\`.\`items\` FOR EACH ROW\nSET NEW.name = UPPER(NEW.name)`,
    );
    const res = await apply(op);
    if (res.status === 200) {
      // An account allowed to create triggers: check it works, then drop it.
      await apply({ action: 'dropTrigger', database: scratch, name: 'items_upper' }).expect(200);
      return;
    }
    // The dev account has no SUPER while binary logging is on.
    expect(res.status).toBe(400);
    expect(res.body.error.message).toMatch(/SUPER/);
    expect(res.body.error.details.errno).toBe(1419);
  });

  it('resolves existing objects against the schema', async () => {
    const res = await preview({ action: 'dropView', database: scratch, name: 'nope' });
    expect(res.status).toBe(404);
    const table = await preview({ action: 'dropView', database: scratch, name: 'items' });
    expect(table.status).toBe(404);
  });
});
