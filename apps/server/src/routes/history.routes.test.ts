import fs from 'node:fs';
import path from 'node:path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  historyEntrySchema,
  historyListResponseSchema,
  type HistoryRecordInput,
} from '@jarvis/shared';
import { HistoryStore } from '../storage/history-store.js';
import { createTestApp, type TestApp } from '../test/test-app.js';

let ctx: TestApp;
let connectionId: string;

const SECRET = 'history-test-secret';

async function createConnection(name = 'Local'): Promise<string> {
  const { body } = await request(ctx.app)
    .post('/api/connections')
    .send({
      name,
      host: '127.0.0.1',
      port: 3306,
      user: 'app',
      password: SECRET,
      ssl: { enabled: false, rejectUnauthorized: true },
      connectTimeoutMs: 5000,
      readOnly: false,
    })
    .expect(201);
  return body.id as string;
}

function run(overrides: Partial<HistoryRecordInput> = {}): HistoryRecordInput {
  return {
    connectionId,
    database: 'shop',
    mode: 'sql',
    sql: 'SELECT 1',
    startedAt: '2026-01-01T10:00:00.000Z',
    durationMs: 12,
    status: 'success',
    statement: 'SELECT',
    rowCount: 1,
    ...overrides,
  };
}

beforeEach(async () => {
  ctx = createTestApp();
  connectionId = await createConnection();
});
afterEach(() => ctx.cleanup());

describe('query history', () => {
  it('records runs and lists them newest first', async () => {
    const first = await request(ctx.app).post('/api/history').send(run()).expect(201);
    expect(historyEntrySchema.parse(first.body)).toMatchObject({
      sql: 'SELECT 1',
      builder: null,
      affectedRows: null,
      errorMessage: null,
    });
    await request(ctx.app)
      .post('/api/history')
      .send(
        run({
          mode: 'visual',
          sql: 'SELECT * FROM `orders`',
          builder: { version: 1, state: { tables: [{ id: 't1', table: 'orders' }] } },
        }),
      )
      .expect(201);

    const { body } = await request(ctx.app).get('/api/history').expect(200);
    const list = historyListResponseSchema.parse(body);
    expect(list.total).toBe(2);
    expect(list.entries.map((e) => e.sql)).toEqual(['SELECT * FROM `orders`', 'SELECT 1']);
    expect(list.entries[0]!.builder).toEqual({
      version: 1,
      state: { tables: [{ id: 't1', table: 'orders' }] },
    });
  });

  it('filters by connection, database, status, mode and search text', async () => {
    const other = await createConnection('Other');
    await request(ctx.app)
      .post('/api/history')
      .send(run({ sql: 'SELECT name FROM customers' }));
    await request(ctx.app)
      .post('/api/history')
      .send(run({ status: 'error', errorMessage: 'Unknown column x', rowCount: null }));
    await request(ctx.app)
      .post('/api/history')
      .send(run({ database: 'crm' }));
    await request(ctx.app)
      .post('/api/history')
      .send(run({ connectionId: other }));

    const get = async (query: Record<string, string>) =>
      historyListResponseSchema.parse(
        (await request(ctx.app).get('/api/history').query(query).expect(200)).body,
      );
    expect((await get({ connectionId: other })).total).toBe(1);
    expect((await get({ connectionId, database: 'crm' })).total).toBe(1);
    expect((await get({ status: 'error' })).entries[0]!.errorMessage).toBe('Unknown column x');
    expect((await get({ search: 'CUSTOMERS' })).total).toBe(1);
    expect((await get({ search: 'unknown column' })).total).toBe(1);
    expect((await get({ mode: 'visual' })).total).toBe(0);
    const limited = await get({ limit: '2' });
    expect(limited).toMatchObject({ total: 4 });
    expect(limited.entries).toHaveLength(2);
  });

  it('rejects result rows, passwords and unknown fields, and unknown connections', async () => {
    await request(ctx.app)
      .post('/api/history')
      .send({ ...run(), rows: [[1]] })
      .expect(422);
    await request(ctx.app)
      .post('/api/history')
      .send({ ...run(), password: 'x' })
      .expect(422);
    await request(ctx.app)
      .post('/api/history')
      .send(run({ connectionId: '00000000-0000-4000-8000-000000000000' }))
      .expect(404);
  });

  it('drops builder state from SQL-mode entries', async () => {
    const { body } = await request(ctx.app)
      .post('/api/history')
      .send(run({ builder: { version: 1, state: {} } }))
      .expect(201);
    expect(body.builder).toBeNull();
  });

  it('deletes one entry and clears all or one connection', async () => {
    const other = await createConnection('Other');
    const { body: entry } = await request(ctx.app).post('/api/history').send(run());
    await request(ctx.app).post('/api/history').send(run());
    await request(ctx.app)
      .post('/api/history')
      .send(run({ connectionId: other }));

    await request(ctx.app).delete(`/api/history/${entry.id}`).expect(200, { deleted: true });
    await request(ctx.app).delete(`/api/history/${entry.id}`).expect(404);
    await request(ctx.app)
      .delete('/api/history')
      .query({ connectionId })
      .expect(200, { deleted: 1 });
    await request(ctx.app).delete('/api/history').expect(200, { deleted: 1 });
    expect((await request(ctx.app).get('/api/history')).body.total).toBe(0);
  });

  it('masks passwords written in account and replication statements', async () => {
    const statements = [
      "CREATE USER 'app'@'%' IDENTIFIED BY 'pw-one'",
      'ALTER USER app IDENTIFIED WITH caching_sha2_password BY "pw-two"',
      "SET PASSWORD FOR 'app'@'%' = 'pw-th''ree'",
      "CHANGE REPLICATION SOURCE TO SOURCE_USER = 'r', SOURCE_PASSWORD = 'pw-four'",
    ];
    for (const sql of statements) {
      const { body } = await request(ctx.app)
        .post('/api/history')
        .send(run({ sql, statement: null }))
        .expect(201);
      expect(body.sql).toContain("'***'");
    }
    const raw = fs.readFileSync(path.join(ctx.dataDir, 'query-history.jsonl'), 'utf8');
    expect(raw).not.toMatch(/pw-/);
    expect(raw).toContain("CREATE USER 'app'@'%' IDENTIFIED BY '***'");
  });

  it('persists to the data directory without connection secrets', async () => {
    await request(ctx.app).post('/api/history').send(run());
    const raw = fs.readFileSync(path.join(ctx.dataDir, 'query-history.jsonl'), 'utf8');
    expect(raw.trim().split('\n')).toHaveLength(1);
    expect(raw).not.toContain(SECRET);
  });
});

describe('HistoryStore', () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(ctx.dataDir, 'store-'));
  });

  const entry = (connection: string, n: number) => ({
    connectionId: connection,
    database: 'db',
    mode: 'sql' as const,
    sql: `SELECT ${n}`,
    builder: null,
    startedAt: '2026-01-01T00:00:00.000Z',
    durationMs: 1,
    status: 'success' as const,
    statement: 'SELECT',
    rowCount: 1,
    affectedRows: null,
    errorMessage: null,
    errorCode: null,
  });

  it('keeps only the newest entries per connection, also after a reload', () => {
    const store = new HistoryStore(dir, 3);
    for (let n = 1; n <= 5; n++) store.append(entry('a', n));
    store.append(entry('b', 1));
    expect(store.list().map((e) => `${e.connectionId}${e.sql}`)).toEqual([
      'aSELECT 3',
      'aSELECT 4',
      'aSELECT 5',
      'bSELECT 1',
    ]);
    const reloaded = new HistoryStore(dir, 3);
    expect(reloaded.list()).toHaveLength(4);
  });

  it('skips a torn line instead of losing the history', () => {
    const store = new HistoryStore(dir);
    store.append(entry('a', 1));
    fs.appendFileSync(path.join(dir, 'query-history.jsonl'), '{"id":"cut sho');
    expect(new HistoryStore(dir).list().map((e) => e.sql)).toEqual(['SELECT 1']);
  });
});
