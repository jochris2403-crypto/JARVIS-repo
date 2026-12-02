import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import mysql2 from 'mysql2/promise';
import {
  columnDefinitionFromInfo,
  databaseSchemaSchema,
  structureApplyResultSchema,
  structurePreviewSchema,
  type StructureChangeInput,
} from '@jarvis/shared';
import { createTestApp, testMysql, type TestApp } from '../test/test-app.js';

const mysql = testMysql();
// A throwaway database: other test files read the demo schema in parallel.
const scratch = `jarvis_structtest_${randomUUID().slice(0, 8)}`;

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

async function showCreate(table: string): Promise<string> {
  const rows = await admin<Record<string, string>[]>(
    `SHOW CREATE TABLE \`${scratch}\`.\`${table}\``,
  );
  return rows[0]!['Create Table']!;
}

describe.skipIf(!mysql)('structure endpoints (live MySQL)', () => {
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
  const url = (id: string, action: 'preview' | 'apply') =>
    `/api/connections/${id}/databases/${scratch}/structure/${action}`;
  const preview = (change: StructureChangeInput, on = writable) =>
    request(ctx.app).post(url(on, 'preview')).send({ change });
  const apply = (
    change: StructureChangeInput,
    options: { confirm?: boolean; on?: string; expectedStatements?: string[] } = {},
  ) =>
    request(ctx.app)
      .post(url(options.on ?? writable, 'apply'))
      .send({
        change,
        confirm: options.confirm ?? true,
        expectedStatements: options.expectedStatements,
      });
  const schema = async () =>
    databaseSchemaSchema.parse(
      (
        await request(ctx.app)
          .get(`/api/connections/${writable}/databases/${scratch}/schema`)
          .expect(200)
      ).body,
    );

  beforeAll(async () => {
    await admin(`CREATE DATABASE \`${scratch}\``);
    ctx = createTestApp();
    writable = await connect(false);
    readOnly = await connect(true);
  });
  afterAll(async () => {
    await ctx.cleanup();
    await admin(`DROP DATABASE IF EXISTS \`${scratch}\``);
  });

  const createItems: StructureChangeInput = {
    kind: 'createTable',
    table: 'items',
    columns: [
      { name: 'id', type: { name: 'INT', unsigned: true }, nullable: false, autoIncrement: true },
      { name: 'name', type: { name: 'VARCHAR', length: 40 }, nullable: false },
      { name: 'code', type: { name: 'CHAR', length: 3 }, nullable: true },
    ],
    primaryKey: ['id'],
    engine: 'InnoDB',
    comment: "Shop's items",
  };

  it('previews a new table and creates it only with confirmation on a writable connection', async () => {
    const res = await preview(createItems).expect(200);
    const plan = structurePreviewSchema.parse(res.body);
    expect(plan.statements[0]).toContain(`CREATE TABLE \`${scratch}\`.\`items\``);
    expect(plan.risk).toBe('safe');

    const refused = await apply(createItems, { confirm: false }).expect(428);
    expect(refused.body.error.code).toBe('CONFIRMATION_REQUIRED');
    const readOnlyRes = await apply(createItems, { on: readOnly }).expect(403);
    expect(readOnlyRes.body.error.code).toBe('READ_ONLY');
    expect((await schema()).tables).toHaveLength(0);

    const done = structureApplyResultSchema.parse(
      (await apply(createItems, { expectedStatements: plan.statements }).expect(200)).body,
    );
    expect(done.table).toBe('items');
    expect(await showCreate('items')).toContain("COMMENT='Shop''s items'");
  });

  it('refuses to run SQL other than what was reviewed', async () => {
    const res = await apply(
      { kind: 'renameColumn', table: 'items', column: 'code', newName: 'sku' },
      { expectedStatements: ['ALTER TABLE `items` DROP COLUMN `code`'] },
    ).expect(409);
    expect(res.body.error.code).toBe('CONFLICT');
  });

  it('round-trips a column unchanged through the prefilled modify form', async () => {
    await admin(`CREATE TABLE \`${scratch}\`.\`tricky\` (
      id INT NOT NULL PRIMARY KEY,
      label VARCHAR(30) CHARACTER SET latin1 COLLATE latin1_bin NOT NULL DEFAULT 'it''s' COMMENT 'with ''quotes''',
      state ENUM('a','it''s','b\\\\c') DEFAULT 'it''s',
      amount DECIMAL(8,2) UNSIGNED DEFAULT '1.50',
      changed DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
      flags BIT(3) DEFAULT b'101',
      born DATE DEFAULT (CURRENT_DATE),
      hidden INT INVISIBLE
    )`);
    const before = await showCreate('tricky');
    const table = (await schema()).tables.find((t) => t.name === 'tricky')!;
    for (const column of table.columns) {
      const { definition, warnings } = columnDefinitionFromInfo(column);
      expect(warnings).toEqual([]);
      const change: StructureChangeInput = {
        kind: 'modifyColumn',
        table: 'tricky',
        column: column.name,
        definition,
      };
      const plan = structurePreviewSchema.parse((await preview(change).expect(200)).body);
      await apply(change, { expectedStatements: plan.statements }).expect(200);
    }
    expect(await showCreate('tricky')).toBe(before);
  });

  it('adds, renames and drops columns, refreshing its schema cache each time', async () => {
    await apply({
      kind: 'addColumn',
      table: 'items',
      column: { name: 'price', type: { name: 'DECIMAL', length: 10, scale: 2 }, nullable: true },
      position: { kind: 'after', column: 'name' },
    }).expect(200);
    // The preview reads the cached schema: it must already know the new column.
    const drop = structurePreviewSchema.parse(
      (await preview({ kind: 'dropColumn', table: 'items', column: 'price' }).expect(200)).body,
    );
    expect(drop.risk).toBe('destructive');
    await apply({ kind: 'renameColumn', table: 'items', column: 'price', newName: 'cost' }).expect(
      200,
    );
    await apply({ kind: 'dropColumn', table: 'items', column: 'cost' }).expect(200);
    const columns = (await schema()).tables.find((t) => t.name === 'items')!.columns;
    expect(columns.map((c) => c.name)).toEqual(['id', 'name', 'code']);
  });

  it('shows MySQL errors, e.g. a unique index over duplicates', async () => {
    await admin(`INSERT INTO \`${scratch}\`.\`items\` (name, code) VALUES ('a', 'X'), ('b', 'X')`);
    const plan = structurePreviewSchema.parse(
      (
        await preview({
          kind: 'addIndex',
          table: 'items',
          name: 'uq_code',
          indexKind: 'unique',
          columns: [{ column: 'code' }],
        }).expect(200)
      ).body,
    );
    expect(plan.explanations.join(' ')).toMatch(/share the same values/);
    const res = await apply({
      kind: 'addIndex',
      table: 'items',
      name: 'uq_code',
      indexKind: 'unique',
      columns: [{ column: 'code' }],
    }).expect(400);
    expect(res.body.error.code).toBe('DB_QUERY_FAILED');
    expect(res.body.error.message).toMatch(/Duplicate entry/);
  });

  it('manages indexes, keys and foreign keys', async () => {
    await apply({
      kind: 'createTable',
      table: 'lines',
      columns: [
        { name: 'item_id', type: { name: 'INT', unsigned: true }, nullable: false },
        { name: 'n', type: { name: 'INT' }, nullable: false },
      ],
    }).expect(200);
    await apply({
      kind: 'setPrimaryKey',
      table: 'lines',
      columns: [{ column: 'item_id' }, { column: 'n' }],
    }).expect(200);
    await apply({
      kind: 'addForeignKey',
      table: 'lines',
      name: 'fk_line_item',
      columns: ['item_id'],
      referencedTable: 'items',
      referencedColumns: ['id'],
      onDelete: 'CASCADE',
    }).expect(200);
    await apply({
      kind: 'addIndex',
      table: 'items',
      name: 'idx_name',
      indexKind: 'index',
      columns: [{ column: 'name', length: 8 }],
    }).expect(200);
    let tables = (await schema()).tables;
    expect(tables.find((t) => t.name === 'lines')!.foreignKeys[0]).toMatchObject({
      name: 'fk_line_item',
      onDelete: 'CASCADE',
    });
    expect(tables.find((t) => t.name === 'items')!.indexes.map((i) => i.name)).toContain(
      'idx_name',
    );

    // Dropping the referenced table is explained as refused, and MySQL does refuse it.
    const plan = structurePreviewSchema.parse(
      (await preview({ kind: 'dropTable', table: 'items' }).expect(200)).body,
    );
    expect(plan.explanations.join(' ')).toMatch(/lines \(fk_line_item\)/);
    await apply({ kind: 'dropTable', table: 'items' }).expect(400);

    await apply({ kind: 'dropForeignKey', table: 'lines', name: 'fk_line_item' }).expect(200);
    await apply({ kind: 'dropIndex', table: 'items', name: 'idx_name' }).expect(200);
    await apply({ kind: 'dropPrimaryKey', table: 'lines' }).expect(200);
    tables = (await schema()).tables;
    expect(tables.find((t) => t.name === 'lines')!.primaryKey).toEqual([]);
  });

  it('renames and drops tables', async () => {
    const renamed = structureApplyResultSchema.parse(
      (await apply({ kind: 'renameTable', table: 'lines', newName: 'order lines' }).expect(200))
        .body,
    );
    expect(renamed.table).toBe('order lines');
    await apply({ kind: 'dropTable', table: 'order lines' }).expect(200);
    const names = (await schema()).tables.map((t) => t.name);
    expect(names).not.toContain('order lines');
    expect(names).not.toContain('lines');
  });

  it('validates requests before touching MySQL', async () => {
    const res = await preview({
      kind: 'addColumn',
      table: 'items',
      column: { name: 'x', type: { name: 'INT' }, nullable: true, charset: 'utf8; DROP' },
    }).expect(422);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
    await preview({ kind: 'dropTable', table: 'missing' }).expect(404);
  });
});
