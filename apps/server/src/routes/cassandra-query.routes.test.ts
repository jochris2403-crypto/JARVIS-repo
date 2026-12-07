import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { historyEntrySchema, queryResultSchema, type QueryResult } from '@jarvis/shared';
import { createTestApp, testCassandra, testPostgres, type TestApp } from '../test/test-app.js';

const cass = testCassandra();
const pg = testPostgres();
const ssl = { enabled: false, rejectUnauthorized: true };

type Spec = Record<string, unknown>;
type Relation = { column: string | null; operator: string; value?: unknown; values?: unknown[] };

const col = (column: string) => ({ table: 'e', column });
const pick = (column: string, alias?: string) => ({
  kind: 'column',
  column: col(column),
  ...(alias ? { alias } : {}),
});
const count = (alias?: string) => ({
  kind: 'aggregate',
  aggregate: { fn: 'COUNT', column: null, distinct: false },
  ...(alias ? { alias } : {}),
});
const rel = (column: string | null, operator: string, value: unknown): Relation =>
  operator === 'in'
    ? { column, operator, values: value as unknown[] }
    : { column, operator, value };
const acme1 = [rel('tenant', 'eq', 'acme'), rel('bucket', 'eq', 1)];

const spec = (overrides: Spec = {}, cql: Spec = {}): Spec => ({
  distinct: false,
  from: { table: 'events', alias: 'e' },
  joins: [],
  select: [],
  where: null,
  groupBy: [],
  having: null,
  orderBy: [],
  limit: 100,
  offset: 0,
  cql,
  ...overrides,
});

/*
 * The visual query builder on Cassandra, against a scratch keyspace of its own with a
 * composite partition key, two clustering columns, a static column, a collection, a
 * legacy secondary index and a Storage-Attached Index. Dropped afterwards.
 */
describe.skipIf(!cass)('Visual query builder on Cassandra (live)', () => {
  let ctx: TestApp;
  let id: string;
  const ks = `stark_test_query_${randomUUID().replaceAll('-', '').slice(0, 10)}`;

  const cql = (text: string, database = ks) =>
    request(ctx.app)
      .post(`/api/connections/${id}/databases/${database}/sql/execute`)
      .send({ sql: text, executionId: randomUUID(), confirmWrite: true });
  const run = (query: Spec, options: { pageState?: string; executionId?: string } = {}) =>
    request(ctx.app)
      .post(`/api/connections/${id}/databases/${ks}/query/execute`)
      .send({
        query,
        executionId: options.executionId ?? randomUUID(),
        ...(options.pageState ? { pageState: options.pageState } : {}),
      });
  const result = async (query: Spec, pageState?: string): Promise<QueryResult> => {
    const res = await run(query, { pageState });
    if (res.status !== 200) throw new Error(`${res.status}: ${JSON.stringify(res.body)}`);
    return queryResultSchema.parse(res.body);
  };
  const rows = async (query: Spec) => (await result(query)).rows;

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

    const ok = async (text: string, database = ks) => {
      const res = await cql(text, database);
      if (res.status !== 200) throw new Error(`${text}: ${JSON.stringify(res.body)}`);
    };
    await ok(
      `CREATE KEYSPACE ${ks} WITH replication = {'class': 'SimpleStrategy', 'replication_factor': 1}`,
      'stark_demo',
    );
    await ok(`CREATE TABLE ${ks}.events (
      tenant text, bucket int, day date, seq int,
      owner text STATIC, label text, score int, note text, tags set<text>,
      PRIMARY KEY ((tenant, bucket), day, seq)
    ) WITH CLUSTERING ORDER BY (day DESC, seq ASC)`);
    await ok(`CREATE INDEX events_label ON ${ks}.events (label)`);
    await ok(`CREATE INDEX events_score ON ${ks}.events (score) USING 'sai'`);
    await ok(`CREATE INDEX events_tags ON ${ks}.events (values(tags))`);
    const days = ['2026-01-01', '2026-01-02', '2026-01-03'];
    for (const tenant of ['acme', 'zeta']) {
      for (const bucket of [1, 2]) {
        for (const [d, day] of days.entries()) {
          for (const seq of [1, 2]) {
            await ok(
              `INSERT INTO ${ks}.events (tenant, bucket, day, seq, owner, label, score, note, tags) VALUES ('${tenant}', ${bucket}, '${day}', ${seq}, '${tenant}-owner', 'L${seq}', ${seq * 10 + d}, 'it''s ${seq}', {'t${seq}', 'all'})`,
            );
          }
        }
      }
    }
    // Index builds are asynchronous: wait until both indexes answer.
    for (let i = 0; i < 50; i++) {
      const a = await cql(`SELECT * FROM ${ks}.events WHERE score = 11`);
      const b = await cql(`SELECT * FROM ${ks}.events WHERE label = 'L1'`);
      if (a.status === 200 && b.status === 200 && a.body.rows.length > 0 && b.body.rows.length > 0)
        break;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    // The DDL above reset the cached schema; read it once so the builder sees the table.
    await request(ctx.app).get(`/api/connections/${id}/databases/${ks}/schema`).expect(200);
  }, 120_000);

  afterAll(async () => {
    await cql(`DROP KEYSPACE IF EXISTS ${ks}`, 'stark_demo');
    await ctx.cleanup();
  }, 60_000);

  it('reads one partition, clustered as declared (day DESC, seq ASC)', async () => {
    const res = await result(
      spec({ select: [pick('day'), pick('seq'), pick('owner')] }, { where: acme1 }),
    );
    expect(res.sql).toContain('WHERE "tenant" = ?\n  AND "bucket" = ?');
    expect(res.rows).toEqual([
      ['2026-01-03', 1, 'acme-owner'],
      ['2026-01-03', 2, 'acme-owner'],
      ['2026-01-02', 1, 'acme-owner'],
      ['2026-01-02', 2, 'acme-owner'],
      ['2026-01-01', 1, 'acme-owner'],
      ['2026-01-01', 2, 'acme-owner'],
    ]);
    expect(res.pageState).toBeNull();
  });

  it('restricts clustering columns in order and sorts them all reversed', async () => {
    const res = await rows(
      spec(
        {
          select: [pick('day'), pick('seq')],
          orderBy: [
            { expr: { kind: 'column', column: col('day') }, direction: 'asc' },
            { expr: { kind: 'column', column: col('seq') }, direction: 'desc' },
          ],
        },
        { where: [...acme1, rel('day', 'gte', '2026-01-02')] },
      ),
    );
    expect(res).toEqual([
      ['2026-01-02', 2],
      ['2026-01-02', 1],
      ['2026-01-03', 2],
      ['2026-01-03', 1],
    ]);
  });

  it('refuses a skipped clustering column, naming it', async () => {
    const res = await run(spec({}, { where: [...acme1, rel('seq', 'eq', 1)] })).expect(400);
    expect(res.body.error.message).toMatch(
      /seq cannot be restricted while day \(before it\) is not/,
    );
  });

  it('pages forward with pageState until the last page', async () => {
    const seen = new Set<string>();
    let pageState: string | undefined;
    let pages = 0;
    do {
      const page = await result(
        spec({ select: [pick('tenant'), pick('bucket'), pick('day'), pick('seq')], limit: 5 }),
        pageState,
      );
      expect(page.rows.length).toBeLessThanOrEqual(5);
      for (const row of page.rows) seen.add(JSON.stringify(row));
      pageState = page.pageState ?? undefined;
      pages++;
    } while (pageState && pages < 20);
    expect(pages).toBe(5);
    expect(seen.size).toBe(24);
  });

  it('refuses a filter on an unindexed column until ALLOW FILTERING is ticked', async () => {
    const refused = await run(spec({}, { where: [rel('note', 'eq', "it's 1")] })).expect(400);
    expect(refused.body.error.message).toMatch(
      /note is not part of the key and not indexed\. Tick ALLOW FILTERING/,
    );
    const allowed = await result(
      spec(
        { select: [pick('note')] },
        { where: [rel('note', 'eq', "it's 1")], allowFiltering: true },
      ),
    );
    expect(allowed.rows).toHaveLength(12);
    expect(allowed.displaySql).toContain(`"note" = 'it''s 1'\nALLOW FILTERING`);
  });

  it('uses the SAI index for ranges and the legacy index for = only', async () => {
    expect(
      await rows(spec({ select: [pick('score')] }, { where: [rel('score', 'gte', 22)] })),
    ).toHaveLength(4);
    expect(await rows(spec({}, { where: [rel('label', 'eq', 'L2')] }))).toHaveLength(12);
    const res = await run(spec({}, { where: [rel('label', 'gt', 'L1')] })).expect(400);
    expect(res.body.error.message).toMatch(/label: its index cannot answer >/);
  });

  it('finds collection elements with CONTAINS on an indexed set', async () => {
    expect(await rows(spec({}, { where: [rel('tags', 'contains', 't2')] }))).toHaveLength(12);
  });

  it('counts rows of a partition and of the whole table', async () => {
    const partition = await rows(spec({ select: [count('n')] }, { where: acme1 }));
    expect(Number(partition[0]![0])).toBe(6);
    const all = await rows(spec({ select: [count()] }));
    expect(Number(all[0]![0])).toBe(24);
  });

  it('groups by the partition key and selects DISTINCT partitions with their static column', async () => {
    const grouped = await rows(
      spec({
        select: [pick('tenant'), pick('bucket'), count()],
        groupBy: [col('tenant'), col('bucket')],
      }),
    );
    expect(grouped).toHaveLength(4);
    expect(grouped.every((r) => Number(r[2]) === 6)).toBe(true);
    const distinct = await rows(
      spec({ distinct: true, select: [pick('tenant'), pick('bucket'), pick('owner')] }),
    );
    expect(distinct).toHaveLength(4);
    const bad = await run(
      spec({ select: [pick('tenant'), count()], groupBy: [col('tenant')] }),
    ).expect(400);
    expect(bad.body.error.message).toMatch(/Group by the whole partition key/);
  });

  it('limits rows per partition and in total', async () => {
    expect(await rows(spec({}, { perPartitionLimit: 1 }))).toHaveLength(4);
    expect(await rows(spec({}, { perPartitionLimit: 2, limit: 3 }))).toHaveLength(3);
  });

  it('shows WRITETIME, TTL, token and CAST', async () => {
    const res = await result(
      spec(
        { select: [pick('seq')] },
        {
          where: acme1,
          selectors: [
            { fn: 'writetime', column: 'label', alias: 'written' },
            { fn: 'ttl', column: 'label' },
            { fn: 'token', alias: 'tok' },
            { fn: 'cast', column: 'score', as: 'text', alias: 'score_text' },
          ],
        },
      ),
    );
    expect(res.columns.map((c) => c.name)).toEqual([
      'seq',
      'written',
      'ttl(label)',
      'tok',
      'score_text',
    ]);
    const [seq, written, ttl, tok, scoreText] = res.rows[0]!;
    expect(seq).toBe(1);
    expect(Number(written)).toBeGreaterThan(1_600_000_000_000_000);
    expect(ttl).toBeNull();
    expect(String(tok)).toMatch(/^-?\d+$/);
    expect(scoreText).toBe('12');
  });

  it('compiles for the preview with values inline and no driver values', async () => {
    const res = await request(ctx.app)
      .post(`/api/connections/${id}/databases/${ks}/query/compile`)
      .send(spec({}, { where: [...acme1, rel('day', 'lt', '2026-01-03')] }))
      .expect(200);
    expect(Object.keys(res.body).sort()).toEqual(['displaySql', 'params', 'sql']);
    expect(res.body.displaySql).toBe(
      `SELECT\n  *\nFROM "${ks}"."events"\nWHERE "tenant" = 'acme'\n  AND "bucket" = 1\n  AND "day" < '2026-01-03'`,
    );
    expect(res.body.params).toEqual(['acme', 1, '2026-01-03']);
  });

  it('refuses joins and OFFSET with a reason', async () => {
    const join = await run(
      spec({ joins: [{ type: 'inner', table: 'events', alias: 'x', on: [] }] }),
    ).expect(400);
    expect(join.body.error.message).toMatch(/no joins/);
    const offset = await run(spec({ offset: 5 })).expect(400);
    expect(offset.body.error.message).toMatch(/pageState instead of OFFSET/);
  });

  it('cancels a run: the waiting request is rejected (or it had already finished)', async () => {
    const executionId = randomUUID();
    const pending = run(spec({}, { where: [rel('note', 'eq', 'x')], allowFiltering: true }), {
      executionId,
    }).then((res) => res);
    let cancelled = false;
    for (let i = 0; i < 20 && !cancelled; i++) {
      const res = await request(ctx.app)
        .post(`/api/query-executions/${executionId}/cancel`)
        .expect(200);
      cancelled = res.body.cancelled === true;
      if (!cancelled) await new Promise((resolve) => setTimeout(resolve, 1));
    }
    const res = await pending;
    if (cancelled) {
      expect([200, 409]).toContain(res.status);
      if (res.status !== 200) expect(res.body.error.code).toBe('QUERY_CANCELLED');
    } else {
      expect(res.status).toBe(200);
    }
  });

  it('stamps history entries of builder runs with the cassandra engine', async () => {
    const res = await request(ctx.app)
      .post('/api/history')
      .send({
        connectionId: id,
        database: ks,
        mode: 'visual',
        sql: `SELECT * FROM "${ks}"."events"`,
        builder: {
          version: 1,
          state: { tables: [{ id: 't1', table: 'events', alias: 'e', join: null }] },
        },
        startedAt: new Date().toISOString(),
        durationMs: 3,
        status: 'success',
        statement: 'SELECT',
        rowCount: 24,
      })
      .expect(201);
    expect(historyEntrySchema.parse(res.body).engine).toBe('cassandra');
  });
});

describe.skipIf(!pg)('CQL options on other engines (live)', () => {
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
  }, 30_000);
  afterAll(() => ctx.cleanup());

  it('refuses cql options and pageState on PostgreSQL', async () => {
    const query = {
      ...spec({ from: { table: 'heroes', alias: 'e' } }),
      cql: { allowFiltering: true },
    };
    const res = await request(ctx.app)
      .post(`/api/connections/${id}/databases/public/query/compile`)
      .send(query)
      .expect(400);
    expect(res.body.error.message).toMatch(/Cassandra connections only/);
    const paged = await request(ctx.app)
      .post(`/api/connections/${id}/databases/public/query/execute`)
      .send({ query: { ...query, cql: undefined }, executionId: randomUUID(), pageState: 'ab' })
      .expect(400);
    expect(paged.body.error.message).toMatch(/pageState applies to Cassandra/);
  });
});
