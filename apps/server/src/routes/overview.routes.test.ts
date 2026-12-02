import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { databaseOverviewSchema } from '@jarvis/shared';
import { createTestApp, testMysql, type TestApp } from '../test/test-app.js';

const mysql = testMysql();

describe('database overview', () => {
  it('needs an open connection', async () => {
    const ctx = createTestApp();
    try {
      const { body } = await request(ctx.app)
        .post('/api/connections')
        .send({
          name: 'Closed',
          host: '127.0.0.1',
          port: 3306,
          user: 'app',
          password: '',
          ssl: { enabled: false, rejectUnauthorized: true },
          connectTimeoutMs: 5000,
          readOnly: false,
        });
      await request(ctx.app).get(`/api/connections/${body.id}/databases/shop/overview`).expect(409);
    } finally {
      await ctx.cleanup();
    }
  });
});

// Read-only against the demo schema.
describe.skipIf(!mysql)('database overview (live MySQL)', () => {
  let ctx: TestApp;
  let id: string;

  beforeAll(async () => {
    ctx = createTestApp();
    const { body } = await request(ctx.app)
      .post('/api/connections')
      .send({
        name: 'Dev',
        host: mysql!.host,
        port: mysql!.port,
        user: mysql!.user,
        password: mysql!.password,
        ssl: { enabled: false, rejectUnauthorized: true },
        connectTimeoutMs: 5000,
        readOnly: true,
      });
    id = body.id as string;
    await request(ctx.app).post(`/api/connections/${id}/connect`).expect(200);
  });
  afterAll(() => ctx.cleanup());

  it('reports real server and database metadata', async () => {
    const res = await request(ctx.app)
      .get(`/api/connections/${id}/databases/${mysql!.database}/overview`)
      .expect(200);
    const overview = databaseOverviewSchema.parse(res.body);
    expect(overview.database).toBe(mysql!.database);
    expect(overview.server.version).toMatch(/^\d+\.\d+/);
    expect(overview.charset).toBeTruthy();
    expect(overview.collation).toBeTruthy();
    expect(overview.sizes?.dataBytes).toBeGreaterThan(0);
    expect(overview.columnCollations.length).toBeGreaterThan(0);
    expect(overview.eventCount).not.toBeNull();
    // The dev account can read global status; anything it cannot read is listed instead.
    if (!overview.unavailable.includes('status')) {
      const names = overview.status.map((s) => s.name);
      expect(names).toContain('Threads_connected');
      expect(overview.server.uptimeSeconds).toBeGreaterThan(0);
    }
    expect(overview.variables.map((v) => v.name)).toContain('max_connections');
  });

  it('answers 404 for a database that does not exist', async () => {
    await request(ctx.app)
      .get(`/api/connections/${id}/databases/no_such_database_xyz/overview`)
      .expect(404);
  });
});
