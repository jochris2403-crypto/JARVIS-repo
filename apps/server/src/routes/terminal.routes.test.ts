import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import {
  gitRepoSchema,
  terminalInfoSchema,
  terminalSessionSchema,
  type TerminalServerMessage,
} from '@jarvis/shared';
import { loadConfig } from '../config/env.js';
import { silentLogger } from '../lib/logger.js';
import {
  shellEnv,
  TerminalService,
  type Pty,
  type PtyModule,
} from '../services/terminal.service.js';
import { isolateGit, seededRepo } from '../test/git-fixture.js';
import { createTestApp, type TestApp } from '../test/test-app.js';
import { attachTerminalSockets, upgradeRefusal } from '../terminal/terminal-socket.js';

/** A pretend shell: echoes input, lets the test set the foreground process. */
class FakePty implements Pty {
  pid = 4242;
  process = 'zsh';
  written: string[] = [];
  size = { cols: 0, rows: 0 };
  killed = false;
  private data = new Set<(d: string) => void>();
  private exit = new Set<(e: { exitCode: number }) => void>();
  constructor(
    readonly cwd: string,
    readonly env: Record<string, string>,
  ) {}
  onData(l: (d: string) => void) {
    this.data.add(l);
    return { dispose: () => this.data.delete(l) };
  }
  onExit(l: (e: { exitCode: number }) => void) {
    this.exit.add(l);
    return { dispose: () => this.exit.delete(l) };
  }
  emit(d: string) {
    for (const l of this.data) l(d);
  }
  write(d: string) {
    this.written.push(d);
    this.emit(d);
  }
  resize(cols: number, rows: number) {
    this.size = { cols, rows };
  }
  kill() {
    this.killed = true;
    for (const l of this.exit) l({ exitCode: 0 });
  }
}

let restore: () => void;
beforeAll(() => {
  restore = isolateGit();
});
afterAll(() => restore());

let ctx: TestApp;
let terminal: TerminalService;
let ptys: FakePty[];
let now: number;
let repoDir: string;

const fakeModule: PtyModule = {
  spawn: (_file, _args, options) => {
    const pty = new FakePty(options.cwd, options.env);
    ptys.push(pty);
    return pty;
  },
};

beforeEach(() => {
  ptys = [];
  now = 1_000;
  terminal = new TerminalService({
    enabled: true,
    loadPty: () => fakeModule,
    shell: '/bin/zsh',
    maxSessions: 2,
    replayChars: 50,
    pollMs: 5,
    now: () => now,
  });
  ctx = createTestApp({ terminalService: terminal });
  repoDir = seededRepo();
});
afterEach(async () => {
  terminal.shutdown();
  await ctx.cleanup();
  fs.rmSync(repoDir, { recursive: true, force: true });
});

async function addRepo(): Promise<string> {
  const { body } = await request(ctx.app)
    .post('/api/git/repos')
    .send({ path: repoDir })
    .expect(201);
  return gitRepoSchema.parse(body).id;
}

async function openSession(repoId: string) {
  const { body } = await request(ctx.app)
    .post('/api/terminal/sessions')
    .send({ repoId, cols: 100, rows: 30 })
    .expect(201);
  return terminalSessionSchema.parse(body);
}

describe('terminal routes', () => {
  it('reports availability and opens a shell in the repository, without JARVIS secrets', async () => {
    process.env.JARVIS_AUTH_PASSWORD = 'should-not-leak';
    try {
      const info = terminalInfoSchema.parse((await request(ctx.app).get('/api/terminal')).body);
      expect(info).toMatchObject({ available: true, shell: '/bin/zsh', sessions: [] });
      const session = await openSession(await addRepo());
      expect(session).toMatchObject({ cwd: repoDir, busy: false, exitCode: null });
      expect(ptys[0]!.cwd).toBe(repoDir);
      expect(ptys[0]!.env.JARVIS_AUTH_PASSWORD).toBeUndefined();
      expect(ptys[0]!.env.TERM).toBe('xterm-256color');
      const after = terminalInfoSchema.parse((await request(ctx.app).get('/api/terminal')).body);
      expect(after.sessions.map((s) => s.id)).toEqual([session.id]);
    } finally {
      delete process.env.JARVIS_AUTH_PASSWORD;
    }
  });

  it('refuses unknown repositories, foreign worktrees and too many sessions', async () => {
    await request(ctx.app)
      .post('/api/terminal/sessions')
      .send({ repoId: '00000000-0000-4000-8000-000000000000' })
      .expect(404);
    const repoId = await addRepo();
    await request(ctx.app)
      .post('/api/terminal/sessions')
      .send({ repoId, worktree: '/etc' })
      .expect(404);
    await openSession(repoId);
    await openSession(repoId);
    const { body } = await request(ctx.app)
      .post('/api/terminal/sessions')
      .send({ repoId })
      .expect(409);
    expect(body.error.message).toMatch(/At most 2/);
  });

  it('closes a session', async () => {
    const session = await openSession(await addRepo());
    await request(ctx.app).delete(`/api/terminal/sessions/${session.id}`).expect(204);
    expect(ptys[0]!.killed).toBe(true);
    await request(ctx.app).delete(`/api/terminal/sessions/${session.id}`).expect(404);
  });

  it('says why the terminal is off', async () => {
    const off = new TerminalService({ enabled: false, reason: 'Exposed.' });
    const app = createTestApp({ terminalService: off });
    try {
      const { body } = await request(app.app).get('/api/terminal').expect(200);
      expect(body).toMatchObject({ available: false, reason: 'Exposed.' });
      const missing = new TerminalService({ enabled: true, loadPty: () => null });
      expect(missing.info()).toMatchObject({ available: false, reason: /node-pty/ });
    } finally {
      await app.cleanup();
    }
  });
});

describe('terminal sessions', () => {
  it('replays capped output to a late listener and reports busy commands with their duration', async () => {
    const session = terminal.create({ repoId: 'r', cwd: repoDir, cols: 80, rows: 24 });
    const pty = ptys[0]!;
    pty.emit('x'.repeat(40) + '\n');
    pty.emit('hello world\n');
    const frames: TerminalServerMessage[] = [];
    const detach = terminal.attach(session.id, { send: (m) => frames.push(m), close: () => {} });
    const replay = frames.find((f) => f.t === 'replay');
    expect(replay && replay.t === 'replay' && replay.d.length).toBeLessThanOrEqual(50);
    expect(replay && replay.t === 'replay' && replay.d.endsWith('hello world\n')).toBe(true);

    pty.process = 'npm';
    await new Promise((r) => setTimeout(r, 20));
    now += 4_200;
    pty.process = 'zsh';
    await new Promise((r) => setTimeout(r, 20));
    expect(frames).toContainEqual({ t: 'state', process: 'npm', busy: true });
    expect(frames).toContainEqual({ t: 'done', process: 'npm', ms: 4_200 });
    detach();
  });
});

describe('terminal socket', () => {
  const origin = 'http://localhost:5173';

  it('only upgrades same-host requests from an allowed Origin', () => {
    const deps = { allowedOrigins: [origin] };
    const ok = { headers: { host: 'localhost:4310', origin } };
    expect(upgradeRefusal(ok, deps)).toBeNull();
    expect(upgradeRefusal({ headers: { host: 'localhost:4310' } }, deps)?.status).toBe(403);
    expect(
      upgradeRefusal({ headers: { host: 'localhost:4310', origin: 'https://evil.test' } }, deps)
        ?.status,
    ).toBe(403);
    expect(upgradeRefusal({ headers: { host: 'evil.test', origin } }, deps)?.status).toBe(403);
  });

  it('streams a session over a real WebSocket and accepts input and resizes', async () => {
    const session = await openSession(await addRepo());
    ptys[0]!.emit('welcome\n');
    const server = http.createServer(ctx.app);
    attachTerminalSockets(server, {
      terminal,
      allowedOrigins: [origin],
      logger: silentLogger,
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const { port } = server.address() as AddressInfo;
    const url = `ws://localhost:${port}/api/terminal/sessions/${session.id}/socket`;
    try {
      // No Origin: refused.
      const refused = await new Promise<number>((resolve) => {
        const ws = new WebSocket(url);
        ws.on('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0));
        ws.on('open', () => resolve(101));
      });
      expect(refused).toBe(403);

      const ws = new WebSocket(url, { origin });
      const frames: TerminalServerMessage[] = [];
      ws.on('message', (raw) => frames.push(JSON.parse(String(raw)) as TerminalServerMessage));
      await new Promise((r) => ws.on('open', r));
      ws.send(JSON.stringify({ t: 'in', d: 'ls\r' }));
      ws.send(JSON.stringify({ t: 'resize', cols: 120, rows: 40 }));
      ws.send('not json');
      await new Promise((r) => setTimeout(r, 50));
      expect(frames[0]).toEqual({ t: 'replay', d: 'welcome\n', cols: 100, rows: 30 });
      expect(ptys[0]!.written).toEqual(['ls\r']);
      expect(ptys[0]!.size).toEqual({ cols: 120, rows: 40 });
      expect(frames).toContainEqual({ t: 'out', d: 'ls\r' });
      ws.close();
    } finally {
      await new Promise((r) => server.close(r));
    }
  });
});

describe('terminal configuration', () => {
  it('is on locally, off when exposed unless turned on, and can be turned off', () => {
    expect(loadConfig({}).terminal.enabled).toBe(true);
    const exposed = { JARVIS_HOST: '0.0.0.0', JARVIS_AUTH_PASSWORD: 'long-enough-pw' };
    expect(loadConfig(exposed).terminal).toMatchObject({
      enabled: false,
      reason: /other machines/,
    });
    expect(loadConfig({ ...exposed, JARVIS_TERMINAL: 'on' }).terminal.enabled).toBe(true);
    expect(loadConfig({ JARVIS_TERMINAL: 'off' }).terminal.enabled).toBe(false);
  });
});

describe('shell environment', () => {
  it("drops what JARVIS and npm add, keeps the user's own settings", () => {
    const sep = process.platform === 'win32' ? ';' : ':';
    const env = shellEnv({
      HOME: '/home/tony',
      JARVIS_AUTH_PASSWORD: 'secret',
      npm_lifecycle_event: 'dev',
      npm_config_editor: 'vi',
      EDITOR: process.platform === 'win32' ? 'notepad.exe' : 'vi',
      VISUAL: 'code --wait',
      CLAUDECODE: '1',
      CLAUDE_CODE_MESSAGING_TOKEN: 'secret',
      PATH: ['/app/node_modules/.bin', '/usr/local/bin', '/usr/bin'].join(sep),
    });
    expect(env.HOME).toBe('/home/tony');
    expect(env.JARVIS_AUTH_PASSWORD).toBeUndefined();
    expect(env.npm_lifecycle_event).toBeUndefined();
    // npm's default editor would put zsh in vi mode.
    expect(env.EDITOR).toBeUndefined();
    expect(env.VISUAL).toBe('code --wait');
    expect(env.CLAUDECODE).toBeUndefined();
    expect(env.CLAUDE_CODE_MESSAGING_TOKEN).toBeUndefined();
    expect(env.PATH).toBe(['/usr/local/bin', '/usr/bin'].join(sep));
    expect(env.TERM).toBe('xterm-256color');
    // Outside npm the editor is the user's choice.
    expect(shellEnv({ EDITOR: 'vi' }).EDITOR).toBe('vi');
  });
});
