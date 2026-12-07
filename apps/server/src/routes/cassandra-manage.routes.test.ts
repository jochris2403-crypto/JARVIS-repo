import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  cqlKeyspaceObjectsSchema,
  manageApplyResultSchema,
  managedKeyspaceListSchema,
  managePreviewSchema,
  type AnyManageOperation,
  type CqlKeyspaceObjects,
} from '@jarvis/shared';
import {
  createTestApp,
  testCassandra,
  testMysql,
  testPostgres,
  type TestApp,
} from '../test/test-app.js';

const cass = testCassandra();
const pg = testPostgres();
const my = testMysql();
const ssl = { enabled: false, rejectUnauthorized: true };

/*
 * Keyspace and CQL object management against the dev Cassandra. Everything is
 * created in a scratch keyspace of its own, dropped afterwards; stark_demo is
 * only read.
 */
describe.skipIf(!cass)('Cassandra management endpoints (live)', () => {
  let ctx: TestApp;
  let id: string;
  let readOnlyId: string;
  const ks = `stark_test_manage_${randomUUID().replaceAll('-', '').slice(0, 10)}`;

  const create = async (readOnly: boolean) => {
    const { body } = await request(ctx.app)
      .post('/api/connections')
      .send({
        engine: 'cassandra',
        name: readOnly ? 'Cassandra read-only' : 'Cassandra',
        host: cass!.host,
        port: cass!.port,
        user: cass!.user,
        password: cass!.password,
        localDataCenter: cass!.dataCenter,
        ssl,
        connectTimeoutMs: 10000,
        readOnly,
      })
      .expect(201);
    await request(ctx.app).post(`/api/connections/${body.id}/connect`).expect(200);
    return body.id as string;
  };
  const preview = (operation: AnyManageOperation, on = id) =>
    request(ctx.app).post(`/api/connections/${on}/manage/preview`).send({ operation });
  const apply = (
    operation: AnyManageOperation,
    options: { confirm?: boolean; confirmText?: string; on?: string } = {},
  ) =>
    request(ctx.app)
      .post(`/api/connections/${options.on ?? id}/manage/apply`)
      .send({ operation, confirm: options.confirm ?? true, confirmText: options.confirmText });
  /** Preview (checked against the contract), then apply with the confirmation it asks for. */
  const run = async (operation: AnyManageOperation) => {
    const p = await preview(operation);
    expect(p.status, JSON.stringify(p.body)).toBe(200);
    const plan = managePreviewSchema.parse(p.body);
    const res = await apply(operation, { confirmText: plan.typedConfirmation ?? undefined });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return { plan, result: manageApplyResultSchema.parse(res.body) };
  };
  const objects = async (): Promise<CqlKeyspaceObjects> => {
    const res = await request(ctx.app)
      .get(`/api/connections/${id}/manage/keyspaces/${ks}/objects`)
      .expect(200);
    return cqlKeyspaceObjectsSchema.parse(res.body);
  };
  const cql = (text: string) =>
    request(ctx.app)
      .post(`/api/connections/${id}/databases/${ks}/sql/execute`)
      .send({ sql: text, executionId: randomUUID(), confirmWrite: true });

  beforeAll(async () => {
    ctx = createTestApp();
    id = await create(false);
    readOnlyId = await create(true);
  }, 30_000);

  afterAll(async () => {
    await cql(`DROP KEYSPACE IF EXISTS ${ks}`);
    await ctx.cleanup();
  }, 60_000);

  it('lists keyspaces with replication, flags system ones and reports the cluster', async () => {
    const res = await request(ctx.app).get(`/api/connections/${id}/manage/keyspaces`).expect(200);
    const { keyspaces, cluster } = managedKeyspaceListSchema.parse(res.body);
    const demo = keyspaces.find((k) => k.name === 'stark_demo');
    expect(demo).toMatchObject({ system: false, durableWrites: true });
    expect(demo!.tables).toBeGreaterThan(0);
    expect(demo!.replication.strategy).toBe('SimpleStrategy');
    expect(keyspaces.find((k) => k.name === 'system_schema')?.system).toBe(true);
    expect(cluster.dataCenters).toEqual([{ name: cass!.dataCenter, nodes: 1 }]);
    expect(cluster.releaseVersion).toMatch(/^\d+\./);
  });

  it('creates a keyspace, warning that RF 3 exceeds the single node', async () => {
    const op: AnyManageOperation = {
      action: 'createKeyspace',
      name: ks,
      replication: { strategy: 'NetworkTopologyStrategy', dataCenters: { [cass!.dataCenter]: 3 } },
    };
    const warn = managePreviewSchema.parse((await preview(op).expect(200)).body);
    expect(warn.risk).toBe('caution');
    expect(warn.consequences[0]).toMatch(/1 node but replication factor 3/);

    const unknownDc = await preview({
      action: 'createKeyspace',
      name: ks,
      replication: { strategy: 'NetworkTopologyStrategy', dataCenters: { nowhere: 1 } },
    });
    expect(unknownDc.status).toBe(422);

    const { result } = await run({
      action: 'createKeyspace',
      name: ks,
      replication: { strategy: 'SimpleStrategy', replicationFactor: 1 },
    });
    expect(result.database).toBe(ks);
    const { body } = await request(ctx.app).get(`/api/connections/${id}/databases`).expect(200);
    expect(body.databases.map((d: { name: string }) => d.name)).toContain(ks);
    // Again: a conflict, unless IF NOT EXISTS.
    expect(
      (
        await preview({
          action: 'createKeyspace',
          name: ks,
          replication: { strategy: 'SimpleStrategy', replicationFactor: 1 },
        })
      ).status,
    ).toBe(409);
  }, 30_000);

  it('alters replication and durable writes, with the repair note', async () => {
    const { plan } = await run({
      action: 'alterKeyspace',
      name: ks,
      replication: { strategy: 'NetworkTopologyStrategy', dataCenters: { [cass!.dataCenter]: 1 } },
      durableWrites: false,
    });
    expect(plan.consequences.join(' ')).toMatch(/nodetool repair/);
    const { body } = await request(ctx.app).get(`/api/connections/${id}/manage/keyspaces`);
    const after = managedKeyspaceListSchema.parse(body).keyspaces.find((k) => k.name === ks)!;
    expect(after.replication).toEqual({
      strategy: 'NetworkTopologyStrategy',
      replicationFactor: null,
      dataCenters: { [cass!.dataCenter]: 1 },
    });
    expect(after.durableWrites).toBe(false);
  }, 30_000);

  it('creates a type and a table with partition, clustering, static and collection columns', async () => {
    await run({
      action: 'createType',
      database: ks,
      name: 'address',
      fields: [
        { name: 'street', type: 'text' },
        { name: 'city', type: 'text' },
      ],
    });
    await run({
      action: 'alterType',
      database: ks,
      name: 'address',
      change: { kind: 'addField', field: { name: 'zip', type: 'text' } },
    });
    await run({
      action: 'alterType',
      database: ks,
      name: 'address',
      change: { kind: 'renameField', field: 'street', newName: 'line1' },
    });
    const { plan } = await run({
      action: 'createCqlTable',
      database: ks,
      name: 'readings',
      columns: [
        { name: 'suit', type: 'text' },
        { name: 'day', type: 'date' },
        { name: 'ts', type: 'timestamp' },
        { name: 'owner', type: 'text', static: true },
        { name: 'power', type: 'int' },
        { name: 'tags', type: 'set<text>' },
        { name: 'attrs', type: 'map<text, frozen<list<int>>>' },
        { name: 'home', type: 'frozen<address>' },
      ],
      partitionKey: ['suit', 'day'],
      clustering: [{ column: 'ts', order: 'DESC' }],
      options: { comment: "Jarvis's test", defaultTimeToLive: 0, gcGraceSeconds: 3600 },
    });
    expect(plan.statements[0]).toContain('PRIMARY KEY (("suit", "day"), "ts")');
    const o = await objects();
    expect(o.types).toEqual([
      {
        name: 'address',
        fields: [
          { name: 'line1', type: 'text' },
          { name: 'city', type: 'text' },
          { name: 'zip', type: 'text' },
        ],
      },
    ]);
    const table = o.tables.find((t) => t.name === 'readings')!;
    expect(table.comment).toBe("Jarvis's test");
    expect(table.gcGraceSeconds).toBe(3600);
    expect(table.columns.slice(0, 4).map((c) => [c.name, c.kind, c.order])).toEqual([
      ['suit', 'partition_key', null],
      ['day', 'partition_key', null],
      ['ts', 'clustering', 'DESC'],
      ['owner', 'static', null],
    ]);
    // The type is in use now.
    expect((await preview({ action: 'dropType', database: ks, name: 'address' })).status).toBe(409);
  }, 60_000);

  it('adds, renames and drops columns, and changes options', async () => {
    await run({
      action: 'addCqlColumns',
      database: ks,
      table: 'readings',
      columns: [
        { name: 'note', type: 'text' },
        { name: 'site', type: 'text', static: true },
      ],
    });
    await run({
      action: 'renameCqlColumn',
      database: ks,
      table: 'readings',
      column: 'ts',
      newName: 'at',
    });
    const regular = await preview({
      action: 'renameCqlColumn',
      database: ks,
      table: 'readings',
      column: 'power',
      newName: 'p',
    });
    expect(regular.status).toBe(422);
    expect(regular.body.error.message).toMatch(/only primary-key columns/);
    const key = await preview({
      action: 'dropCqlColumns',
      database: ks,
      table: 'readings',
      columns: ['day'],
    });
    expect(key.status).toBe(422);
    await run({
      action: 'dropCqlColumns',
      database: ks,
      table: 'readings',
      columns: ['note', 'site'],
    });
    await run({
      action: 'alterCqlTableOptions',
      database: ks,
      table: 'readings',
      options: {
        defaultTimeToLive: 86400,
        compaction: 'LeveledCompactionStrategy',
        compression: false,
      },
    });
    const table = (await objects()).tables.find((t) => t.name === 'readings')!;
    expect(table.columns.map((c) => c.name)).toContain('at');
    expect(table.columns.map((c) => c.name)).not.toContain('note');
    expect(table).toMatchObject({
      defaultTimeToLive: 86400,
      compaction: 'LeveledCompactionStrategy',
      compression: false,
    });
  }, 60_000);

  it('creates and drops secondary indexes, including collection targets', async () => {
    await run({ action: 'createIndex', database: ks, table: 'readings', column: 'power' });
    await run({
      action: 'createIndex',
      database: ks,
      table: 'readings',
      column: 'attrs',
      target: 'keys',
      name: 'readings_attr_keys',
    });
    let o = await objects();
    expect(o.indexes.map((i) => [i.name, i.column, i.target])).toEqual([
      ['readings_attr_keys', 'attrs', 'keys'],
      ['readings_power_idx', 'power', 'value'],
    ]);
    // An indexed column cannot be dropped.
    expect(
      (
        await preview({
          action: 'dropCqlColumns',
          database: ks,
          table: 'readings',
          columns: ['power'],
        })
      ).status,
    ).toBe(409);
    await run({ action: 'dropIndex', database: ks, name: 'readings_attr_keys' });
    o = await objects();
    expect(o.indexes.map((i) => i.name)).toEqual(['readings_power_idx']);

    // Storage-Attached Index, where the server has it (Cassandra 5).
    const list = managedKeyspaceListSchema.parse(
      (await request(ctx.app).get(`/api/connections/${id}/manage/keyspaces`)).body,
    );
    if (list.cluster.saiAvailable) {
      await run({
        action: 'createIndex',
        database: ks,
        table: 'readings',
        column: 'owner',
        name: 'readings_owner_sai',
        using: 'sai',
      });
      o = await objects();
      expect(o.indexes.find((i) => i.name === 'readings_owner_sai')?.className).toBe(
        'StorageAttachedIndex',
      );
      await run({ action: 'dropIndex', database: ks, name: 'readings_owner_sai' });
    }
  }, 60_000);

  it('creates a materialized view, or explains that the server has them disabled', async () => {
    const list = managedKeyspaceListSchema.parse(
      (await request(ctx.app).get(`/api/connections/${id}/manage/keyspaces`)).body,
    );
    const op: AnyManageOperation = {
      action: 'createMaterializedView',
      database: ks,
      name: 'readings_by_power',
      baseTable: 'readings',
      partitionKey: ['power'],
      clustering: [
        { column: 'suit', order: 'ASC' },
        { column: 'day', order: 'ASC' },
        { column: 'at', order: 'DESC' },
      ],
      columns: ['tags'],
    };
    const plan = managePreviewSchema.parse((await preview(op).expect(200)).body);
    expect(plan.statements[0]).toContain('"power" IS NOT NULL AND "suit" IS NOT NULL');
    const res = await apply(op);
    if (list.cluster.materializedViewsEnabled === false || res.status !== 200) {
      expect(res.status).toBe(400);
      expect(res.body.error.message).toMatch(/materiali[sz]ed views/i);
      expect(res.body.error.message).toMatch(/materialized_views_enabled/);
      return;
    }
    expect((await objects()).views.map((v) => v.name)).toEqual(['readings_by_power']);
    // A table with views cannot be dropped first.
    expect(
      (await preview({ action: 'dropCqlTable', database: ks, table: 'readings' })).status,
    ).toBe(409);
    await run({ action: 'dropMaterializedView', database: ks, name: 'readings_by_power' });
  }, 60_000);

  it('truncates and drops a table only with its name typed', async () => {
    await cql(
      `INSERT INTO ${ks}.readings (suit, day, at, power) VALUES ('mk42', '2026-01-01', '2026-01-01 10:00:00+0000', 7)`,
    ).expect(200);
    const truncate: AnyManageOperation = {
      action: 'truncateCqlTable',
      database: ks,
      table: 'readings',
    };
    const unconfirmed = await apply(truncate, { confirm: false });
    expect(unconfirmed.status).toBe(428);
    const untyped = await apply(truncate, { confirmText: 'readingz' });
    expect(untyped.status).toBe(428);
    expect(untyped.body.error.message).toMatch(/Type "readings"/);
    await run(truncate);
    const count = await cql(`SELECT COUNT(*) FROM ${ks}.readings`).expect(200);
    expect(JSON.stringify(count.body)).toMatch(/\[\s*\[\s*"?0"?\s*\]\s*\]/);

    const drop: AnyManageOperation = { action: 'dropCqlTable', database: ks, table: 'readings' };
    expect((await apply(drop)).status).toBe(428);
    await run(drop);
    await run({ action: 'dropType', database: ks, name: 'address' });
    const o = await objects();
    expect(o.tables).toEqual([]);
    expect(o.types).toEqual([]);
  }, 60_000);

  it('refuses read-only connections, wrong-engine actions, system keyspaces and the structure endpoint', async () => {
    const ro = await preview(
      { action: 'createIndex', database: 'stark_demo', table: 'heroes', column: 'alias' },
      readOnlyId,
    );
    expect(ro.status).toBe(403);
    expect(ro.body.error.code).toBe('READ_ONLY');
    const roApply = await apply(
      { action: 'dropKeyspace', name: ks },
      { on: readOnlyId, confirmText: ks },
    );
    expect(roApply.body.error.code).toBe('READ_ONLY');

    const mysqlAction = await preview({ action: 'createDatabase', name: 'nope' });
    expect(mysqlAction.status).toBe(400);
    expect(mysqlAction.body.error.message).toMatch(
      /MySQL operation; this is a Cassandra connection/,
    );

    const system = await preview({ action: 'dropKeyspace', name: 'system_auth' });
    expect(system.status).toBe(403);
    const systemTable = await preview({
      action: 'truncateCqlTable',
      database: 'system',
      table: 'local',
    });
    expect(systemTable.status).toBe(403);

    const structure = await request(ctx.app)
      .post(`/api/connections/${id}/databases/stark_demo/structure/preview`)
      .send({ change: { kind: 'dropTable', table: 'heroes' } });
    expect(structure.status).toBe(400);
    expect(structure.body.error.message).toMatch(/CQL table actions/);
  });

  it('drops the keyspace only after its name is typed', async () => {
    const drop: AnyManageOperation = { action: 'dropKeyspace', name: ks };
    const plan = managePreviewSchema.parse((await preview(drop).expect(200)).body);
    expect(plan).toMatchObject({ risk: 'destructive', typedConfirmation: ks });
    expect((await apply(drop, { confirmText: ks.toUpperCase() })).status).toBe(428);
    await run(drop);
    const { body } = await request(ctx.app).get(`/api/connections/${id}/databases`).expect(200);
    expect(body.databases.map((d: { name: string }) => d.name)).not.toContain(ks);
  }, 30_000);
});

describe.skipIf(!pg)('Cassandra actions on a PostgreSQL connection (live)', () => {
  let ctx: TestApp;
  let id: string;

  beforeAll(async () => {
    ctx = createTestApp();
    const { body } = await request(ctx.app)
      .post('/api/connections')
      .send({
        engine: 'postgres',
        name: 'PG',
        host: pg!.host,
        port: pg!.port,
        user: pg!.user,
        password: pg!.password,
        database: pg!.database,
        ssl,
        connectTimeoutMs: 5000,
        readOnly: false,
      })
      .expect(201);
    id = body.id;
    await request(ctx.app).post(`/api/connections/${id}/connect`).expect(200);
  });

  afterAll(async () => {
    await ctx.cleanup();
  });

  it('are refused with a clear 400', async () => {
    const res = await request(ctx.app)
      .post(`/api/connections/${id}/manage/preview`)
      .send({
        operation: {
          action: 'createKeyspace',
          name: 'nope',
          replication: { strategy: 'SimpleStrategy', replicationFactor: 1 },
        },
      });
    expect(res.status).toBe(400);
    expect(res.body.error.message).toMatch(/Cassandra operation; this is a PostgreSQL connection/);
    const keyspaces = await request(ctx.app).get(`/api/connections/${id}/manage/keyspaces`);
    expect(keyspaces.status).toBe(400);
  });
});

describe.skipIf(!my)('Cassandra actions on a MySQL connection (live)', () => {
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

  afterAll(async () => {
    await ctx.cleanup();
  });

  it('are refused with a clear 400, and change nothing', async () => {
    const res = await request(ctx.app)
      .post(`/api/connections/${id}/manage/apply`)
      .send({
        operation: { action: 'dropCqlTable', database: my!.database, table: 'customers' },
        confirm: true,
        confirmText: 'customers',
      });
    expect(res.status).toBe(400);
    expect(res.body.error.message).toMatch(/Cassandra operation; this is a MySQL connection/);
  });
});
