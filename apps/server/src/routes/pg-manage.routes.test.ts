import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { managePreviewSchema, pgSchemaListSchema, type AnyManageOperation } from '@jarvis/shared';
import { pgHarness } from '../test/pg-harness.js';
import {
  createTestApp,
  testCassandra,
  testMysql,
  testPostgres,
  type TestApp,
} from '../test/test-app.js';

const pg = testPostgres();
const my = testMysql();
const cass = testCassandra();
const ssl = { enabled: false, rejectUnauthorized: true };

/*
 * Schema and object management against the dev PostgreSQL. Everything is created in
 * scratch schemas `stark_test_*`, dropped afterwards; the demo schemas are only read.
 */
describe.skipIf(!pg)('PostgreSQL management endpoints (live)', () => {
  const h = pgHarness('manage');
  const s = () => h.schema;

  beforeAll(() => h.setup(), 30_000);
  afterAll(() => h.teardown(), 30_000);

  it('lists schemas with counts and owners, flags system schemas and lists roles', async () => {
    const res = await request(h.ctx.app).get(`/api/connections/${h.id}/manage/schemas`).expect(200);
    const list = pgSchemaListSchema.parse(res.body);
    expect(list.database).toBe(pg!.database);
    expect(list.serverVersion).toBeGreaterThanOrEqual(120000);
    expect(list.roles).toContain(list.currentUser);
    const shop = list.schemas.find((x) => x.name === 'shop');
    expect(shop?.system).toBe(false);
    expect(shop!.tables).toBeGreaterThan(0);
    expect(list.schemas.find((x) => x.name === 'pg_catalog')?.system).toBe(true);
    expect(list.schemas.find((x) => x.name === s())).toMatchObject({
      tables: 0,
      owner: list.currentUser,
    });
  });

  it('protects system schemas', async () => {
    const res = await h.preview({ action: 'dropSchema', name: 'pg_catalog', cascade: true });
    expect(res.status).toBe(403);
    const truncate = await h.preview({
      action: 'pgTruncateTable',
      database: 'information_schema',
      table: 'sql_features',
    });
    expect(truncate.status).toBe(403);
  });

  it('refuses every change on a read-only connection', async () => {
    const op: AnyManageOperation = { action: 'createSchema', name: `${s()}_ro` };
    const p = await h.preview(op, h.readOnlyId);
    expect(p.status).toBe(403);
    expect(p.body.error.code).toBe('READ_ONLY');
    const a = await h.apply(op, { on: h.readOnlyId });
    expect(a.body.error.code).toBe('READ_ONLY');
  });

  it('creates tables, copies one with its rows and truncates with RESTART IDENTITY', async () => {
    await h.run({
      action: 'pgCreateTable',
      database: s(),
      table: 'parts',
      columns: [
        { name: 'id', type: { name: 'integer' }, nullable: false, identity: 'ALWAYS' },
        { name: 'name', type: { name: 'text' }, nullable: false },
        { name: 'doubled', type: { name: 'integer' } },
      ],
      primaryKey: ['id'],
    });
    await h.sql(`INSERT INTO parts (name) VALUES ('bolt'), ('nut')`);
    const copy = await h.run({
      action: 'pgCopyTable',
      database: s(),
      table: 'parts',
      newName: 'parts_copy',
      withData: true,
    });
    expect(copy.plan.statements[1]).toContain('OVERRIDING SYSTEM VALUE');
    await h.sql(`INSERT INTO parts_copy (name) VALUES ('washer')`);
    const rows = await h.sql('SELECT id, name FROM parts_copy ORDER BY id');
    expect(rows.rows).toEqual([
      [1, 'bolt'],
      [2, 'nut'],
      [3, 'washer'],
    ]);

    // Truncate needs the typed name.
    const op: AnyManageOperation = {
      action: 'pgTruncateTable',
      database: s(),
      table: 'parts_copy',
      restartIdentity: true,
    };
    const refused = await h.apply(op);
    expect(refused.status).toBe(428);
    expect(refused.body.error.code).toBe('CONFIRMATION_REQUIRED');
    const unconfirmed = await h.apply(op, { confirm: false, confirmText: 'parts_copy' });
    expect(unconfirmed.body.error.code).toBe('CONFIRMATION_REQUIRED');
    await h.run(op);
    await h.sql(`INSERT INTO parts_copy (name) VALUES ('again')`);
    expect((await h.sql('SELECT id FROM parts_copy')).rows).toEqual([[1]]);
  });

  it('creates, replaces, renames and drops views; creates and refreshes a materialized view', async () => {
    await h.run({
      action: 'pgCreateView',
      database: s(),
      name: 'part_names',
      select: 'SELECT name FROM parts',
    });
    const dup = await h.preview({
      action: 'pgCreateView',
      database: s(),
      name: 'part_names',
      select: 'SELECT 1',
    });
    expect(dup.status).toBe(409);
    await h.run({
      action: 'pgCreateView',
      database: s(),
      name: 'part_names',
      select: 'SELECT name, id FROM parts',
      orReplace: true,
    });
    const write = await h.preview({
      action: 'pgCreateView',
      database: s(),
      name: 'bad',
      select: 'WITH d AS (DELETE FROM parts RETURNING *) SELECT * FROM d',
    });
    expect(write.status).toBe(422);
    await h.run({ action: 'pgRenameView', database: s(), name: 'part_names', newName: 'names' });

    await h.run({
      action: 'pgCreateMaterializedView',
      database: s(),
      name: 'part_count',
      select: 'SELECT count(*) AS n, 1 AS k FROM parts',
      withData: false,
    });
    let objects = await h.objects();
    expect(objects.views.find((v) => v.name === 'part_count')).toMatchObject({
      materialized: true,
      populated: false,
    });
    const concurrently = await h.preview({
      action: 'pgRefreshMaterializedView',
      database: s(),
      name: 'part_count',
      concurrently: true,
    });
    expect(concurrently.status).toBe(422);
    await h.run({ action: 'pgRefreshMaterializedView', database: s(), name: 'part_count' });
    await h.run({
      action: 'pgCreateIndex',
      database: s(),
      table: 'part_count',
      name: 'part_count_k',
      unique: true,
      columns: [{ column: 'k' }],
    });
    await h.run({
      action: 'pgRefreshMaterializedView',
      database: s(),
      name: 'part_count',
      concurrently: true,
    });
    expect((await h.sql('SELECT n FROM part_count')).rows).toEqual([['2']]);
    objects = await h.objects();
    expect(objects.views.find((v) => v.name === 'part_count')?.hasUniqueIndex).toBe(true);
    await h.run({ action: 'pgDropView', database: s(), name: 'names' });
  });

  it('creates a trigger function and a trigger that fires, then drops them', async () => {
    const body = 'BEGIN NEW.doubled := length(NEW.name) * 2; RETURN NEW; END; -- $body';
    const fn = await h.run({
      action: 'pgCreateFunction',
      database: s(),
      name: 'set_doubled',
      returns: 'trigger',
      language: 'plpgsql',
      body,
    });
    expect(fn.plan.statements[0]).toContain('$body_1$');
    await h.run({
      action: 'pgCreateTrigger',
      database: s(),
      name: 'parts_doubled',
      table: 'parts',
      timing: 'BEFORE',
      events: ['INSERT', 'UPDATE'],
      when: "NEW.name <> ''",
      function: 'set_doubled',
    });
    await h.sql(`INSERT INTO parts (name) VALUES ('spring')`);
    expect((await h.sql(`SELECT doubled FROM parts WHERE name = 'spring'`)).rows).toEqual([[12]]);
    const objects = await h.objects();
    const trigger = objects.tables.find((t) => t.name === 'parts')!.triggers[0]!;
    expect(trigger).toMatchObject({
      name: 'parts_doubled',
      timing: 'BEFORE',
      forEach: 'ROW',
      function: 'set_doubled',
    });
    expect(trigger.events).toEqual(['INSERT', 'UPDATE']);

    // An overloaded SQL function, dropped by its signature.
    await h.run({
      action: 'pgCreateFunction',
      database: s(),
      name: 'twice',
      parameters: [{ name: 'n', type: 'integer' }],
      returns: 'integer',
      language: 'sql',
      volatility: 'IMMUTABLE',
      body: 'SELECT n * 2',
    });
    await h.run({
      action: 'pgCreateFunction',
      database: s(),
      name: 'twice',
      parameters: [{ name: 't', type: 'text' }],
      returns: 'text',
      language: 'sql',
      body: 'SELECT t || t',
    });
    expect((await h.sql("SELECT twice(21), twice('ab')")).rows).toEqual([[42, 'abab']]);
    const twice = (await h.objects()).functions.filter((f) => f.name === 'twice');
    expect(twice.map((f) => f.identityArguments).sort()).toEqual(['n integer', 't text']);
    await h.run({ action: 'pgDropFunction', database: s(), name: 'twice', arguments: 't text' });
    expect((await h.objects()).functions.filter((f) => f.name === 'twice')).toHaveLength(1);

    const blocked = await h.apply({ action: 'pgDropFunction', database: s(), name: 'set_doubled' });
    expect(blocked.status).toBe(400);
    expect(blocked.body.error.message).toMatch(/CASCADE/);
    await h.run({ action: 'pgDropTrigger', database: s(), table: 'parts', name: 'parts_doubled' });
    await h.run({ action: 'pgDropFunction', database: s(), name: 'set_doubled' });
  });

  it('creates, alters and drops a sequence; creates an enum and adds a value', async () => {
    await h.run({
      action: 'pgCreateSequence',
      database: s(),
      name: 'tickets',
      increment: '10',
      start: '100',
      minValue: '100',
    });
    expect((await h.sql(`SELECT nextval('tickets'), nextval('tickets')`)).rows).toEqual([
      ['100', '110'],
    ]);
    await h.run({
      action: 'pgAlterSequence',
      database: s(),
      name: 'tickets',
      increment: '1',
      restartWith: '500',
    });
    expect((await h.sql(`SELECT nextval('tickets')`)).rows).toEqual([['500']]);
    const seq = (await h.objects()).sequences.find((q) => q.name === 'tickets');
    expect(seq).toMatchObject({ increment: '1', minValue: '100', identity: false, ownedBy: null });
    await h.run({ action: 'pgDropSequence', database: s(), name: 'tickets' });

    await h.run({ action: 'pgCreateEnum', database: s(), name: 'mood', values: ['sad', 'happy'] });
    await h.run({
      action: 'pgAddEnumValue',
      database: s(),
      name: 'mood',
      value: 'meh',
      after: 'sad',
    });
    await h.run({
      action: 'pgRenameEnumValue',
      database: s(),
      name: 'mood',
      value: 'happy',
      newValue: 'glad',
    });
    expect((await h.objects()).enums).toEqual([{ name: 'mood', values: ['sad', 'meh', 'glad'] }]);
  });

  it('drops a used enum only with CASCADE, which drops the column', async () => {
    await h.run({
      action: 'pgAddColumn',
      database: s(),
      table: 'parts',
      column: { name: 'feeling', type: { name: 'mood', custom: true } },
    });
    const restricted = await h.apply({ action: 'pgDropEnum', database: s(), name: 'mood' });
    expect(restricted.status).toBe(400);
    expect(restricted.body.error.message).toMatch(/depend/);
    const cascade = await h.run({
      action: 'pgDropEnum',
      database: s(),
      name: 'mood',
      cascade: true,
    });
    expect(cascade.plan.risk).toBe('destructive');
    expect(cascade.plan.consequences[0]).toMatch(/parts\.feeling/);
    const parts = (await h.objects()).tables.find((t) => t.name === 'parts')!;
    expect(parts.columns.map((c) => c.name)).not.toContain('feeling');
  });

  it('refuses a stale preview', async () => {
    const op: AnyManageOperation = {
      action: 'pgSetTableComment',
      database: s(),
      table: 'parts',
      comment: 'x',
    };
    const res = await h.apply(op, { expectedStatements: ['COMMENT ON TABLE something else'] });
    expect(res.status).toBe(409);
  });

  it('renames a schema and drops it with CASCADE after typing its name', async () => {
    const renamed = `${s()}_r`;
    const r = await h.run({ action: 'renameSchema', name: s(), newName: renamed });
    expect(r.result).toMatchObject({ database: renamed, name: renamed });
    const restrict = await h.preview({ action: 'dropSchema', name: renamed });
    expect(restrict.status).toBe(409);
    expect(restrict.body.error.message).toMatch(/not empty/);
    const op: AnyManageOperation = { action: 'dropSchema', name: renamed, cascade: true };
    const plan = managePreviewSchema.parse((await h.preview(op).expect(200)).body);
    expect(plan.typedConfirmation).toBe(renamed);
    const wrong = await h.apply(op, { confirmText: 'nope' });
    expect(wrong.body.error.code).toBe('CONFIRMATION_REQUIRED');
    await h.apply(op, { confirmText: renamed }).expect(200);
    const list = await request(h.ctx.app)
      .get(`/api/connections/${h.id}/manage/schemas`)
      .expect(200);
    expect(list.body.schemas.map((x: { name: string }) => x.name)).not.toContain(renamed);
    // Recreate so the remaining tests (and teardown) have a schema.
    await h.run({ action: 'createSchema', name: s() });
  });

  it('refuses actions of other engines on PostgreSQL', async () => {
    const mysqlOp = await h.preview({ action: 'createDatabase', name: 'nope' });
    expect(mysqlOp.status).toBe(400);
    expect(mysqlOp.body.error.message).toMatch(/MySQL operation; this is a PostgreSQL connection/);
    const structure = await request(h.ctx.app)
      .post(`/api/connections/${h.id}/databases/${s()}/structure/preview`)
      .send({ change: { kind: 'dropTable', table: 'parts' } });
    expect(structure.status).toBe(400);
    expect(structure.body.error.message).toMatch(/pgCreateTable/);
  });
});

describe.skipIf(!my)('PostgreSQL actions on a MySQL connection (live)', () => {
  let ctx: TestApp;
  let id: string;

  beforeAll(async () => {
    ctx = createTestApp();
    const { body } = await request(ctx.app)
      .post('/api/connections')
      .send({
        name: 'MySQL',
        host: my!.host,
        port: my!.port,
        user: my!.user,
        password: my!.password,
        ssl,
        connectTimeoutMs: 5000,
        readOnly: false,
      })
      .expect(201);
    id = body.id;
    await request(ctx.app).post(`/api/connections/${id}/connect`).expect(200);
  });
  afterAll(() => ctx.cleanup());

  it('are refused with a clear 400', async () => {
    const res = await request(ctx.app)
      .post(`/api/connections/${id}/manage/apply`)
      .send({ operation: { action: 'createSchema', name: 'stark_test_never' }, confirm: true });
    expect(res.status).toBe(400);
    expect(res.body.error.message).toMatch(/PostgreSQL operation; this is a MySQL connection/);
    const schemas = await request(ctx.app).get(`/api/connections/${id}/manage/schemas`);
    expect(schemas.status).toBe(400);
  });
});

describe.skipIf(!cass)('PostgreSQL actions on a Cassandra connection (live)', () => {
  let ctx: TestApp;
  let id: string;

  beforeAll(async () => {
    ctx = createTestApp();
    const { body } = await request(ctx.app)
      .post('/api/connections')
      .send({
        engine: 'cassandra',
        name: 'Cassandra',
        host: cass!.host,
        port: cass!.port,
        user: cass!.user,
        password: cass!.password,
        localDataCenter: cass!.dataCenter,
        ssl,
        connectTimeoutMs: 10000,
        readOnly: false,
      })
      .expect(201);
    id = body.id;
    await request(ctx.app).post(`/api/connections/${id}/connect`).expect(200);
  }, 30_000);
  afterAll(() => ctx.cleanup());

  it('are refused with a clear 400', async () => {
    const res = await request(ctx.app)
      .post(`/api/connections/${id}/manage/preview`)
      .send({ operation: { action: 'pgDropTable', database: 'stark_demo', table: 'x' } });
    expect(res.status).toBe(400);
    expect(res.body.error.message).toMatch(/PostgreSQL operation; this is a Cassandra connection/);
  });
});
