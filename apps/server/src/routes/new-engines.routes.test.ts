import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { elasticBrowseResponseSchema } from '@jarvis/shared';
import { createTestApp, type TestApp } from '../test/test-app.js';
import { fakeClickHouse, fakeElasticsearch, type FakeServer } from '../test/fake-engines.js';

const ssl = { enabled: false, rejectUnauthorized: true };

/*
 * ClickHouse and Elasticsearch through the real client libraries, against small fake
 * servers (test/fake-engines.ts): connecting, introspection, Overview, Browse/Discover,
 * typed statements and console requests.
 */
describe('ClickHouse and Elasticsearch connections', () => {
  let ctx: TestApp;
  let ch: FakeServer;
  let es: FakeServer;
  let chId: string;
  let esId: string;

  const create = async (engine: string, port: number, user: string, extra = {}) => {
    const { body } = await request(ctx.app)
      .post('/api/connections')
      .send({
        engine,
        name: engine,
        host: '127.0.0.1',
        port,
        user,
        password: 'secret',
        ssl,
        connectTimeoutMs: 5000,
        readOnly: false,
        ...extra,
      })
      .expect(201);
    return body.id as string;
  };
  const sql = (id: string, database: string, text: string, confirmWrite = false) =>
    request(ctx.app)
      .post(`/api/connections/${id}/databases/${encodeURIComponent(database)}/sql/execute`)
      .send({ sql: text, executionId: randomUUID(), confirmWrite });

  beforeAll(async () => {
    ctx = createTestApp();
    [ch, es] = await Promise.all([fakeClickHouse(), fakeElasticsearch()]);
    chId = await create('clickhouse', ch.port, 'default', { database: 'web' });
    esId = await create('elasticsearch', es.port, 'elastic');
  });

  afterAll(async () => {
    await ctx?.cleanup();
    await Promise.all([ch?.close(), es?.close()]);
  });

  describe('ClickHouse', () => {
    it('tests and connects, reporting the server and the account', async () => {
      const test = await request(ctx.app)
        .post('/api/connections/test')
        .send({
          engine: 'clickhouse',
          name: 't',
          host: '127.0.0.1',
          port: ch.port,
          user: 'default',
          password: '',
          ssl,
          connectTimeoutMs: 5000,
          readOnly: false,
        })
        .expect(200);
      expect(JSON.stringify(test.body)).toContain('ClickHouse 25.3.1.1');
      const res = await request(ctx.app).post(`/api/connections/${chId}/connect`).expect(200);
      expect(JSON.stringify(res.body)).toContain('ClickHouse 25.3.1.1');
    });

    it('lists databases, flagging the system ones', async () => {
      const { body } = await request(ctx.app).get(`/api/connections/${chId}/databases`).expect(200);
      const list = (body.databases ?? body) as { name: string; system: boolean }[];
      expect(list.map((d) => [d.name, d.system])).toEqual([
        ['INFORMATION_SCHEMA', true],
        ['default', false],
        ['system', true],
        ['web', false],
      ]);
    });

    it('introspects tables, views, keys and skipping indexes', async () => {
      const { body } = await request(ctx.app)
        .get(`/api/connections/${chId}/databases/web/schema`)
        .expect(200);
      const hits = body.tables.find((t: { name: string }) => t.name === 'hits');
      expect(hits).toMatchObject({
        type: 'table',
        engine: 'MergeTree',
        rowEstimate: 3,
        primaryKey: ['id'],
      });
      expect(
        hits.columns.map((c: { name: string; dataType: string }) => [c.name, c.dataType]),
      ).toEqual([
        ['id', 'UInt64'],
        ['url', 'String'],
        ['ts', 'DateTime'],
        ['ms', 'UInt32'],
      ]);
      expect(hits.columns[2].extra).toBe('PARTITION KEY');
      expect(hits.indexes.map((i: { name: string; type: string }) => [i.name, i.type])).toEqual([
        ['PRIMARY', 'SORTING KEY'],
        ['url_bf', 'BLOOM_FILTER'],
      ]);
      expect(body.tables.find((t: { name: string }) => t.name === 'hits_by_day').type).toBe('view');
      await request(ctx.app).get(`/api/connections/${chId}/databases/nope/schema`).expect(404);
    });

    it('summarises the server and database for Overview', async () => {
      const { body } = await request(ctx.app)
        .get(`/api/connections/${chId}/databases/web/overview`)
        .expect(200);
      expect(body.server).toMatchObject({ version: 'ClickHouse 25.3.1.1', uptimeSeconds: 3600 });
      expect(body.variables).toEqual(
        expect.arrayContaining([{ name: 'compression_ratio', value: '4.00×' }]),
      );
      expect(body.status).toEqual(expect.arrayContaining([{ name: 'SelectQuery', value: '42' }]));
    });

    it('runs the visual builder with values inlined', async () => {
      const query = {
        distinct: false,
        from: { table: 'hits', alias: 'hits' },
        joins: [],
        select: [],
        where: {
          kind: 'group',
          op: 'and',
          items: [
            {
              kind: 'condition',
              left: { kind: 'column', column: { table: 'hits', column: 'url' } },
              operator: 'contains',
              right: { kind: 'value', value: "stark's" },
            },
          ],
        },
        groupBy: [],
        having: null,
        orderBy: [],
        limit: 2,
        offset: 0,
      };
      const res = await request(ctx.app)
        .post(`/api/connections/${chId}/databases/web/query/execute`)
        .send({ query, executionId: randomUUID() })
        .expect(200);
      expect(res.body.columns.map((c: { name: string }) => c.name)).toEqual([
        'id',
        'url',
        'ts',
        'ms',
      ]);
      expect(res.body.rows[0][0]).toBe('1');
      const ran = ch.log.find((s) => s.includes("LIKE '%stark\\'s%'"));
      expect(ran).toBeDefined();
      expect(ran).not.toContain('?');
    });

    it('runs typed statements: reads in a session on the chosen database, writes when confirmed', async () => {
      const read = await sql(chId, 'web', 'SELECT * FROM hits LIMIT 2').expect(200);
      expect(read.body.rows).toHaveLength(2);
      expect(ch.log).toContain('USE `web`');
      const write = await sql(chId, 'web', 'TRUNCATE TABLE hits');
      expect(write.status).toBe(428);
      await sql(chId, 'web', 'TRUNCATE TABLE hits', true).expect(200);
      const use = await sql(chId, 'web', 'USE other').expect(400);
      expect(use.body.error.message).toMatch(/top bar/);
      const bad = await sql(chId, 'web', 'SELECT * FROM missing').expect(400);
      expect(bad.body.error.message).toMatch(/Unknown table expression/);
    });

    it('shows DDL and counts rows', async () => {
      const ddl = await request(ctx.app)
        .get(`/api/connections/${chId}/databases/web/objects/table/hits/ddl`)
        .expect(200);
      expect(JSON.stringify(ddl.body)).toContain('ENGINE = MergeTree');
      const count = await request(ctx.app)
        .post(`/api/connections/${chId}/databases/web/tables/hits/count`)
        .expect(200);
      expect(JSON.stringify(count.body)).toContain('3');
    });
  });

  describe('Elasticsearch', () => {
    it('connects; the cluster is the one database', async () => {
      const res = await request(ctx.app).post(`/api/connections/${esId}/connect`).expect(200);
      expect(JSON.stringify(res.body)).toContain('Elasticsearch 9.4.0');
      const { body } = await request(ctx.app).get(`/api/connections/${esId}/databases`).expect(200);
      const list = (body.databases ?? body) as { name: string }[];
      expect(list.map((d) => d.name)).toEqual(['stark-cluster']);
    });

    it('lists indices and aliases with their mapped fields, hiding system indices', async () => {
      const { body } = await request(ctx.app)
        .get(`/api/connections/${esId}/databases/stark-cluster/schema`)
        .expect(200);
      expect(body.tables.map((t: { name: string; type: string }) => [t.name, t.type])).toEqual([
        ['products', 'table'],
        ['shop', 'view'],
      ]);
      expect(body.tables[0].columns.map((c: { name: string }) => c.name)).toEqual([
        '_id',
        'name',
        'name.keyword',
        'category',
        'price',
        'stock.warehouse',
        'stock.count',
      ]);
      expect(body.tables[0].rowEstimate).toBe(4);
    });

    it('summarises cluster health for Overview', async () => {
      const { body } = await request(ctx.app)
        .get(`/api/connections/${esId}/databases/stark-cluster/overview`)
        .expect(200);
      expect(body.server).toMatchObject({ version: 'Elasticsearch 9.4.0', uptimeSeconds: 7200 });
      expect(body.status).toEqual(expect.arrayContaining([{ name: 'status', value: 'yellow' }]));
    });

    it('discovers documents: search, sort and page', async () => {
      const res = await request(ctx.app)
        .post(`/api/connections/${esId}/databases/stark-cluster/elastic/browse`)
        .send({
          index: 'products',
          query: 'category:armor',
          sort: { field: 'price', direction: 'desc' },
          from: 0,
          size: 2,
        })
        .expect(200);
      expect(() => elasticBrowseResponseSchema.parse(res.body)).not.toThrow();
      expect(res.body.total).toBe(3);
      expect(res.body.rows.map((r: unknown[]) => r[3])).toEqual([
        'Nano gauntlet',
        'Mark 85 helmet',
      ]);
      expect(res.body.columns.map((c: { name: string }) => c.name).slice(0, 5)).toEqual([
        '_id',
        '_index',
        '_score',
        'name',
        'category',
      ]);
      await request(ctx.app)
        .post(`/api/connections/${esId}/databases/stark-cluster/elastic/browse`)
        .send({ index: 'secret-index' })
        .expect(404);
    });

    it('runs ES|QL and console requests; writes need confirmation', async () => {
      const esql = await sql(
        esId,
        'stark-cluster',
        'FROM products | STATS products = COUNT(*) BY category',
      ).expect(200);
      expect(esql.body.rows).toEqual([
        ['armor', 3],
        ['power', 1],
      ]);
      const cat = await sql(esId, 'stark-cluster', 'GET /_cat/indices?format=json').expect(200);
      expect(cat.body.rows.length).toBeGreaterThan(0);
      const put = await sql(esId, 'stark-cluster', 'PUT /products/_doc/9\n{"name":"Mark 1"}');
      expect(put.status).toBe(428);
      const done = await sql(
        esId,
        'stark-cluster',
        'PUT /products/_doc/9\n{"name":"Mark 1"}',
        true,
      ).expect(200);
      expect(JSON.stringify(done.body)).toContain('created');
      const missing = await sql(esId, 'stark-cluster', 'GET /nope/_search').expect(404);
      expect(missing.body.error.message).toMatch(/no such index \[nope\]/);
    });

    it('refuses writes on a read-only connection, however the path is dressed up', async () => {
      const ro = await create('elasticsearch', es.port, 'elastic', {
        readOnly: true,
        name: 'es-ro',
      });
      await request(ctx.app).post(`/api/connections/${ro}/connect`).expect(200);
      for (const text of [
        'PUT /products/_doc/9\n{"name":"x"}',
        'POST /_bulk?pipeline=/_search\n{"index":{"_index":"products"}}\n{"x":1}',
        'POST /products/_delete_by_query?x=/_count\n{"query":{"match_all":{}}}',
      ]) {
        const res = await sql(ro, 'stark-cluster', text, true);
        expect(res.status, text).toBe(403);
      }
      await sql(ro, 'stark-cluster', 'GET /products/_search').expect(200);
    });

    it('shows an index definition and counts documents', async () => {
      const ddl = await request(ctx.app)
        .get(`/api/connections/${esId}/databases/stark-cluster/objects/table/products/ddl`)
        .expect(200);
      expect(JSON.stringify(ddl.body)).toContain('number_of_shards');
      const count = await request(ctx.app)
        .post(`/api/connections/${esId}/databases/stark-cluster/tables/products/count`)
        .expect(200);
      expect(JSON.stringify(count.body)).toContain('4');
    });
  });
});
