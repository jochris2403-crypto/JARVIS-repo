import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test/test-app.js';

let ctx: TestApp;
let target: http.Server;
let base = '';
/** What the target server last received. */
let seen: { method?: string; url?: string; headers: http.IncomingHttpHeaders; body: string } = {
  headers: {},
  body: '',
};

beforeAll(async () => {
  ctx = createTestApp();
  target = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      seen = {
        method: req.method,
        url: req.url,
        headers: req.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      };
      if (req.url?.startsWith('/slow')) {
        const t = setTimeout(() => res.end('late'), 5000);
        res.on('close', () => clearTimeout(t));
        return;
      }
      if (req.url === '/redirect') {
        res.writeHead(302, { Location: '/json' });
        res.end();
        return;
      }
      if (req.url === '/png') {
        res.writeHead(200, { 'Content-Type': 'image/png' });
        res.end(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3]));
        return;
      }
      res.writeHead(201, {
        'Content-Type': 'application/json; charset=utf-8',
        'X-Test': 'yes',
        'Set-Cookie': ['a=1', 'b=2'],
      });
      res.end(JSON.stringify({ ok: true, path: req.url }));
    });
  });
  await new Promise<void>((resolve) => target.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(target.address() as AddressInfo).port}`;
});
afterAll(async () => {
  target.closeAllConnections();
  await new Promise((resolve) => target.close(resolve));
  await ctx.cleanup();
});

const api = () => request(ctx.app);
const draft = (over: Record<string, unknown> = {}) => ({
  name: 'Test',
  method: 'GET',
  url: `${base}/json`,
  ...over,
});

describe('K.A.R.E.N. sending', () => {
  it('sends a request with headers, auth and a JSON body, and reads the response', async () => {
    const { body } = await api()
      .post('/api/karen/send')
      .send({
        requestId: 'r1',
        request: draft({
          method: 'POST',
          url: `${base}/json?x=1`,
          headers: [
            { id: 'h1', key: 'X-One', value: 'on', enabled: true },
            { id: 'h2', key: 'X-Off', value: 'off', enabled: false },
          ],
          auth: { type: 'bearer', token: 'tok', prefix: 'Bearer' },
          body: { mode: 'json', text: '{"a":1}' },
        }),
      })
      .expect(200);
    expect(body.error).toBeNull();
    expect(body.response).toMatchObject({ status: 201, encoding: 'text', redirected: false });
    expect(JSON.parse(body.response.body)).toEqual({ ok: true, path: '/json?x=1' });
    expect(body.response.headers).toContainEqual(['x-test', 'yes']);
    expect(body.response.headers.filter(([k]: [string]) => k === 'set-cookie')).toHaveLength(2);
    expect(seen.method).toBe('POST');
    expect(seen.headers['x-one']).toBe('on');
    expect(seen.headers['x-off']).toBeUndefined();
    expect(seen.headers.authorization).toBe('Bearer tok');
    expect(seen.headers['content-type']).toBe('application/json');
    expect(seen.body).toBe('{"a":1}');
    // The STARK session cookie never goes out.
    expect(seen.headers.cookie).toBeUndefined();
    expect(body.historyId).toEqual(expect.any(String));
  });

  it('substitutes environment and global variables, masking secrets in what it returns', async () => {
    await api()
      .put('/api/karen/environments/globals')
      .send({ name: 'Globals', variables: [{ id: 'g1', key: 'base', value: base }] })
      .expect(200);
    const env = await api()
      .post('/api/karen/environments')
      .send({
        name: 'Dev',
        variables: [
          { id: 'v1', key: 'token', value: 's3cret-token', secret: true },
          { id: 'v2', key: 'user', value: 'tony' },
        ],
      })
      .expect(201);
    expect(JSON.stringify(env.body)).not.toContain('s3cret-token');
    const file = fs.readFileSync(path.join(ctx.dataDir, 'karen.json'), 'utf8');
    expect(file).not.toContain('s3cret-token');

    const { body } = await api()
      .post('/api/karen/send')
      .send({
        requestId: 'r2',
        environmentId: env.body.id,
        request: draft({
          url: '{{base}}/json?u={{user}}',
          auth: { type: 'apikey', key: 'X-Key', value: '{{token}}', in: 'header' },
        }),
      })
      .expect(200);
    expect(body.error).toBeNull();
    expect(seen.url).toBe('/json?u=tony');
    expect(seen.headers['x-key']).toBe('s3cret-token');
    expect(JSON.stringify(body)).not.toContain('s3cret-token');

    // Keeping a secret by sending null back.
    await api()
      .put(`/api/karen/environments/${env.body.id}`)
      .send({
        name: 'Dev',
        variables: [{ id: 'v1', key: 'token', value: null, secret: true }],
      })
      .expect(200);
    const resolved = await api()
      .post('/api/karen/resolve')
      .send({
        environmentId: env.body.id,
        request: draft({ url: '{{base}}/{{token}}' }),
        reveal: true,
      })
      .expect(200);
    expect(resolved.body.url).toBe(`${base}/s3cret-token`);
    const masked = await api()
      .post('/api/karen/resolve')
      .send({ environmentId: env.body.id, request: draft({ url: '{{base}}/{{token}}' }) })
      .expect(200);
    expect(masked.body.url).not.toContain('s3cret-token');
  });

  it('reports undefined variables, bad URLs, refused connections and timeouts readably', async () => {
    const undef = await api()
      .post('/api/karen/send')
      .send({ requestId: 'r3', request: draft({ url: '{{nope}}/x' }) })
      .expect(200);
    expect(undef.body.error).toMatchObject({ code: 'INVALID_REQUEST' });
    expect(undef.body.error.message).toContain('{{nope}}');

    const ftp = await api()
      .post('/api/karen/send')
      .send({ requestId: 'r4', request: draft({ url: 'ftp://example.com' }) })
      .expect(200);
    expect(ftp.body.error.code).toBe('INVALID_URL');

    const refused = await api()
      .post('/api/karen/send')
      .send({ requestId: 'r5', request: draft({ url: 'http://127.0.0.1:59999/' }) })
      .expect(200);
    expect(refused.body.error.code).toBe('REFUSED');
    const blocked = await api()
      .post('/api/karen/send')
      .send({ requestId: 'r5b', request: draft({ url: 'http://127.0.0.1:1/' }) })
      .expect(200);
    expect(blocked.body.error.message).toMatch(/blocked ports/);

    const slow = await api()
      .post('/api/karen/send')
      .send({
        requestId: 'r6',
        request: draft({
          url: `${base}/slow`,
          settings: { timeoutMs: 200, followRedirects: true },
        }),
      })
      .expect(200);
    expect(slow.body.error.code).toBe('TIMEOUT');
  });

  it('cancels a running request', async () => {
    const pending = api()
      .post('/api/karen/send')
      .send({ requestId: 'cancel-me', request: draft({ url: `${base}/slow` }) })
      .then((r) => r);
    await new Promise((r) => setTimeout(r, 150));
    const cancel = await api().post('/api/karen/send/cancel-me/cancel').expect(200);
    expect(cancel.body.cancelled).toBe(true);
    const res = await pending;
    expect(res.body.error.code).toBe('CANCELLED');
  });

  it('follows or reports redirects, and returns binary bodies as base64', async () => {
    const followed = await api()
      .post('/api/karen/send')
      .send({ requestId: 'r7', request: draft({ url: `${base}/redirect` }) })
      .expect(200);
    expect(followed.body.response).toMatchObject({ status: 201, redirected: true });
    const manual = await api()
      .post('/api/karen/send')
      .send({
        requestId: 'r8',
        request: draft({
          url: `${base}/redirect`,
          settings: { timeoutMs: 5000, followRedirects: false },
        }),
      })
      .expect(200);
    expect(manual.body.response.status).toBe(302);
    const png = await api()
      .post('/api/karen/send')
      .send({ requestId: 'r9', request: draft({ url: `${base}/png` }) })
      .expect(200);
    expect(png.body.response).toMatchObject({ encoding: 'base64', size: 8 });
    expect(Buffer.from(png.body.response.body, 'base64')[0]).toBe(0x89);
  });

  it('sends url-encoded and multipart forms', async () => {
    await api()
      .post('/api/karen/send')
      .send({
        requestId: 'f1',
        request: draft({
          method: 'PUT',
          body: { mode: 'urlencoded', fields: [{ id: 'a', key: 'name', value: 'Tony Stark' }] },
        }),
      })
      .expect(200);
    expect(seen.headers['content-type']).toBe('application/x-www-form-urlencoded');
    expect(seen.body).toBe('name=Tony+Stark');
    await api()
      .post('/api/karen/send')
      .send({
        requestId: 'f2',
        request: draft({
          method: 'POST',
          body: { mode: 'form', fields: [{ id: 'a', key: 'suit', value: 'Mark 42' }] },
        }),
      })
      .expect(200);
    expect(seen.headers['content-type']).toMatch(/^multipart\/form-data; boundary=/);
    expect(seen.body).toContain('Mark 42');
  });
});

describe('K.A.R.E.N. collections and history', () => {
  it('saves, renames, duplicates and deletes requests in collections', async () => {
    const col = await api().post('/api/karen/collections').send({ name: 'Stark API' }).expect(201);
    const saved = await api()
      .post('/api/karen/requests')
      .send({
        collectionId: col.body.id,
        name: 'List suits',
        request: draft({ auth: { type: 'basic', username: 'tony', password: 'pepper' } }),
      })
      .expect(201);
    expect(saved.body.request.auth).toMatchObject({ type: 'basic', username: 'tony' });
    // Saved requests are encrypted at rest (they may hold credentials).
    expect(fs.readFileSync(path.join(ctx.dataDir, 'karen.json'), 'utf8')).not.toContain('pepper');

    await api().put(`/api/karen/requests/${saved.body.id}`).send({ name: 'All suits' }).expect(200);
    const dup = await api().post(`/api/karen/requests/${saved.body.id}/duplicate`).expect(201);
    expect(dup.body.name).toBe('All suits copy');
    const list = await api().get('/api/karen/collections').expect(200);
    expect(list.body.requests.map((r: { name: string }) => r.name).sort()).toEqual([
      'All suits',
      'All suits copy',
    ]);
    await api().delete(`/api/karen/collections/${col.body.id}`).expect(200);
    expect((await api().get('/api/karen/collections')).body.requests).toEqual([]);
  });

  it('records history, opens an entry, and clears it', async () => {
    const list = await api().get('/api/karen/history').expect(200);
    expect(list.body.length).toBeGreaterThan(0);
    const first = list.body[0];
    expect(first).toMatchObject({ method: expect.any(String), url: expect.any(String) });
    const entry = await api().get(`/api/karen/history/${first.id}`).expect(200);
    expect(entry.body.request).toBeDefined();
    expect(fs.readFileSync(path.join(ctx.dataDir, 'karen-history.json'), 'utf8')).not.toContain(
      's3cret-token',
    );
    await api().delete(`/api/karen/history/${first.id}`).expect(200);
    await api().delete('/api/karen/history').expect(200);
    expect((await api().get('/api/karen/history')).body).toEqual([]);
  });
});
