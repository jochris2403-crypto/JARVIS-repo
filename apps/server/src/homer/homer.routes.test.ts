import fs from 'node:fs';
import path from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test/test-app.js';

const env = process.env;
const redis = env.JARVIS_TEST_REDIS_HOST
  ? {
      host: env.JARVIS_TEST_REDIS_HOST,
      port: Number(env.JARVIS_TEST_REDIS_PORT ?? 6379),
      password: env.JARVIS_TEST_REDIS_PASSWORD ?? '',
    }
  : null;
/** Tests own database 15 of the project-local Redis and wipe it. */
const DB = 15;

let ctx: TestApp;
beforeAll(() => {
  ctx = createTestApp();
});
afterAll(async () => {
  await ctx.cleanup();
});

const api = () => request(ctx.app);

describe('redis connections (no server needed)', () => {
  it('saves connections with the password encrypted, never returned', async () => {
    const { body } = await api()
      .post('/api/homer/connections')
      .send({ name: 'Local', host: '127.0.0.1', port: 1, password: 'sup3r-secret' })
      .expect(201);
    expect(body).toMatchObject({ name: 'Local', hasPassword: true, db: 0, readOnly: false });
    expect(JSON.stringify(body)).not.toContain('sup3r-secret');
    const file = fs.readFileSync(path.join(ctx.dataDir, 'redis-connections.json'), 'utf8');
    expect(file).not.toContain('sup3r-secret');
    expect(fs.statSync(path.join(ctx.dataDir, 'redis-connections.json')).mode & 0o777).toBe(0o600);

    await api().post('/api/homer/connections').send({ name: 'local', host: 'x' }).expect(409);
    await api().post('/api/homer/connections').send({ name: 'Bad', host: 'a b' }).expect(422);

    // Keeping the password on update unless a new one is given.
    const updated = await api()
      .put(`/api/homer/connections/${body.id}`)
      .send({ name: 'Local 2', host: '127.0.0.1', port: 1 })
      .expect(200);
    expect(updated.body.hasPassword).toBe(true);

    // Nothing listens on port 1: a readable error.
    const failed = await api().get(`/api/homer/connections/${body.id}/keys`).expect(502);
    expect(failed.body.error.message).toMatch(/Cannot reach Redis/);

    await api().delete(`/api/homer/connections/${body.id}`).expect(200);
    expect((await api().get('/api/homer/connections').expect(200)).body).toEqual([]);
  });
});

describe.skipIf(!redis)('redis against the project-local server', () => {
  let id: string;
  const run = (command: string, confirmed = false) =>
    api().post(`/api/homer/connections/${id}/command`).send({ db: DB, command, confirmed });
  const edit = (body: object) =>
    api()
      .post(`/api/homer/connections/${id}/edit`)
      .send({ db: DB, ...body });
  const key = (k: string, q = '') =>
    api().get(`/api/homer/connections/${id}/key?db=${DB}&key=${encodeURIComponent(k)}${q}`);

  beforeAll(async () => {
    const { body } = await api()
      .post('/api/homer/connections')
      .send({ name: 'Test redis', ...redis, db: DB })
      .expect(201);
    id = body.id;
  });
  beforeEach(async () => {
    await run('FLUSHDB', true).expect(200);
  });

  it('tests a connection before saving it, reusing a saved password', async () => {
    const ok = await api()
      .post('/api/homer/connections/test')
      .send({ connection: { name: 'x', ...redis } });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ ok: true, mode: 'standalone' });
    expect(ok.body.version).toMatch(/^\d+\./);
    await api()
      .post('/api/homer/connections/test')
      .send({ id, connection: { name: 'x', host: redis!.host, port: redis!.port } })
      .expect(200);
    const wrong = await api()
      .post('/api/homer/connections/test')
      .send({ connection: { name: 'x', ...redis, password: 'wrong' } })
      .expect(502);
    expect(wrong.body.error.message).toMatch(/credentials|WRONGPASS|invalid/i);
  });

  it('runs console commands and returns typed replies', async () => {
    expect((await run('SET greeting "hello world"').expect(200)).body.reply).toEqual({
      kind: 'status',
      value: 'OK',
    });
    expect((await run('GET greeting').expect(200)).body.reply).toEqual({
      kind: 'string',
      value: 'hello world',
    });
    expect((await run('INCR counter').expect(200)).body.reply).toEqual({
      kind: 'integer',
      value: 1,
    });
    expect((await run('GET missing').expect(200)).body.reply).toEqual({ kind: 'nil' });
    expect((await run('LPUSH greeting x').expect(200)).body.reply.kind).toBe('error');
    expect((await run('FLUSHDB').expect(200)).body).toMatchObject({ status: 'confirm' });
    await run('SELECT 2').expect(400);
  });

  it('scans keys by pattern and type with their TTL', async () => {
    await run('MSET user:1 a user:2 b order:1 c').expect(200);
    await run('HSET profile:1 name x').expect(200);
    await run('EXPIRE user:1 100').expect(200);
    const all = await api().get(`/api/homer/connections/${id}/keys?db=${DB}`).expect(200);
    expect(all.body.total).toBe(4);
    expect(all.body.cursor).toBe('0');
    const users = await api()
      .get(`/api/homer/connections/${id}/keys?db=${DB}&pattern=user:*`)
      .expect(200);
    expect(users.body.keys.map((k: { key: string }) => k.key).sort()).toEqual(['user:1', 'user:2']);
    expect(users.body.keys.find((k: { key: string }) => k.key === 'user:1').ttl).toBeGreaterThan(
      90,
    );
    const hashes = await api()
      .get(`/api/homer/connections/${id}/keys?db=${DB}&type=hash`)
      .expect(200);
    expect(hashes.body.keys).toEqual([{ key: 'profile:1', type: 'hash', ttl: -1 }]);
  });

  it('creates keys of every type with all their items at once', async () => {
    await edit({ op: 'create', key: 'cl', type: 'list', value: '', items: ['a', 'b', 'a'] }).expect(
      200,
    );
    expect((await key('cl').expect(200)).body.value.items).toEqual(['a', 'b', 'a']);
    await edit({ op: 'create', key: 'cs', type: 'set', value: '', items: ['x', 'y'] }).expect(200);
    expect((await key('cs').expect(200)).body.value.members.sort()).toEqual(['x', 'y']);
    await edit({
      op: 'create',
      key: 'cz',
      type: 'zset',
      value: '',
      members: [
        { member: 'b', score: 2 },
        { member: 'a', score: 1 },
      ],
    }).expect(200);
    expect((await key('cz').expect(200)).body.value.members).toEqual([
      { member: 'a', score: 1 },
      { member: 'b', score: 2 },
    ]);
    await edit({
      op: 'create',
      key: 'ch',
      type: 'hash',
      value: '',
      fields: { name: 'Tony', city: 'Malibu' },
    }).expect(200);
    expect((await key('ch').expect(200)).body.value.fields).toHaveLength(2);
    await edit({
      op: 'create',
      key: 'cg',
      type: 'geo',
      value: '',
      points: [{ member: 'office', longitude: 80.27, latitude: 13.08 }],
    }).expect(200);
    expect((await key('cg').expect(200)).body.type).toBe('zset');
    await edit({ op: 'create', key: 'cg2', type: 'geo', value: '' }).expect(422);
    await edit({
      op: 'create',
      key: 'cp',
      type: 'hyperloglog',
      value: '',
      items: ['u1', 'u2'],
    }).expect(200);
    expect((await key('cp').expect(200)).body.type).toBe('string');
    await edit({ op: 'create', key: 'cj', type: 'json', value: '{oops' }).expect(422);
    await edit({ op: 'create', key: 'cx', type: 'list', value: '', items: [] }).expect(422);
  });

  it('reads and edits every type', async () => {
    // string
    await edit({ op: 'create', key: 's', type: 'string', value: 'v1', ttl: 500 }).expect(200);
    await edit({ op: 'create', key: 's', type: 'string', value: 'v1' }).expect(409);
    await edit({ op: 'setString', key: 's', value: 'v2' }).expect(200);
    const s = (await key('s').expect(200)).body;
    expect(s).toMatchObject({
      type: 'string',
      length: 2,
      value: { type: 'string', value: 'v2', binary: false },
    });
    expect(s.ttl).toBeGreaterThan(400);

    // hash: add, rename a field, delete
    await edit({ op: 'create', key: 'h', type: 'hash', field: 'a', value: '1' }).expect(200);
    await edit({ op: 'hashSet', key: 'h', field: 'b', value: '2' }).expect(200);
    await edit({ op: 'hashSet', key: 'h', field: 'c', value: '1', oldField: 'a' }).expect(200);
    expect((await key('h').expect(200)).body.value.fields).toEqual([
      { field: 'b', value: '2' },
      { field: 'c', value: '1' },
    ]);
    await edit({ op: 'hashDelete', key: 'h', fields: ['b'] }).expect(200);

    // list: push both ends, set, remove the exact item (not the first equal one)
    await edit({ op: 'create', key: 'l', type: 'list', value: 'x' }).expect(200);
    await edit({ op: 'listPush', key: 'l', value: 'y' }).expect(200);
    await edit({ op: 'listPush', key: 'l', value: 'x', end: 'tail' }).expect(200);
    await edit({ op: 'listPush', key: 'l', value: 'h', end: 'head' }).expect(200);
    await edit({ op: 'listRemove', key: 'l', index: 3, value: 'x' }).expect(200);
    await edit({ op: 'listSet', key: 'l', index: 0, value: 'H' }).expect(200);
    expect((await key('l').expect(200)).body.value.items).toEqual(['H', 'x', 'y']);
    await edit({ op: 'listRemove', key: 'l', index: 0, value: 'stale' }).expect(409);
    const page = (await key('l', '&offset=1&limit=1').expect(200)).body;
    expect(page).toMatchObject({ length: 3, offset: 1, value: { items: ['x'] } });

    // set and sorted set
    await edit({ op: 'create', key: 'st', type: 'set', value: 'a' }).expect(200);
    await edit({ op: 'setAdd', key: 'st', members: ['b', 'c'] }).expect(200);
    await edit({ op: 'setRemove', key: 'st', members: ['a'] }).expect(200);
    expect((await key('st').expect(200)).body.value.members).toEqual(['b', 'c']);
    await edit({ op: 'create', key: 'z', type: 'zset', value: 'tony', score: 3 }).expect(200);
    await edit({ op: 'zsetAdd', key: 'z', member: 'peter', score: 1 }).expect(200);
    await edit({ op: 'zsetAdd', key: 'z', member: 'pepper', score: 2, oldMember: 'tony' }).expect(
      200,
    );
    expect((await key('z').expect(200)).body.value.members).toEqual([
      { member: 'peter', score: 1 },
      { member: 'pepper', score: 2 },
    ]);

    // stream
    await edit({ op: 'create', key: 'ev', type: 'stream', field: 'type', value: 'login' }).expect(
      200,
    );
    await edit({ op: 'streamAdd', key: 'ev', fields: { type: 'deploy', by: 'tony' } }).expect(200);
    const ev = (await key('ev').expect(200)).body;
    expect(ev.length).toBe(2);
    expect(ev.value.entries[0].fields).toEqual({ type: 'deploy', by: 'tony' });
    await edit({ op: 'streamDelete', key: 'ev', ids: [ev.value.entries[0].id] }).expect(200);

    // rename, expire, persist, delete
    await edit({ op: 'rename', key: 's', newKey: 'h' }).expect(409);
    await edit({ op: 'rename', key: 's', newKey: 's2' }).expect(200);
    await edit({ op: 'expire', key: 's2', ttl: null }).expect(200);
    expect((await key('s2').expect(200)).body.ttl).toBe(-1);
    await edit({ op: 'delete', keys: ['s2', 'h'] }).expect(200);
    await key('s2').expect(404);
  });

  it('shows binary strings escaped and read-only', async () => {
    await run('SET bin "\\x00\\xff\\x01"').expect(200);
    expect((await key('bin').expect(200)).body.value).toEqual({
      type: 'string',
      value: '\\x00\\xff\\x01',
      binary: true,
    });
  });

  it('reports server info, databases and the slow log', async () => {
    await run('SET a 1').expect(200);
    const info = (await api().get(`/api/homer/connections/${id}/info`).expect(200)).body;
    expect(info.sections.server.redis_version).toBeTruthy();
    expect(info.sections.memory.used_memory).toBeTruthy();
    expect(info.databases.count).toBeGreaterThanOrEqual(16);
    expect(info.databases.databases.find((d: { index: number }) => d.index === DB).keys).toBe(1);
    expect(
      Array.isArray((await api().get(`/api/homer/connections/${id}/slowlog`).expect(200)).body),
    ).toBe(true);
  });

  it('refuses every write on a read-only connection', async () => {
    const { body } = await api()
      .post('/api/homer/connections')
      .send({ name: 'RO redis', ...redis, db: DB, readOnly: true })
      .expect(201);
    await api()
      .post(`/api/homer/connections/${body.id}/command`)
      .send({ db: DB, command: 'SET a 1' })
      .expect(403);
    await api()
      .post(`/api/homer/connections/${body.id}/edit`)
      .send({ db: DB, op: 'delete', keys: ['a'] })
      .expect(403);
    await api()
      .post(`/api/homer/connections/${body.id}/command`)
      .send({ db: DB, command: 'DBSIZE' })
      .expect(200);
  });
});
