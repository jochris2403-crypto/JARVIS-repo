import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, testCassandra, testPostgres, type TestApp } from '../test/test-app.js';

const pg = testPostgres();
const cass = testCassandra();
const ssl = { enabled: false, rejectUnauthorized: true };

/*
 * PostgreSQL and Cassandra through the same endpoints MySQL uses. Writes go to a
 * scratch schema / keyspace of their own, so the seeded demo data is never changed.
 */

describe.skipIf(!pg)('PostgreSQL connections (live)', () => {
  let ctx: TestApp;
  let id: string;
  let readOnlyId: string;
  const scratch = `stark_test_${randomUUID().slice(0, 8)}`;

  const sql = (
    sqlText: string,
    options: { database?: string; confirmWrite?: boolean; on?: string } = {},
  ) =>
    request(ctx.app)
      .post(
        `/api/connections/${options.on ?? id}/databases/${options.database ?? 'public'}/sql/execute`,
      )
      .send({
        sql: sqlText,
        executionId: randomUUID(),
        confirmWrite: options.confirmWrite ?? false,
      });

  beforeAll(async () => {
    ctx = createTestApp();
    const create = async (readOnly: boolean) => {
      const { body } = await request(ctx.app)
        .post('/api/connections')
        .send({
          engine: 'postgres',
          name: readOnly ? 'PG read-only' : 'PG',
          host: pg!.host,
          port: pg!.port,
          user: pg!.user,
          password: pg!.password,
          database: pg!.database,
          ssl,
          connectTimeoutMs: 5000,
          readOnly,
        })
        .expect(201);
      await request(ctx.app).post(`/api/connections/${body.id}/connect`).expect(200);
      return body.id as string;
    };
    id = await create(false);
    readOnlyId = await create(true);
  });

  afterAll(async () => {
    await sql(`DROP SCHEMA IF EXISTS "${scratch}" CASCADE`, { confirmWrite: true });
    await ctx.cleanup();
  });

  it('tests the settings and reports the server', async () => {
    const res = await request(ctx.app)
      .post('/api/connections/test')
      .send({
        engine: 'postgres',
        name: 'x',
        host: pg!.host,
        port: pg!.port,
        user: pg!.user,
        password: pg!.password,
        database: pg!.database,
        ssl,
        connectTimeoutMs: 5000,
        readOnly: false,
      })
      .expect(200);
    expect(res.body.serverVersion).toMatch(/^PostgreSQL \d+/);
  });

  it('explains a wrong password', async () => {
    const res = await request(ctx.app).post('/api/connections/test').send({
      engine: 'postgres',
      name: 'x',
      host: pg!.host,
      port: pg!.port,
      user: pg!.user,
      password: 'wrong',
      database: pg!.database,
      ssl,
      connectTimeoutMs: 5000,
      readOnly: false,
    });
    expect(res.status).toBe(502);
    expect(res.body.error.message).toMatch(/refused the user/);
  });

  it('lists schemas as databases and reads a schema with foreign keys', async () => {
    const { body: dbs } = await request(ctx.app)
      .get(`/api/connections/${id}/databases`)
      .expect(200);
    const names = (dbs.databases as { name: string; system: boolean }[]).map((d) => d.name);
    expect(names).toEqual(expect.arrayContaining(['public', 'shop', 'pg_catalog']));
    expect(dbs.databases.find((d: { name: string }) => d.name === 'pg_catalog').system).toBe(true);

    const { body: shop } = await request(ctx.app)
      .get(`/api/connections/${id}/databases/shop/schema`)
      .expect(200);
    const items = shop.tables.find((t: { name: string }) => t.name === 'order_items');
    expect(items.foreignKeys.length).toBeGreaterThanOrEqual(2);
    expect(shop.relationships.length).toBeGreaterThanOrEqual(2);
    const products = shop.tables.find((t: { name: string }) => t.name === 'products');
    expect(products.primaryKey).toEqual(['id']);
    expect(products.checks[0].clause).toMatch(/price >= /);
  });

  it('builds an overview and DDL', async () => {
    const { body: overview } = await request(ctx.app)
      .get(`/api/connections/${id}/databases/public/overview`)
      .expect(200);
    expect(overview.server.version).toMatch(/^PostgreSQL/);
    const { body: ddl } = await request(ctx.app)
      .get(`/api/connections/${id}/databases/shop/objects/table/products/ddl`)
      .expect(200);
    expect(ddl.ddl).toContain('CREATE TABLE "shop"."products"');
    const { body: view } = await request(ctx.app)
      .get(`/api/connections/${id}/databases/public/objects/view/hero_suits/ddl`)
      .expect(200);
    expect(view.ddl).toMatch(/^CREATE VIEW "public"."hero_suits" AS/);
  });

  it('runs typed SQL in the chosen schema, with exact numbers', async () => {
    const res = await sql('SELECT id, sku, price FROM products ORDER BY id', {
      database: 'shop',
    }).expect(200);
    expect(res.body.kind).toBe('rows');
    expect(res.body.columns.map((c: { name: string }) => c.name)).toEqual(['id', 'sku', 'price']);
    expect(res.body.rows[0]).toEqual(['1', 'ARC-1', '999.99']);
  });

  it('caps rows and reports truncation', async () => {
    const res = await sql('SELECT g FROM generate_series(1, 1500) AS g').expect(200);
    expect(res.body.rowCount).toBe(1000);
    expect(res.body.truncated).toBe(true);
  });

  it('asks before writes, and refuses them on read-only connections', async () => {
    const ask = await sql(`CREATE SCHEMA "${scratch}"`);
    expect(ask.status).toBe(428);
    await sql(`CREATE SCHEMA "${scratch}"`, { confirmWrite: true }).expect(200);
    await sql('CREATE TABLE t (id int PRIMARY KEY, label text)', {
      database: scratch,
      confirmWrite: true,
    }).expect(200);
    const insert = await sql("INSERT INTO t VALUES (1, 'a'), (2, 'b')", {
      database: scratch,
      confirmWrite: true,
    }).expect(200);
    expect(insert.body).toMatchObject({ kind: 'ok', affectedRows: 2 });
    const refused = await sql('DELETE FROM t', {
      database: scratch,
      on: readOnlyId,
      confirmWrite: true,
    });
    expect(refused.status).toBe(403);
  });

  it('runs one statement only', async () => {
    const res = await sql("SELECT 'a\\'; DROP SCHEMA public; --'");
    // Either refused as two statements, or run as one (extended protocol): never a drop.
    expect([200, 400]).toContain(res.status);
    const { body } = await request(ctx.app).get(`/api/connections/${id}/databases`).expect(200);
    expect(body.databases.map((d: { name: string }) => d.name)).toContain('public');
  });

  it('pages, filters and counts in the Data Explorer', async () => {
    await request(ctx.app).get(`/api/connections/${id}/databases/shop/schema`).expect(200);
    const spec = {
      distinct: false,
      from: { table: 'products', alias: 't' },
      joins: [],
      select: [
        { kind: 'column', column: { table: 't', column: 'id' } },
        { kind: 'column', column: { table: 't', column: 'title' } },
      ],
      where: {
        kind: 'group',
        op: 'or',
        items: [
          {
            kind: 'condition',
            left: { kind: 'column', column: { table: 't', column: 'title' } },
            operator: 'contains',
            right: { kind: 'value', value: 'REACTOR' },
          },
          {
            kind: 'condition',
            left: { kind: 'column', column: { table: 't', column: 'id' } },
            operator: 'contains',
            right: { kind: 'value', value: '99' },
          },
        ],
      },
      groupBy: [],
      having: null,
      orderBy: [
        { expr: { kind: 'column', column: { table: 't', column: 'id' } }, direction: 'asc' },
      ],
      limit: 50,
      offset: 0,
    };
    const page = await request(ctx.app)
      .post(`/api/connections/${id}/databases/shop/query/execute`)
      .send({ query: spec, executionId: randomUUID() })
      .expect(200);
    expect(page.body.rows).toEqual([['1', 'Arc reactor']]);
    const count = await request(ctx.app)
      .post(`/api/connections/${id}/databases/shop/tables/products/count`)
      .expect(200);
    expect(count.body.rows).toBe(2);
  });

  it('refuses MySQL-only features with a clear message', async () => {
    const res = await request(ctx.app).get(`/api/connections/${id}/manage/charsets`);
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.body.error.message).toMatch(/MySQL/);
  });
});

describe.skipIf(!cass)('Cassandra connections (live)', () => {
  let ctx: TestApp;
  let id: string;
  const scratch = `stark_test_${randomUUID().slice(0, 8).replace(/-/g, '')}`;
  const cql = (text: string, options: { database?: string; confirmWrite?: boolean } = {}) =>
    request(ctx.app)
      .post(`/api/connections/${id}/databases/${options.database ?? 'stark_demo'}/sql/execute`)
      .send({ sql: text, executionId: randomUUID(), confirmWrite: options.confirmWrite ?? false });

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

  afterAll(async () => {
    await cql(`DROP KEYSPACE IF EXISTS ${scratch}`, { confirmWrite: true });
    await ctx.cleanup();
  }, 30_000);

  it('lists keyspaces and reads partition and clustering keys', async () => {
    const { body } = await request(ctx.app).get(`/api/connections/${id}/databases`).expect(200);
    const names = body.databases.map((d: { name: string }) => d.name);
    expect(names).toEqual(expect.arrayContaining(['stark_demo', 'system']));
    const { body: schema } = await request(ctx.app)
      .get(`/api/connections/${id}/databases/stark_demo/schema`)
      .expect(200);
    const readings = schema.tables.find((t: { name: string }) => t.name === 'suit_readings');
    expect(readings.primaryKey.slice(0, 2)).toEqual(['suit', 'day']);
    expect(readings.columns.find((c: { name: string }) => c.name === 'suit').extra).toBe(
      'PARTITION KEY',
    );
    expect(schema.relationships).toEqual([]);
    const { body: ddl } = await request(ctx.app)
      .get(`/api/connections/${id}/databases/stark_demo/objects/table/suit_readings/ddl`)
      .expect(200);
    expect(ddl.ddl).toMatch(/PRIMARY KEY \(\("suit", "day"\)/);
  });

  it('builds an overview', async () => {
    const { body } = await request(ctx.app)
      .get(`/api/connections/${id}/databases/stark_demo/overview`)
      .expect(200);
    expect(body.server.version).toMatch(/^Cassandra \d/);
    expect(body.status.find((s: { name: string }) => s.name === 'Replication').value).toContain(
      'SimpleStrategy',
    );
  });

  it('runs CQL reads, and asks before writes', async () => {
    const read = await cql('SELECT name, powers FROM heroes').expect(200);
    expect(read.body.kind).toBe('rows');
    expect(read.body.rows.map((r: unknown[]) => r[0])).toEqual(
      expect.arrayContaining(['Tony Stark']),
    );
    const ask = await cql(
      `CREATE KEYSPACE ${scratch} WITH replication = {'class': 'SimpleStrategy', 'replication_factor': 1}`,
    );
    expect(ask.status).toBe(428);
    await cql(
      `CREATE KEYSPACE ${scratch} WITH replication = {'class': 'SimpleStrategy', 'replication_factor': 1}`,
      { confirmWrite: true },
    ).expect(200);
    await cql('CREATE TABLE t (k int, c int, v text, PRIMARY KEY (k, c))', {
      database: scratch,
      confirmWrite: true,
    }).expect(200);
    await cql(
      "BEGIN BATCH INSERT INTO t (k, c, v) VALUES (1, 1, 'a'); INSERT INTO t (k, c, v) VALUES (1, 2, 'b'); APPLY BATCH",
      { database: scratch, confirmWrite: true },
    ).expect(200);
    const use = await cql('USE system');
    expect(use.status).toBe(400);
  }, 30_000);

  it('browses forward page by page, and reads one partition', async () => {
    for (let i = 0; i < 5; i++) {
      await cql(`INSERT INTO t (k, c, v) VALUES (${10 + i}, 0, 'row ${i}')`, {
        database: scratch,
        confirmWrite: true,
      }).expect(200);
    }
    await request(ctx.app).get(`/api/connections/${id}/databases/${scratch}/schema`).expect(200);
    const url = `/api/connections/${id}/databases/${scratch}/cassandra/browse`;
    const first = await request(ctx.app).post(url).send({ table: 't', pageSize: 4 }).expect(200);
    expect(first.body.rows).toHaveLength(4);
    expect(first.body.pageState).toMatch(/^[0-9a-f]+$/);
    const second = await request(ctx.app)
      .post(url)
      .send({ table: 't', pageSize: 4, pageState: first.body.pageState })
      .expect(200);
    expect(second.body.rows).toHaveLength(3);
    const partition = await request(ctx.app)
      .post(url)
      .send({ table: 't', pageSize: 10, partitionKey: { k: '1' } })
      .expect(200);
    expect(partition.body.rows.map((r: unknown[]) => r[2])).toEqual(['a', 'b']);
    const bad = await request(ctx.app)
      .post(url)
      .send({ table: 't', partitionKey: { k: 'abc' } });
    expect(bad.status).toBe(400);
  }, 30_000);

  // The builder compiles CQL now (cassandra-query.routes.test.ts covers its rules).
  it('runs the visual builder on one table', async () => {
    const res = await request(ctx.app)
      .post(`/api/connections/${id}/databases/stark_demo/query/execute`)
      .send({
        query: {
          distinct: false,
          from: { table: 'heroes', alias: 't' },
          joins: [],
          select: [],
          where: null,
          groupBy: [],
          having: null,
          orderBy: [],
          limit: 10,
          offset: 0,
        },
        executionId: randomUUID(),
      });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.sql).toBe('SELECT\n  *\nFROM "stark_demo"."heroes"');
  });
});
