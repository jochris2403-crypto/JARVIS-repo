import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import type { ChatChange, ChatEvent, ChatServerMessage } from '@jarvis/shared';
import { silentLogger } from '../lib/logger.js';
import { git, isolateGit, seededRepo } from '../test/git-fixture.js';
import { createTestApp, type TestApp } from '../test/test-app.js';
import { createUpgradeRouter } from '../terminal/terminal-socket.js';
import { ChangeTracker, hunksOf, keepHunk, undoHunk } from './change-tracker.js';
import { attachChatSocket } from './chat-socket.js';
import { buildPrompt, ChatService, promptFor, type Conversation } from './chat.service.js';
import { AgentLocator } from './cli-agents.js';

const FAKE = fileURLToPath(new URL('../test/fake-agent-cli.mjs', import.meta.url));
const ORIGIN = 'http://localhost:5173';

let restore: () => void;
beforeAll(() => {
  restore = isolateGit();
});
afterAll(() => restore());

const tmp = (prefix: string) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));

async function until(check: () => boolean, ms = 8000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 10));
  }
}

describe('one change at a time', () => {
  const before = 'one\ntwo\nthree\nfour\n';
  const after = 'ONE\ntwo\nthree\nfour\nfive\n';

  it('splits a file into separate changes, kept or undone one by one', async () => {
    const hunks = await hunksOf(before, after);
    expect(hunks).toHaveLength(2);
    expect(hunks[0]).toMatchObject({ removed: ['one'], added: ['ONE'] });
    expect(hunks[1]).toMatchObject({ oldLines: 0, removed: [], added: ['five'] });
    // Keep the first: the original takes it over; only the second is left to review.
    const kept = keepHunk(before, after, hunks[0]!);
    expect(kept).toBe('ONE\ntwo\nthree\nfour\n');
    expect(await hunksOf(kept, after)).toHaveLength(1);
    // Undo the second: the file loses it, the first stays.
    expect(undoHunk(before, after, hunks[1]!)).toBe('ONE\ntwo\nthree\nfour\n');
    expect(undoHunk(before, after, hunks[0]!)).toBe('one\ntwo\nthree\nfour\nfive\n');
  });

  it('keeps line endings and a missing last newline exactly', async () => {
    const b = 'a\r\nb\r\nc';
    const a = 'a\r\nB\r\nc';
    const [h] = await hunksOf(b, a);
    expect(undoHunk(b, a, h!)).toBe(b);
    expect(keepHunk(b, a, h!)).toBe(a);
  });
});

describe('the change tracker', () => {
  let dirs: string[] = [];
  const trashed: string[] = [];
  afterEach(() => {
    for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
    dirs = [];
    trashed.length = 0;
  });
  const tracker = (cwd: string) => {
    const dir = tmp('stark-snap-');
    dirs.push(dir);
    return new ChangeTracker(cwd, { dir, trash: (f) => (trashed.push(f), fs.rmSync(f)) });
  };

  it('in a repository: only what changed after begin, and the real index untouched', async () => {
    const repo = seededRepo();
    dirs.push(repo);
    fs.writeFileSync(path.join(repo, 'mine.txt'), 'my own work\n');
    git(repo, 'add', 'mine.txt');
    const t = tracker(repo);
    await t.begin();
    const readme = path.join(repo, 'README.md');
    const text = fs.readFileSync(readme, 'utf8');
    fs.writeFileSync(readme, `${text.replace('line 2', 'LINE 2')}tail\n`);
    fs.writeFileSync(path.join(repo, 'new.txt'), 'brand new\n');
    await t.capture();
    const changes = await t.changes();
    expect(changes.map((c) => [c.path, c.status])).toEqual([
      ['new.txt', 'added'],
      ['README.md', 'modified'],
    ]);
    expect(changes[1]!.hunks).toHaveLength(2);
    // The user's staging is as it was.
    expect(git(repo, 'diff', '--cached', '--name-only').trim()).toBe('mine.txt');

    const [first, second] = changes[1]!.hunks;
    await t.resolve('undo', 'README.md', first!.id);
    expect(fs.readFileSync(readme, 'utf8')).toBe(`${text}tail\n`);
    await t.resolve('keep', 'README.md', second!.id);
    await t.resolve('undo', 'new.txt', null);
    expect(trashed).toEqual([path.join(repo, 'new.txt')]);
    expect(await t.changes()).toEqual([]);
    // A change that is gone is refused, not guessed.
    await expect(t.resolve('undo', 'README.md', first!.id)).rejects.toThrow(/no change/);
    t.dispose();
  });

  it('in a plain folder: its files and a repository inside it, nothing written to either', async () => {
    const folder = tmp('stark-plain-');
    dirs.push(folder);
    fs.writeFileSync(path.join(folder, 'notes.txt'), 'note\n');
    const inner = path.join(folder, 'apps', 'svc');
    fs.mkdirSync(inner, { recursive: true });
    git(inner, 'init', '-q', '-b', 'main');
    fs.writeFileSync(path.join(inner, 'svc.txt'), 'svc\n');
    git(inner, 'add', '.');
    git(inner, '-c', 'user.name=T', '-c', 'user.email=t@e', 'commit', '-q', '-m', 'init');
    const t = tracker(folder);
    await t.begin();
    fs.writeFileSync(path.join(folder, 'notes.txt'), 'note\nmore\n');
    fs.writeFileSync(path.join(inner, 'svc.txt'), 'SVC\n');
    await t.capture();
    const changes = await t.changes();
    expect(changes.map((c) => c.path)).toEqual(['apps/svc/svc.txt', 'notes.txt']);
    expect(fs.existsSync(path.join(folder, '.git'))).toBe(false);
    expect(git(inner, 'diff', '--cached', '--name-only').trim()).toBe('');
    await t.resolve('undo', null, null);
    expect(fs.readFileSync(path.join(inner, 'svc.txt'), 'utf8')).toBe('svc\n');
    expect(fs.readFileSync(path.join(folder, 'notes.txt'), 'utf8')).toBe('note\n');
  });
});

describe('the prompt', () => {
  it('adds the attached files and selections with absolute paths, the code itself', () => {
    const cwd = '/work/app';
    const { prompt, labels } = buildPrompt(
      'Why is this slow?',
      [
        { kind: 'file', path: 'src/a.ts' },
        {
          kind: 'selection',
          path: 'src/b.ts',
          fromLine: 3,
          toLine: 5,
          text: 'x = `y`\n```z```',
          language: 'ts',
        },
        { kind: 'file', path: 'c.txt', content: 'unsaved text' },
      ],
      cwd,
    );
    expect(prompt).toContain('File: /work/app/src/a.ts');
    expect(prompt).toContain(
      'Selection from /work/app/src/b.ts, lines 3-5:\n````ts\nx = `y`\n```z```\n````',
    );
    expect(prompt).toContain('unsaved changes in the editor');
    expect(prompt).toContain('unsaved text');
    expect(labels).toEqual(['src/a.ts', 'src/b.ts:3-5', 'c.txt']);
    expect(() => buildPrompt('x', [{ kind: 'file', path: '../etc/passwd' }], cwd)).toThrow(
      /not a file in this folder/,
    );
  });

  it("adds the repository's CLAUDE.md as text", () => {
    const dir = tmp('stark-md-');
    fs.writeFileSync(path.join(dir, 'CLAUDE.md'), 'Use tabs.');
    expect(promptFor(dir)).toContain('Use tabs.');
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('finding the agent CLIs', () => {
  it('reports install and sign-in, never the account; the API key stays out', async () => {
    const env = {
      PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin`,
      STARK_CHAT_CLAUDE_BIN: FAKE,
      ANTHROPIC_API_KEY: 'sk-ant-x',
    };
    const locator = new AgentLocator({ env });
    const claude = await locator.status('claude');
    expect(claude).toMatchObject({
      installed: true,
      command: FAKE,
      version: '9.9.9 (fake agent)',
      signedIn: true,
      authMethod: 'claude.ai',
    });
    expect(JSON.stringify(claude)).not.toContain('never-shown');
    expect(locator.env().ANTHROPIC_API_KEY).toBeUndefined();
    const out = new AgentLocator({ env: { ...env, FAKE_AGENT_LOGGED_OUT: '1' } });
    expect((await out.status('claude')).signedIn).toBe(false);
    const none = new AgentLocator({ env: { PATH: '/nowhere', STARK_CHAT_COPILOT_BIN: '/nope' } });
    expect((await none.status('copilot')).installed).toBe(false);
  });
});

describe('a conversation with the agent', () => {
  let ctx: TestApp;
  let dataDir: string;
  let repoDir: string;
  let repoId: string;
  let log: string;
  let chat: ChatService;
  const trashed: string[] = [];

  beforeEach(async () => {
    dataDir = tmp('stark-chat-');
    log = path.join(dataDir, 'agent.log');
    ctx = createTestApp();
    repoDir = seededRepo();
    repoId = (await ctx.services.gitService.addRepo({ path: repoDir })).id;
    chat = new ChatService({
      enabled: true,
      dataDir,
      git: ctx.services.gitService,
      logger: silentLogger,
      env: {
        PATH: process.env.PATH,
        HOME: os.homedir(),
        STARK_CHAT_CLAUDE_BIN: FAKE,
        STARK_CHAT_COPILOT_BIN: FAKE,
        FAKE_AGENT_LOG: log,
      },
      trash: (f) => (trashed.push(f), fs.rmSync(f)),
    });
  });
  afterEach(async () => {
    chat.stop();
    await ctx.cleanup();
    fs.rmSync(repoDir, { recursive: true, force: true });
    fs.rmSync(dataDir, { recursive: true, force: true });
    trashed.length = 0;
  });

  const runs = () =>
    fs
      .readFileSync(log, 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as { args: string[] })
      .filter((r) => r.args.includes('-p'));

  function watch(conv: Conversation) {
    const frames: ChatServerMessage[] = [];
    conv.watch((m) => frames.push(m));
    const events = () =>
      frames.flatMap((f) => (f.t === 'event' ? [f.event] : f.t === 'history' ? f.events : []));
    const changes = () =>
      [...frames]
        .reverse()
        .find((f): f is Extract<ChatServerMessage, { t: 'changes' }> => f.t === 'changes')?.files ??
      [];
    return { frames, events, changes };
  }

  const send = (
    id: string,
    text: string,
    extra: Partial<Parameters<ChatService['send']>[1]> = {},
  ) =>
    chat.send(id, {
      target: { repoId, worktree: null },
      agent: 'claude',
      model: 'default',
      text,
      attachments: [],
      allowCommands: false,
      ...extra,
    });

  it('Claude Code: the prompt with its context goes in, edits come back for review', async () => {
    const id = crypto.randomUUID();
    const conv = await send(id, 'EDIT README.md\nRUN npm publish', {
      attachments: [
        { kind: 'selection', path: 'README.md', fromLine: 2, toLine: 2, text: 'line 2' },
      ],
    });
    const w = watch(conv);
    await until(() => w.events().some((e) => e.kind === 'done'));
    await until(() => w.changes().length > 0);
    const text = w
      .events()
      .filter((e) => e.kind === 'text')
      .map((e) => (e as { delta: string }).delta)
      .join('');
    expect(text).toContain(`Selection from ${path.join(repoDir, 'README.md')}, line 2:`);
    expect(w.events().find((e) => e.kind === 'user')).toMatchObject({
      attachments: ['README.md:2'],
    });
    // The command it was not allowed to run.
    expect(w.events().find((e) => e.kind === 'denied')).toMatchObject({
      tools: [{ name: 'Bash', detail: 'npm publish' }],
    });
    // On a claude.ai subscription the CLI's cost is not shown.
    expect(w.events().find((e) => e.kind === 'done')).toMatchObject({ costUsd: null, error: null });
    const [file] = w.changes() as ChatChange[];
    expect(file).toMatchObject({
      path: 'README.md',
      status: 'modified',
      absPath: path.join(repoDir, 'README.md'),
    });
    expect(file!.hunks).toHaveLength(2);

    const [args] = runs().map((r) => r.args);
    expect(args).toEqual(
      expect.arrayContaining([
        '--permission-mode',
        'acceptEdits',
        '--setting-sources',
        'user',
        '--strict-mcp-config',
      ]),
    );
    expect(args).not.toContain('--resume');
    expect(args).not.toContain('--allowedTools');

    // Undo the first change, keep the second.
    await conv.resolve('undo', 'README.md', file!.hunks[0]!.id);
    await conv.resolve('keep', 'README.md', w.changes()[0]!.hunks[0]!.id);
    expect(w.changes()).toEqual([]);
    expect(fs.readFileSync(path.join(repoDir, 'README.md'), 'utf8')).toMatch(
      /added by the agent\n$/,
    );

    // Commands allowed: a new process, resuming the same session.
    await send(id, 'CREATE made.txt', { allowCommands: true });
    await until(() => w.events().filter((e) => e.kind === 'done').length === 2);
    await until(() => w.changes().some((c) => c.path === 'made.txt'));
    const second = runs().at(-1)!.args;
    expect(second).toEqual(
      expect.arrayContaining(['--resume', 'fake-session-1', '--allowedTools', 'Bash']),
    );
    await conv.resolve('undo', null, null);
    expect(trashed).toEqual([path.join(repoDir, 'made.txt')]);
  });

  it('stops a turn when asked', async () => {
    const id = crypto.randomUUID();
    const conv = await send(id, 'SLOW');
    const w = watch(conv);
    await until(() => w.events().some((e) => e.kind === 'text'));
    conv.stopTurn();
    await until(() => w.events().some((e) => e.kind === 'done'));
    expect(w.events().find((e) => e.kind === 'done')).toMatchObject({ error: 'Interrupted' });
    expect(conv.busy).toBe(false);
  });

  it('Copilot CLI: one run per turn, with the earlier turns and write permission only', async () => {
    const id = crypto.randomUUID();
    const conv = await send(id, 'first question', { agent: 'copilot' });
    const w = watch(conv);
    await until(() => w.events().some((e) => e.kind === 'done'));
    await send(id, 'EDIT README.md', { agent: 'copilot' });
    await until(() => w.events().filter((e) => e.kind === 'done').length === 2);
    await until(() => w.changes().length === 1);
    const [one, two] = runs();
    expect(one!.args).toEqual(
      expect.arrayContaining(['-s', '--no-ask-user', '--allow-tool=write']),
    );
    expect(one!.args).not.toContain('--allow-all-tools');
    expect(two!.args[two!.args.indexOf('-p') + 1]).toContain('User: first question');
  });

  it('runs over the socket: send, the review, keep and undo, and the status route', async () => {
    const app = createTestApp({ chatService: chat });
    const status = await request(app.app).get('/api/chat').expect(200);
    expect(
      status.body.agents.map((a: { id: string; installed: boolean }) => [a.id, a.installed]),
    ).toEqual([
      ['claude', true],
      ['copilot', true],
    ]);
    await app.cleanup();

    const server = http.createServer(ctx.app);
    attachChatSocket(createUpgradeRouter(server), chat, {
      allowedOrigins: [ORIGIN],
      logger: silentLogger,
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const { port } = server.address() as AddressInfo;
    const conversation = crypto.randomUUID();
    try {
      const ws = new WebSocket(`ws://localhost:${port}/api/chat/socket`, { origin: ORIGIN });
      const frames: ChatServerMessage[] = [];
      ws.on('message', (raw) => frames.push(JSON.parse(String(raw)) as ChatServerMessage));
      await new Promise((r) => ws.on('open', r));
      ws.send(
        JSON.stringify({
          t: 'send',
          conversation,
          target: { repoId, worktree: null },
          agent: 'claude',
          model: 'default',
          text: 'EDIT README.md',
          attachments: [{ kind: 'file', path: 'README.md' }],
        }),
      );
      const latest = () =>
        [...frames]
          .reverse()
          .find((f): f is Extract<ChatServerMessage, { t: 'changes' }> => f.t === 'changes');
      await until(() => (latest()?.files.length ?? 0) > 0);
      const hunk = latest()!.files[0]!.hunks[0]!;
      ws.send(
        JSON.stringify({
          t: 'change',
          conversation,
          action: 'keep',
          path: 'README.md',
          hunk: hunk.id,
        }),
      );
      await until(() => latest()!.files[0]?.hunks.length === 1);
      ws.send(
        JSON.stringify({
          t: 'change',
          conversation,
          action: 'undo',
          path: 'README.md',
          hunk: hunk.id,
        }),
      );
      await until(() =>
        frames.some(
          (f) =>
            f.t === 'event' && f.event.kind === 'error' && /no longer there/.test(f.event.message),
        ),
      );
      const events: ChatEvent[] = frames.flatMap((f) => (f.t === 'event' ? [f.event] : []));
      expect(
        events.some(
          (e) => e.kind === 'text' && e.delta.includes(`File: ${path.join(repoDir, 'README.md')}`),
        ),
      ).toBe(true);
      ws.close();
    } finally {
      await new Promise((r) => server.close(r));
    }
  });
});
