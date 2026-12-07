import fs from 'node:fs';
import path from 'node:path';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { fridayBlameSchema, fridayRevisionFileSchema, gitRepoSchema } from '@jarvis/shared';
import { createTestApp, type TestApp } from '../test/test-app.js';
import { isolateGit, seededRepo, write } from '../test/git-fixture.js';
import { parseBlamePorcelain } from './friday-git.js';

describe('parseBlamePorcelain', () => {
  it('reuses commit fields for later lines and marks uncommitted lines', () => {
    const a = 'a'.repeat(40);
    const z = '0'.repeat(40);
    const out = [
      `${a} 1 1 2`,
      'author Tony',
      'author-time 1700000000',
      'summary First',
      'filename f.txt',
      '\tone',
      `${a} 2 2`,
      '\ttwo',
      `${z} 3 3 1`,
      'author Not Committed Yet',
      'author-time 1800000000',
      'summary Version of f.txt from f.txt',
      '\tthree',
      '',
    ].join('\n');
    expect(parseBlamePorcelain(out)).toEqual([
      { hash: a, author: 'Tony', time: 1700000000, summary: 'First' },
      { hash: a, author: 'Tony', time: 1700000000, summary: 'First' },
      { hash: null, author: 'You', time: 1800000000, summary: 'Not committed yet' },
    ]);
  });
});

let restore: () => void;
beforeAll(() => {
  restore = isolateGit();
});
afterAll(() => restore());

let ctx: TestApp;
let dir: string;
beforeEach(() => {
  ctx = createTestApp();
  dir = seededRepo();
});
afterEach(async () => {
  await ctx.cleanup();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('/api/friday', () => {
  it('reads a file at HEAD and at a commit, and blames it', async () => {
    const { body: repo } = await request(ctx.app).post('/api/git/repos').send({ path: dir });
    const id = gitRepoSchema.parse(repo).id;
    const file = fs.readdirSync(dir).find((f) => fs.statSync(path.join(dir, f)).isFile())!;
    const head = fs.readFileSync(path.join(dir, file), 'utf8');
    write(dir, file, `${head}changed\n`);

    const show = await request(ctx.app)
      .get(`/api/friday/${id}/show`)
      .query({ path: file })
      .expect(200);
    expect(fridayRevisionFileSchema.parse(show.body)).toMatchObject({ content: head, rev: 'HEAD' });

    const missing = await request(ctx.app)
      .get(`/api/friday/${id}/show`)
      .query({ path: 'nope.txt' })
      .expect(200);
    expect(missing.body.content).toBeNull();

    const blame = fridayBlameSchema.parse(
      (await request(ctx.app).get(`/api/friday/${id}/blame`).query({ path: file }).expect(200))
        .body,
    );
    const lines = `${head}changed\n`.split('\n').length - 1;
    expect(blame.lines).toHaveLength(lines);
    expect(blame.lines.at(-1)).toMatchObject({ hash: null, summary: 'Not committed yet' });
    expect(blame.lines[0]!.hash).toMatch(/^[0-9a-f]{40}$/);
  });

  it('rejects an option-like revision', async () => {
    const { body: repo } = await request(ctx.app).post('/api/git/repos').send({ path: dir });
    const id = gitRepoSchema.parse(repo).id;
    await request(ctx.app)
      .get(`/api/friday/${id}/show`)
      .query({ path: 'a', rev: '--output=x' })
      .expect(422);
  });
});
