import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { IdeServerMessage } from '@jarvis/shared';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { silentLogger } from '../lib/logger.js';
import { isolateGit, seededRepo } from '../test/git-fixture.js';
import { createTestApp, type TestApp } from '../test/test-app.js';
import { ClaudeIdeBridge } from './claude-ide.js';

let restore: () => void;
beforeAll(() => {
  restore = isolateGit();
});
afterAll(() => restore());

let ctx: TestApp;
let bridge: ClaudeIdeBridge;
let configDir: string;
let repoDir: string;
let repoId: string;

beforeEach(async () => {
  ctx = createTestApp();
  repoDir = fs.realpathSync(seededRepo());
  repoId = (await ctx.services.gitService.addRepo({ path: repoDir })).id;
  configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stark-claude-config-'));
  bridge = new ClaudeIdeBridge({ git: ctx.services.gitService, logger: silentLogger, configDir });
  await bridge.start();
});
afterEach(async () => {
  bridge.stop();
  await ctx.cleanup();
  fs.rmSync(repoDir, { recursive: true, force: true });
  fs.rmSync(configDir, { recursive: true, force: true });
});

function lock() {
  const file = path.join(configDir, 'ide', `${bridge.port}.lock`);
  return JSON.parse(fs.readFileSync(file, 'utf8')) as {
    authToken: string;
    workspaceFolders: string[];
    transport: string;
  };
}

/** Plays Claude Code: JSON-RPC over the bridge's WebSocket. */
async function claude(token = lock().authToken) {
  const ws = new WebSocket(`ws://127.0.0.1:${bridge.port}`, {
    headers: { 'x-claude-code-ide-authorization': token },
  });
  const inbox: Record<string, unknown>[] = [];
  const waiters: (() => void)[] = [];
  ws.on('message', (raw) => {
    inbox.push(JSON.parse(String(raw)) as Record<string, unknown>);
    waiters.splice(0).forEach((w) => w());
  });
  await new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('error', reject);
  });
  let id = 0;
  const next = async (match: (m: Record<string, unknown>) => boolean) => {
    for (;;) {
      const i = inbox.findIndex(match);
      if (i >= 0) return inbox.splice(i, 1)[0]!;
      await new Promise<void>((r) => waiters.push(r));
    }
  };
  return {
    ws,
    next,
    request: (method: string, params: object = {}) => {
      const rid = ++id;
      ws.send(JSON.stringify({ jsonrpc: '2.0', id: rid, method, params }));
      return next((m) => m.id === rid) as Promise<{
        result?: { content?: { text: string }[] };
        error?: { code: number };
      }>;
    },
  };
}

/** Plays the F.R.I.D.A.Y. tab. */
function browser(answer = true) {
  const sent: IdeServerMessage[] = [];
  const link = bridge.attachBrowser((m) => {
    sent.push(m);
    if (m.t === 'call' && answer) link.receive({ t: 'reply', id: m.id, ok: true });
  });
  return { sent, link };
}

const flush = () => new Promise((r) => setTimeout(r, 30));
async function until<T>(get: () => T | undefined): Promise<T> {
  for (let i = 0; i < 200; i++) {
    const value = get();
    if (value !== undefined) return value;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('timed out');
}

describe('Claude Code bridge', () => {
  it('announces itself in a lock file and refuses a wrong token', async () => {
    const l = lock();
    expect(l.transport).toBe('ws');
    expect(l.authToken).toMatch(/^[0-9a-f]{32}$/);
    expect(l.workspaceFolders).toContain(repoDir);
    expect(bridge.terminalEnv()).toEqual({
      CLAUDE_CODE_SSE_PORT: String(bridge.port),
      ENABLE_IDE_INTEGRATION: 'true',
      FORCE_CODE_TERMINAL: 'true',
    });
    await expect(claude('0'.repeat(32))).rejects.toThrow(/401/);
    // A lock left by a killed STARK is cleared by the next one; other IDEs' are kept.
    const dir = path.join(configDir, 'ide');
    fs.writeFileSync(
      path.join(dir, '1.lock'),
      JSON.stringify({ pid: 999_999_999, ideName: 'STARK F.R.I.D.A.Y.' }),
    );
    fs.writeFileSync(
      path.join(dir, '2.lock'),
      JSON.stringify({ pid: 999_999_999, ideName: 'Visual Studio Code' }),
    );
    const next = new ClaudeIdeBridge({
      git: ctx.services.gitService,
      logger: silentLogger,
      configDir,
    });
    await next.start();
    expect(fs.existsSync(path.join(dir, '1.lock'))).toBe(false);
    expect(fs.existsSync(path.join(dir, '2.lock'))).toBe(true);
    next.stop();
    bridge.stop();
    expect(fs.existsSync(path.join(configDir, 'ide', `${String(bridge.port)}.lock`))).toBe(false);
  });

  it('answers the MCP handshake and lists its tools', async () => {
    const c = await claude();
    const init = await c.request('initialize', { protocolVersion: '2025-03-26' });
    expect(init.result).toMatchObject({
      protocolVersion: '2024-11-05',
      capabilities: { tools: {} },
    });
    const tools = (await c.request('tools/list')).result as unknown as {
      tools: { name: string }[];
    };
    expect(tools.tools.map((t) => t.name)).toEqual(
      expect.arrayContaining(['openFile', 'openDiff', 'getCurrentSelection', 'getDiagnostics']),
    );
    expect((await c.request('nope')).error?.code).toBe(-32601);
    expect(bridge.clientCount).toBe(1);
  });

  it('reports the selection and opens files in the browser', async () => {
    const b = browser();
    const c = await claude();
    b.link.receive({
      t: 'state',
      target: { repoId, worktree: null },
      editors: [
        {
          path: 'README.md',
          active: true,
          dirty: false,
          preview: false,
          languageId: 'markdown',
          lineCount: 3,
        },
      ],
      selection: {
        path: 'README.md',
        text: 'line 2',
        start: { line: 1, character: 0 },
        end: { line: 1, character: 6 },
      },
    });
    const changed = await c.next((m) => m.method === 'selection_changed');
    expect(changed.params).toMatchObject({
      filePath: path.join(repoDir, 'README.md'),
      text: 'line 2',
    });

    const selection = await c.request('tools/call', { name: 'getCurrentSelection', arguments: {} });
    expect(JSON.parse(selection.result!.content![0]!.text)).toMatchObject({
      success: true,
      text: 'line 2',
    });
    const editors = await c.request('tools/call', { name: 'getOpenEditors', arguments: {} });
    expect(JSON.parse(editors.result!.content![0]!.text).tabs[0]).toMatchObject({
      fileName: path.join(repoDir, 'README.md'),
      isActive: true,
    });

    const opened = await c.request('tools/call', {
      name: 'openFile',
      arguments: { filePath: path.join(repoDir, 'README.md'), startLine: 2, endLine: 3 },
    });
    expect(opened.result!.content![0]!.text).toBe('Opened file and selected lines 2 to 3');
    expect(b.sent.find((m) => m.t === 'call')).toMatchObject({
      command: { kind: 'open', path: 'README.md', line: 2, endLine: 3, target: { repoId } },
    });

    const outside = await c.request('tools/call', {
      name: 'openFile',
      arguments: { filePath: '/etc/hosts' },
    });
    expect(outside.error?.code).toBe(-32000);

    b.link.receive({ t: 'mention', path: 'README.md', lineStart: 0, lineEnd: 1 });
    const mention = await c.next((m) => m.method === 'at_mentioned');
    expect(mention.params).toEqual({
      filePath: path.join(repoDir, 'README.md'),
      lineStart: 0,
      lineEnd: 1,
    });
  });

  it('holds openDiff until the user decides', async () => {
    const b = browser();
    const c = await claude();
    b.link.receive({
      t: 'state',
      target: { repoId, worktree: null },
      editors: [],
      selection: null,
    });
    await flush();
    const file = path.join(repoDir, 'README.md');
    const args = {
      old_file_path: file,
      new_file_path: file,
      new_file_contents: 'line 1\nline two\nline 3\n',
    };

    const rejected = c.request('tools/call', {
      name: 'openDiff',
      arguments: { ...args, tab_name: 'first' },
    });
    const first = await until(() => b.sent.find((m) => m.t === 'diff'));
    expect(first).toMatchObject({
      path: 'README.md',
      isNew: false,
      file: { additions: 1, deletions: 1 },
    });
    b.link.receive({ t: 'decide', id: (first as { id: number }).id, accept: false });
    expect((await rejected).result!.content!.map((x) => x.text)).toEqual([
      'DIFF_REJECTED',
      'first',
    ]);

    const accepted = c.request('tools/call', {
      name: 'openDiff',
      arguments: { ...args, tab_name: 'second' },
    });
    const second = (await until(() => b.sent.filter((m) => m.t === 'diff')[1])) as { id: number };
    b.link.receive({ t: 'decide', id: second.id, accept: true });
    expect((await accepted).result!.content!.map((x) => x.text)).toEqual([
      'FILE_SAVED',
      args.new_file_contents,
    ]);
    // Claude writes the file itself; the bridge never does.
    expect(fs.readFileSync(file, 'utf8')).toBe('line 1\nline 2\nline 3\n');

    const closed = await c.request('tools/call', {
      name: 'close_tab',
      arguments: { tab_name: 'second' },
    });
    expect(closed.result!.content![0]!.text).toBe('TAB_CLOSED');
    expect(b.sent.some((m) => m.t === 'diffClosed' && m.id === second.id)).toBe(true);
  });
});
