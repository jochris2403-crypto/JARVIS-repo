import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import type { ChatEvent, ChatServerMessage } from '@jarvis/shared';
import { AppError } from '../errors/app-error.js';
import { silentLogger } from '../lib/logger.js';
import { SecretBox } from '../security/secret-box.js';
import { isolateGit, seededRepo } from '../test/git-fixture.js';
import { createTestApp, type TestApp } from '../test/test-app.js';
import { createUpgradeRouter } from '../terminal/terminal-socket.js';
import { attachChatSocket } from './chat-socket.js';
import { ChatService, promptFor, type AgentOptions, type AgentSdk } from './chat.service.js';

const KEY = 'sk-ant-api03-test-key-0123456789abcd';
const verdicts: unknown[] = [];
const ORIGIN = 'http://localhost:5173';

/** A pretend agent: answers each prompt, asking to edit README.md first. */
function fakeSdk(seen: AgentOptions[], apiKeySource = 'ANTHROPIC_API_KEY'): AgentSdk {
  return {
    query({ prompt, options }) {
      seen.push(options);
      let closed = false;
      async function* run() {
        yield {
          type: 'system',
          subtype: 'init',
          apiKeySource,
          model: options.model,
          cwd: options.cwd,
        };
        let turn = 0;
        for await (const m of prompt) {
          if (closed) return;
          turn++;
          const text = m.message.content;
          yield {
            type: 'stream_event',
            parent_tool_use_id: null,
            event: { type: 'message_start', message: { id: `msg${turn}` } },
          };
          for (const part of ['You said: ', text]) {
            yield {
              type: 'stream_event',
              parent_tool_use_id: null,
              event: {
                type: 'content_block_delta',
                index: 0,
                delta: { type: 'text_delta', text: part },
              },
            };
          }
          const input = {
            file_path: path.join(options.cwd, 'README.md'),
            old_string: 'line 2',
            new_string: 'line two',
          };
          yield {
            type: 'assistant',
            parent_tool_use_id: null,
            message: { content: [{ type: 'tool_use', id: `tool${turn}`, name: 'Edit', input }] },
          };
          const verdict = await options.canUseTool('Edit', input, {
            signal: new AbortController().signal,
            suggestions: [{ type: 'addRules', destination: 'localSettings' }],
            title: 'Claude wants to edit README.md',
          });
          verdicts.push(verdict);
          yield {
            type: 'user',
            parent_tool_use_id: null,
            message: {
              content: [
                {
                  type: 'tool_result',
                  tool_use_id: `tool${turn}`,
                  is_error: verdict.behavior === 'deny',
                  content: verdict.behavior,
                },
              ],
            },
          };
          yield { type: 'result', subtype: 'success', total_cost_usd: 0.01 * turn };
        }
      }
      const it = run();
      return {
        [Symbol.asyncIterator]: () => it,
        interrupt: async () => undefined,
        setModel: async () => {},
        close: () => {
          closed = true;
        },
      };
    },
  };
}

let restore: () => void;
beforeAll(() => {
  restore = isolateGit();
});
afterAll(() => restore());

let ctx: TestApp;
let dataDir: string;
let repoDir: string;
let repoId: string;
let seen: AgentOptions[];
let chat: ChatService;
let verified: string[];

function service(o: { env?: NodeJS.ProcessEnv; apiKeySource?: string } = {}) {
  return new ChatService({
    enabled: true,
    dataDir,
    secretBox: new SecretBox(Buffer.alloc(32, 7)),
    git: ctx.services.gitService,
    logger: silentLogger,
    env: o.env ?? { HOME: '/home/tony', PATH: '/usr/bin' },
    loadSdk: async () => fakeSdk(seen, o.apiKeySource),
    verifyKey: async (key) => {
      verified.push(key);
      if (key.endsWith('bad')) throw new AppError('BAD_REQUEST', 'Anthropic refused this API key');
    },
  });
}

beforeEach(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stark-chat-'));
  ctx = createTestApp();
  repoDir = seededRepo();
  repoId = (await ctx.services.gitService.addRepo({ path: repoDir })).id;
  seen = [];
  verified = [];
  chat = service();
});
afterEach(async () => {
  chat.stop();
  await ctx.cleanup();
  fs.rmSync(repoDir, { recursive: true, force: true });
  fs.rmSync(dataDir, { recursive: true, force: true });
});

async function until(check: () => boolean, ms = 2000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 5));
  }
}

describe('chat account', () => {
  it('connects a checked key, keeps it encrypted and never shows it', async () => {
    const app = createTestApp({ chatService: chat });
    try {
      const before = await request(app.app).get('/api/chat').expect(200);
      expect(before.body.account).toEqual({ connected: false, source: null, hint: null });
      await request(app.app).put('/api/chat/account').send({ apiKey: 'not-a-key' }).expect(422);
      await request(app.app)
        .put('/api/chat/account')
        .send({ apiKey: `${KEY}bad` })
        .expect(400);
      const ok = await request(app.app).put('/api/chat/account').send({ apiKey: KEY }).expect(200);
      expect(ok.body.account).toEqual({ connected: true, source: 'saved', hint: '…abcd' });
      expect(JSON.stringify(ok.body)).not.toContain(KEY);
      const stored = fs.readFileSync(path.join(dataDir, 'anthropic-key.json'), 'utf8');
      expect(stored).not.toContain(KEY);
      if (process.platform !== 'win32') {
        expect(fs.statSync(path.join(dataDir, 'anthropic-key.json')).mode & 0o777).toBe(0o600);
      }
      const off = await request(app.app).delete('/api/chat/account').expect(200);
      expect(off.body.account.connected).toBe(false);
    } finally {
      await app.cleanup();
    }
  });

  it('falls back to the server ANTHROPIC_API_KEY, and is off without a service', async () => {
    chat = service({ env: { ANTHROPIC_API_KEY: 'sk-ant-env-key-9999' } });
    expect(chat.status().account).toEqual({ connected: true, source: 'env', hint: '…9999' });
    const res = await request(ctx.app).get('/api/chat').expect(200);
    expect(res.body).toMatchObject({ available: false });
    await request(ctx.app).post('/api/chat/install').expect(403);
  });

  it('gives the agent only the key, in a config folder of its own', () => {
    const host = {
      HOME: '/home/tony',
      PATH: '/usr/bin',
      CLAUDE_CONFIG_DIR: '/home/tony/.claude',
      CLAUDE_CODE_OAUTH_TOKEN: 'oauth',
      ANTHROPIC_AUTH_TOKEN: 'bearer',
      ANTHROPIC_API_KEY: 'sk-ant-someone-else',
      JARVIS_AUTH_PASSWORD: 'secret',
    };
    const agent = service({ env: host }).agentEnv(KEY);
    expect(agent.ANTHROPIC_API_KEY).toBe(KEY);
    expect(agent.CLAUDE_CONFIG_DIR).toBe(path.join(dataDir, 'claude-agent', 'config'));
    expect(agent.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined();
    expect(agent.ANTHROPIC_AUTH_TOKEN).toBeUndefined();
    expect(agent.JARVIS_AUTH_PASSWORD).toBeUndefined();
    expect(agent.HOME).toBe('/home/tony');
  });
});

describe('chat prompt', () => {
  it("adds the repository's CLAUDE.md as text", () => {
    expect(promptFor(repoDir)).not.toContain('CLAUDE.md (project');
    fs.writeFileSync(path.join(repoDir, 'CLAUDE.md'), 'Use tabs.');
    expect(promptFor(repoDir)).toContain('Use tabs.');
  });
});

describe('chat conversations', () => {
  const conversation = '11111111-1111-4111-8111-111111111111';

  it('refuses to chat before an account is connected', async () => {
    await expect(
      chat.send(conversation, { repoId, worktree: null }, 'claude-opus-5-5', 'hi'),
    ).rejects.toThrow(/Connect your Anthropic account/);
  });

  it('streams a reply, asks before editing with a diff, and remembers the history', async () => {
    await chat.connect(KEY);
    const conv = await chat.send(
      conversation,
      { repoId, worktree: null },
      'claude-opus-5-5',
      'hello',
    );
    const live: ChatServerMessage[] = [];
    conv.watch((m) => live.push(m));
    await until(() => conv.events.some((e) => e.kind === 'permission'));
    const ask = conv.events.find((e) => e.kind === 'permission') as Extract<
      ChatEvent,
      { kind: 'permission' }
    >;
    expect(ask.title).toBe('Claude wants to edit README.md');
    expect(ask.canAlways).toBe(true);
    expect(ask.diff?.newPath).toBe('README.md');
    expect(ask.diff?.additions).toBeGreaterThan(0);
    expect(seen[0]).toMatchObject({
      cwd: repoDir,
      model: 'claude-opus-5-5',
      settingSources: [],
      permissionMode: 'default',
    });
    expect(seen[0]!.systemPrompt.append).toContain('F.R.I.D.A.Y.');
    expect(seen[0]!.env.ANTHROPIC_API_KEY).toBe(KEY);

    conv.answer(ask.id, true, true);
    await until(() => !conv.busy);
    // "Allow for this chat" never writes the repository's settings files.
    expect(verdicts.at(-1)).toMatchObject({
      behavior: 'allow',
      updatedPermissions: [{ type: 'addRules', destination: 'session' }],
    });
    const kinds = conv.events.map((e) => e.kind);
    expect(kinds).toEqual([
      'user',
      'ready',
      'text',
      'tool',
      'permission',
      'permissionDone',
      'toolResult',
      'done',
    ]);
    // Deltas are stored merged.
    expect(conv.events[2]).toEqual({ kind: 'text', id: 'msg1:0', delta: 'You said: hello' });
    expect(conv.events.at(-1)).toEqual({ kind: 'done', costUsd: 0.01, error: null });

    // A second turn reuses the same agent; declining is reported to it.
    await chat.send(conversation, { repoId, worktree: null }, 'claude-opus-5-5', 'again');
    await until(() => conv.events.filter((e) => e.kind === 'permission').length === 2);
    const second = conv.events.filter((e) => e.kind === 'permission')[1] as { id: string };
    conv.answer(second.id, false, false);
    await until(() => !conv.busy);
    expect(seen).toHaveLength(1);
    expect(conv.events.filter((e) => e.kind === 'toolResult').at(-1)).toMatchObject({ ok: false });
  });

  it('stops when the agent is not using the API key', async () => {
    chat = service({ apiKeySource: 'none' });
    await chat.connect(KEY);
    const conv = await chat.send(
      conversation,
      { repoId, worktree: null },
      'claude-opus-5-5',
      'hello',
    );
    await until(() => conv.events.some((e) => e.kind === 'error'));
    expect(conv.events.find((e) => e.kind === 'error')).toMatchObject({
      message: /did not use your API key/,
    });
    expect(conv.busy).toBe(false);
  });

  it('runs over the socket: send, history on attach, permission answers', async () => {
    await chat.connect(KEY);
    const server = http.createServer(ctx.app);
    attachChatSocket(createUpgradeRouter(server), chat, {
      allowedOrigins: [ORIGIN],
      logger: silentLogger,
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const { port } = server.address() as AddressInfo;
    const url = `ws://localhost:${port}/api/chat/socket`;
    try {
      const ws = new WebSocket(url, { origin: ORIGIN });
      const frames: ChatServerMessage[] = [];
      ws.on('message', (raw) => frames.push(JSON.parse(String(raw)) as ChatServerMessage));
      await new Promise((r) => ws.on('open', r));
      ws.send(JSON.stringify({ t: 'attach', conversation }));
      await until(() => frames.some((f) => f.t === 'history'));
      ws.send(
        JSON.stringify({
          t: 'send',
          conversation,
          target: { repoId, worktree: null },
          model: 'claude-opus-5-5',
          text: 'hello',
        }),
      );
      await until(() => frames.some((f) => f.t === 'event' && f.event.kind === 'permission'));
      const ask = frames.find((f) => f.t === 'event' && f.event.kind === 'permission') as {
        event: { id: string };
      };
      ws.send(JSON.stringify({ t: 'permission', conversation, id: ask.event.id, allow: true }));
      await until(() => frames.some((f) => f.t === 'event' && f.event.kind === 'done'));

      // A second browser tab sees the whole conversation.
      const other = new WebSocket(url, { origin: ORIGIN });
      const later: ChatServerMessage[] = [];
      other.on('message', (raw) => later.push(JSON.parse(String(raw)) as ChatServerMessage));
      await new Promise((r) => other.on('open', r));
      other.send(JSON.stringify({ t: 'attach', conversation }));
      await until(() => later.some((f) => f.t === 'history'));
      const history = later.find((f) => f.t === 'history') as { events: ChatEvent[] };
      expect(history.events.map((e) => e.kind)).toContain('done');
      ws.close();
      other.close();
    } finally {
      await new Promise((r) => server.close(r));
    }
  });
});
