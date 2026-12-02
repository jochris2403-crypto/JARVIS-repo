import fs from 'node:fs';
import path from 'node:path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { savedQueryLibrarySchema, type SavedQueryCreateInput } from '@jarvis/shared';
import { createTestApp, type TestApp } from '../test/test-app.js';

let ctx: TestApp;
let connectionId: string;

beforeEach(async () => {
  ctx = createTestApp();
  const { body } = await request(ctx.app)
    .post('/api/connections')
    .send({
      name: 'Local',
      host: '127.0.0.1',
      port: 3306,
      user: 'app',
      password: 'pw',
      ssl: { enabled: false, rejectUnauthorized: true },
      connectTimeoutMs: 5000,
      readOnly: false,
    });
  connectionId = body.id as string;
});
afterEach(() => ctx.cleanup());

const visual = (overrides: Partial<SavedQueryCreateInput> = {}): SavedQueryCreateInput => ({
  name: 'Big orders',
  connectionId,
  database: 'shop',
  mode: 'visual',
  sql: 'SELECT * FROM `orders` WHERE `total` > 100',
  builder: { version: 1, state: { tables: [{ id: 't1', table: 'orders' }], limit: '100' } },
  ...overrides,
});

const library = async () =>
  savedQueryLibrarySchema.parse(
    (await request(ctx.app).get('/api/saved-queries').expect(200)).body,
  );

describe('saved queries', () => {
  it('saves a visual query with its builder state and lists it', async () => {
    const { body } = await request(ctx.app).post('/api/saved-queries').send(visual()).expect(201);
    expect(body).toMatchObject({ name: 'Big orders', description: '', folderId: null });
    expect(body.builder.state.tables[0].table).toBe('orders');
    expect((await library()).queries).toHaveLength(1);
    expect(fs.existsSync(path.join(ctx.dataDir, 'saved-queries.json'))).toBe(true);
  });

  it('keeps no builder state for SQL queries', async () => {
    const { body } = await request(ctx.app)
      .post('/api/saved-queries')
      .send(visual({ mode: 'sql', sql: 'SHOW TABLES' }))
      .expect(201);
    expect(body.builder).toBeNull();
  });

  it('manages folders: create, rename, move queries, delete (queries become unfiled)', async () => {
    const { body: folder } = await request(ctx.app)
      .post('/api/saved-query-folders')
      .send({ name: ' Reports ' })
      .expect(201);
    expect(folder.name).toBe('Reports');
    await request(ctx.app).post('/api/saved-query-folders').send({ name: 'reports' }).expect(409);

    const { body: query } = await request(ctx.app)
      .post('/api/saved-queries')
      .send(visual({ folderId: folder.id }))
      .expect(201);
    // Same name is fine in another folder, not in the same one.
    await request(ctx.app).post('/api/saved-queries').send(visual()).expect(201);
    await request(ctx.app)
      .post('/api/saved-queries')
      .send(visual({ folderId: folder.id }))
      .expect(409);

    await request(ctx.app)
      .patch(`/api/saved-query-folders/${folder.id}`)
      .send({ name: 'Monthly' })
      .expect(200);
    expect((await library()).folders.map((f) => f.name)).toEqual(['Monthly']);

    await request(ctx.app)
      .delete(`/api/saved-query-folders/${folder.id}`)
      .expect(200, { movedQueries: 1 });
    const after = await library();
    expect(after.folders).toEqual([]);
    expect(after.queries.find((q) => q.id === query.id)?.folderId).toBeNull();
  });

  it('renames, moves, re-saves, duplicates and deletes a query', async () => {
    const { body: folder } = await request(ctx.app)
      .post('/api/saved-query-folders')
      .send({ name: 'Reports' });
    const { body: query } = await request(ctx.app).post('/api/saved-queries').send(visual());

    const { body: renamed } = await request(ctx.app)
      .patch(`/api/saved-queries/${query.id}`)
      .send({ name: 'Large orders', description: 'Over 100', folderId: folder.id })
      .expect(200);
    expect(renamed).toMatchObject({ name: 'Large orders', description: 'Over 100' });
    expect(renamed.folderId).toBe(folder.id);
    expect(renamed.builder).toEqual(query.builder);

    const { body: resaved } = await request(ctx.app)
      .patch(`/api/saved-queries/${query.id}`)
      .send({ mode: 'sql', sql: 'SELECT 2', builder: null })
      .expect(200);
    expect(resaved).toMatchObject({ mode: 'sql', sql: 'SELECT 2', name: 'Large orders' });

    const copy = await request(ctx.app)
      .post(`/api/saved-queries/${query.id}/duplicate`)
      .expect(201);
    expect(copy.body).toMatchObject({ name: 'Large orders (copy)', folderId: folder.id });
    const copy2 = await request(ctx.app).post(`/api/saved-queries/${query.id}/duplicate`);
    expect(copy2.body.name).toBe('Large orders (copy 2)');

    await request(ctx.app).patch(`/api/saved-queries/${query.id}`).send({}).expect(422);
    await request(ctx.app).delete(`/api/saved-queries/${query.id}`).expect(200, { deleted: true });
    await request(ctx.app).delete(`/api/saved-queries/${query.id}`).expect(404);
    expect((await library()).queries.map((q) => q.name).sort()).toEqual([
      'Large orders (copy 2)',
      'Large orders (copy)',
    ]);
  });

  it('validates input', async () => {
    await request(ctx.app)
      .post('/api/saved-queries')
      .send(visual({ name: '  ' }))
      .expect(422);
    await request(ctx.app)
      .post('/api/saved-queries')
      .send(visual({ folderId: '00000000-0000-4000-8000-000000000000' }))
      .expect(404);
    await request(ctx.app)
      .post('/api/saved-queries')
      .send({ ...visual(), rows: [] })
      .expect(422);
  });
});
