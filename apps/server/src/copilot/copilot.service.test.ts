import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { silentLogger } from '../lib/logger.js';
import { isolateGit, seededRepo } from '../test/git-fixture.js';
import { createTestApp, type TestApp } from '../test/test-app.js';
import { CopilotService } from './copilot.service.js';
import { LspClient } from './lsp-client.js';

const FAKE = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '../test/fake-copilot-server.mjs',
);

let restore: () => void;
beforeAll(() => {
  restore = isolateGit();
});
afterAll(() => restore());

let ctx: TestApp;
let copilot: CopilotService;
let repoDir: string;
let repoId: string;
let dataDir: string;

function service(signedIn: boolean) {
  return new CopilotService({
    enabled: true,
    dataDir,
    git: ctx.services.gitService,
    logger: silentLogger,
    spawnServer: () =>
      new LspClient(
        process.execPath,
        [FAKE],
        { ...process.env, FAKE_COPILOT_SIGNED_IN: signedIn ? '1' : '0' },
        dataDir,
      ),
  });
}

beforeEach(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stark-copilot-'));
  ctx = createTestApp();
  repoDir = seededRepo();
  repoId = (await ctx.services.gitService.addRepo({ path: repoDir })).id;
});
afterEach(async () => {
  copilot?.stop();
  await ctx.cleanup();
  fs.rmSync(repoDir, { recursive: true, force: true });
  fs.rmSync(dataDir, { recursive: true, force: true });
});

const input = (text: string, line: number, character: number) => ({
  root: repoDir,
  path: 'src/app.ts',
  text,
  version: 1,
  position: { line, character },
  tabSize: 2,
  insertSpaces: true,
  invoked: false,
});

describe('Copilot', () => {
  it('signs in with a device code, then completes', async () => {
    copilot = service(false);
    expect((await copilot.check()).auth).toBe('NotSignedIn');
    // Not signed in: no suggestions, and no error.
    expect(await copilot.complete(input('x', 0, 1))).toEqual({ items: [] });

    const started = await copilot.startSignIn();
    expect(started.signIn).toEqual({
      userCode: 'ABCD-1234',
      verificationUri: 'https://github.com/login/device',
    });
    for (let i = 0; i < 50 && copilot.status().auth !== 'OK'; i++) {
      await new Promise((r) => setTimeout(r, 20));
    }
    expect(copilot.status()).toMatchObject({ auth: 'OK', user: 'tony', signIn: null });

    const result = await copilot.complete(input('function f() {\n  ', 1, 2));
    expect(result.items[0]).toMatchObject({ insertText: '  return 42;', uuid: 'uuid-1' });
    await copilot.event('uuid-1', 'accepted');

    expect((await copilot.signOut()).auth).toBe('NotSignedIn');
  });

  it('is offered over HTTP with paths kept inside the repository', async () => {
    copilot = service(true);
    const app = createTestApp({ copilotService: copilot });
    try {
      const repo = (await app.services.gitService.addRepo({ path: repoDir })).id;
      const status = await request(app.app).get('/api/copilot?check=1').expect(200);
      expect(status.body).toMatchObject({ available: true, installed: true, auth: 'OK' });
      const body = {
        repoId: repo,
        path: 'a.ts',
        text: 'let x = ',
        version: 1,
        position: { line: 0, character: 8 },
      };
      const ok = await request(app.app).post('/api/copilot/complete').send(body).expect(200);
      expect(ok.body.items[0].insertText).toBe('let x = return 42;');
      await request(app.app)
        .post('/api/copilot/complete')
        .send({ ...body, path: '../etc/passwd' })
        .expect(400);
    } finally {
      await app.cleanup();
    }
    void repoId;
  });

  it('is unavailable without the service', async () => {
    const res = await request(ctx.app).get('/api/copilot').expect(200);
    expect(res.body).toMatchObject({ available: false, installed: false });
    await request(ctx.app).post('/api/copilot/install').expect(403);
  });
});
