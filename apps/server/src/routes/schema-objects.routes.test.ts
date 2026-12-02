import mysql2 from 'mysql2/promise';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { objectDdlResponseSchema, rowCountResponseSchema } from '@jarvis/shared';
import { createTestApp, testMysql, type TestApp } from '../test/test-app.js';

const mysql = testMysql();

/** A throwaway database whose object names exercise identifier quoting. */
const ODD_DB = 'jarvis_odd_names_test';
const ODD_TABLE = 'odd `name`: with spaces';

describe('schema object endpoints without a session', () => {
  let ctx: TestApp;
  beforeEach(() => {
    ctx = createTestApp();
  });
  afterEach(() => ctx.cleanup());

  it('validates the kind before touching MySQL', async () => {
    const id = '00000000-0000-4000-8000-000000000001';
    const res = await request(ctx.app)
      .get(`/api/connections/${id}/databases/shop/objects/sequence/x/ddl`)
      .expect(422);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
  });

  it('rejects names longer than a MySQL identifier', async () => {
    const id = '00000000-0000-4000-8000-000000000001';
    await request(ctx.app)
      .get(`/api/connections/${id}/databases/shop/objects/table/${'x'.repeat(65)}/ddl`)
      .expect(422);
  });
});

describe.skipIf(!mysql)('schema object endpoints (live MySQL)', () => {
  let ctx: TestApp;
  let base: string;

  beforeAll(async () => {
    const root = await mysql2.createConnection({
      host: mysql!.host,
      port: mysql!.port,
      user: mysql!.user,
      password: mysql!.password,
    });
    await root.query(`DROP DATABASE IF EXISTS \`${ODD_DB}\``);
    await root.query(`CREATE DATABASE \`${ODD_DB}\``);
    await root.query(
      `CREATE TABLE \`${ODD_DB}\`.\`${ODD_TABLE.replaceAll('`', '``')}\` (id INT PRIMARY KEY)`,
    );
    await root.query(
      `INSERT INTO \`${ODD_DB}\`.\`${ODD_TABLE.replaceAll('`', '``')}\` VALUES (1), (2), (3)`,
    );
    // Owned by the test account, so it may read its body. (Functions cannot be created
    // here: binary logging requires SUPER for that.)
    await root.query(`CREATE PROCEDURE \`${ODD_DB}\`.ping() SELECT 1`);
    await root.end();
  });

  afterAll(async () => {
    const root = await mysql2.createConnection({
      host: mysql!.host,
      port: mysql!.port,
      user: mysql!.user,
      password: mysql!.password,
    });
    await root.query(`DROP DATABASE IF EXISTS \`${ODD_DB}\``);
    await root.end();
  });

  beforeEach(async () => {
    ctx = createTestApp();
    const { body: profile } = await request(ctx.app)
      .post('/api/connections')
      .send({
        name: 'Dev',
        host: mysql!.host,
        port: mysql!.port,
        user: mysql!.user,
        password: mysql!.password,
        ssl: { enabled: false, rejectUnauthorized: true },
        connectTimeoutMs: 5000,
        readOnly: false,
      });
    await request(ctx.app).post(`/api/connections/${profile.id}/connect`).expect(200);
    base = `/api/connections/${profile.id}/databases`;
  });
  afterEach(() => ctx.cleanup());

  const ddl = (database: string, kind: string, name: string) =>
    request(ctx.app).get(
      `${base}/${encodeURIComponent(database)}/objects/${kind}/${encodeURIComponent(name)}/ddl`,
    );

  it.each([
    [mysql?.database ?? '', 'table', 'ContactDetails', /^CREATE TABLE `ContactDetails`/],
    // Servers with lower_case_table_names (macOS, Windows) store view names in lower case.
    [mysql?.database ?? '', 'view', 'ActiveContacts', /VIEW `(\w+`\.`)?ActiveContacts`/i],
    [mysql?.database ?? '', 'trigger', 'trg_contact_audit', /TRIGGER `trg_contact_audit`/],
    [ODD_DB, 'procedure', 'ping', /PROCEDURE `ping`/],
  ])('returns the definition of a %s in %s', async (database, kind, name, pattern) => {
    const res = await ddl(database, kind, name).expect(200);
    const body = objectDdlResponseSchema.parse(res.body);
    expect(body.kind).toBe(kind);
    expect(body.ddl).toMatch(pattern);
  });

  it('reports a routine body the account may not see as hidden, not as an error', async () => {
    // The demo routines belong to root; MySQL returns their DDL as NULL to other accounts.
    if (mysql!.user === 'root') return;
    const res = await ddl(mysql!.database, 'function', 'full_name').expect(200);
    expect(res.body).toEqual({ kind: 'function', name: 'full_name', ddl: null });
  });

  it('only addresses objects that exist, of the requested kind', async () => {
    await ddl(mysql!.database, 'table', 'NoSuchTable').expect(404);
    // A view is not a table.
    await ddl(mysql!.database, 'table', 'ActiveContacts').expect(404);
    // Hostile names are looked up, never interpolated.
    await ddl(mysql!.database, 'table', 'x`; DROP TABLE AuditLog; --').expect(404);
  });

  it('quotes awkward names correctly', async () => {
    const res = await ddl(ODD_DB, 'table', ODD_TABLE).expect(200);
    expect(res.body.ddl).toContain('CREATE TABLE `odd ``name``: with spaces`');

    const count = await request(ctx.app)
      .post(`${base}/${ODD_DB}/tables/${encodeURIComponent(ODD_TABLE)}/count`)
      .expect(200);
    expect(rowCountResponseSchema.parse(count.body)).toMatchObject({ table: ODD_TABLE, rows: 3 });
  });

  it('counts rows exactly', async () => {
    const res = await request(ctx.app)
      .post(`${base}/${mysql!.database}/tables/ContactDetails/count`)
      .expect(200);
    const body = rowCountResponseSchema.parse(res.body);
    expect(body).toMatchObject({ table: 'ContactDetails', rows: 4 });
    expect(body.durationMs).toBeGreaterThanOrEqual(0);

    await request(ctx.app).post(`${base}/${mysql!.database}/tables/Nope/count`).expect(404);
  });

  it('requires an open session', async () => {
    const id = base.split('/')[3];
    await request(ctx.app).post(`/api/connections/${id}/disconnect`).expect(200);
    const res = await ddl(mysql!.database, 'table', 'ContactDetails');
    expect(res.body.error.code).toBe('NOT_CONNECTED');
  });
});
