import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  CHAT_AGENT_VERSION,
  type ChatEvent,
  type ChatServerMessage,
  type ChatStatus,
  type ChatTarget,
} from '@jarvis/shared';
import { AppError } from '../errors/app-error.js';
import { diffOf } from '../ide/claude-ide.js';
import type { Logger } from '../lib/logger.js';
import { npmCommand } from '../lib/npm.js';
import type { EncryptedSecret, SecretBox } from '../security/secret-box.js';
import type { GitService } from '../services/git.service.js';
import { shellEnv } from '../services/terminal.service.js';

const PACKAGE = '@anthropic-ai/claude-agent-sdk';
const KEY_FILE = 'anthropic-key.json';
const KEY_CONTEXT = 'anthropic-api-key';
const MAX_EVENTS = 4000;
const MAX_CONVERSATIONS = 12;
const MAX_OUTPUT = 6000;
const MAX_DIFF_FILE = 2 * 1024 * 1024;

/* The small part of the Agent SDK this service uses, typed here because the
 * package is downloaded at run time rather than installed with JARVIS. */
type SdkUserMessage = {
  type: 'user';
  message: { role: 'user'; content: string };
  parent_tool_use_id: null;
  session_id: string;
};
type PermissionResult =
  | { behavior: 'allow'; updatedInput: Record<string, unknown>; updatedPermissions?: unknown[] }
  | { behavior: 'deny'; message: string };
export type CanUseTool = (
  toolName: string,
  input: Record<string, unknown>,
  options: { signal: AbortSignal; suggestions?: unknown[]; title?: string },
) => Promise<PermissionResult>;
export interface AgentQuery extends AsyncIterable<Record<string, unknown>> {
  interrupt(): Promise<unknown>;
  setModel(model?: string): Promise<void>;
  close(): void;
}
export interface AgentOptions {
  cwd: string;
  model: string;
  env: Record<string, string | undefined>;
  canUseTool: CanUseTool;
  includePartialMessages: boolean;
  settingSources: string[];
  systemPrompt: { type: 'preset'; preset: 'claude_code'; append: string };
  permissionMode: 'default';
  abortController: AbortController;
}
export interface AgentSdk {
  query(params: { prompt: AsyncIterable<SdkUserMessage>; options: AgentOptions }): AgentQuery;
}

export interface ChatServiceOptions {
  enabled: boolean;
  reason?: string;
  /** The agent is downloaded to `<dataDir>/claude-agent`; the key is kept beside it. */
  dataDir: string;
  secretBox: SecretBox;
  git: GitService;
  logger: Logger;
  /** The server's environment (for ANTHROPIC_API_KEY). */
  env?: NodeJS.ProcessEnv;
  /** For tests: the SDK instead of the downloaded package. */
  loadSdk?: () => Promise<AgentSdk>;
  /** For tests: how a key is checked with Anthropic. Throws when refused. */
  verifyKey?: (apiKey: string) => Promise<void>;
}

const APPEND_PROMPT = [
  'You are Claude, the coding assistant inside F.R.I.D.A.Y., the code editor of the STARK web IDE.',
  'When you refer to yourself, say Claude.',
  'The user reads your replies in a chat panel next to their editor, rendered as Markdown.',
  'Refer to files by their path relative to the working directory.',
].join(' ');
const MAX_INSTRUCTIONS = 40_000;

/**
 * The prompt addition for one folder: ours, plus the repository's CLAUDE.md read as
 * plain text. The repository's own settings files are not loaded (see `start`).
 */
export function promptFor(cwd: string): string {
  let instructions = '';
  for (const name of ['CLAUDE.md', path.join('.claude', 'CLAUDE.md')]) {
    try {
      const file = path.join(cwd, name);
      if (fs.statSync(file).isFile()) {
        instructions = fs.readFileSync(file, 'utf8').slice(0, MAX_INSTRUCTIONS);
        break;
      }
    } catch {
      // Not there.
    }
  }
  return instructions
    ? `${APPEND_PROMPT}\n\nThe repository's CLAUDE.md (project instructions):\n\n${instructions}`
    : APPEND_PROMPT;
}

/**
 * Claude chat for F.R.I.D.A.Y.: Anthropic's Claude Agent SDK, run by the server in
 * the chosen repository. The SDK (about 360 MB with its agent binary) is downloaded
 * on request. It signs in only with the API key the user connected (or the server's
 * ANTHROPIC_API_KEY) and never with a claude.ai login found on the machine.
 */
export class ChatService {
  private readonly dir: string;
  private installing = false;
  private installError: string | null = null;
  private sdk: Promise<AgentSdk> | null = null;
  private readonly conversations = new Map<string, Conversation>();

  constructor(private readonly options: ChatServiceOptions) {
    this.dir = path.join(options.dataDir, 'claude-agent');
  }

  private get packageDir() {
    return path.join(this.dir, 'node_modules', ...PACKAGE.split('/'));
  }

  private installedVersion(): string | null {
    try {
      const pkg = path.join(this.packageDir, 'package.json');
      return (JSON.parse(fs.readFileSync(pkg, 'utf8')) as { version?: string }).version ?? null;
    } catch {
      return null;
    }
  }

  private get envKey(): string | null {
    const key = (this.options.env ?? process.env).ANTHROPIC_API_KEY?.trim();
    return key ? key : null;
  }

  private savedKey(): string | null {
    try {
      const raw = JSON.parse(
        fs.readFileSync(path.join(this.options.dataDir, KEY_FILE), 'utf8'),
      ) as {
        secret: EncryptedSecret;
      };
      return this.options.secretBox.decrypt(raw.secret, KEY_CONTEXT);
    } catch {
      return null;
    }
  }

  /** The key the agent uses: the one connected here wins over the server's environment. */
  private apiKey(): { key: string; source: 'saved' | 'env' } | null {
    const saved = this.savedKey();
    if (saved) return { key: saved, source: 'saved' };
    const env = this.envKey;
    return env ? { key: env, source: 'env' } : null;
  }

  status(): ChatStatus {
    const version = this.installedVersion();
    const key = this.apiKey();
    return {
      available: this.options.enabled,
      ...(this.options.enabled ? {} : { reason: this.options.reason }),
      installed: this.options.loadSdk ? true : version !== null,
      installing: this.installing,
      installError: this.installError,
      version,
      account: {
        connected: key !== null,
        source: key?.source ?? null,
        hint: key ? `…${key.key.slice(-4)}` : null,
      },
    };
  }

  private assertAvailable() {
    if (!this.options.enabled) {
      throw new AppError('FORBIDDEN', this.options.reason ?? 'Claude chat is off on this server');
    }
  }

  /** Downloads the pinned Agent SDK into the data directory (no install scripts). */
  install(): ChatStatus {
    this.assertAvailable();
    if (this.installing) return this.status();
    this.installing = true;
    this.installError = null;
    fs.mkdirSync(this.dir, { recursive: true });
    fs.writeFileSync(
      path.join(this.dir, 'package.json'),
      JSON.stringify({ name: 'stark-claude-agent', private: true }, null, 2),
    );
    const npm = npmCommand();
    // Optional dependencies stay on: they carry the agent binary for this platform.
    const child = spawn(
      npm.command,
      [
        ...npm.args,
        'install',
        '--prefix',
        this.dir,
        '--ignore-scripts',
        '--no-audit',
        '--no-fund',
        '--save-exact',
        `${PACKAGE}@${CHAT_AGENT_VERSION}`,
      ],
      { cwd: this.dir, env: shellEnv(), stdio: ['ignore', 'ignore', 'pipe'] },
    );
    let stderr = '';
    child.stderr.on('data', (d: Buffer) => (stderr = (stderr + String(d)).slice(-4000)));
    const timer = setTimeout(() => child.kill(), 15 * 60_000);
    const done = (error: string | null) => {
      clearTimeout(timer);
      this.installing = false;
      this.installError = error;
      this.sdk = null;
      if (error) this.options.logger.warn('Claude agent install failed', { error });
    };
    child.on('error', (error) => done(`Could not run npm: ${error.message}`));
    child.on('exit', (code) => {
      if (code === 0 && this.installedVersion()) done(null);
      else done(stderr.trim().split('\n').slice(-3).join('\n') || `npm exited with ${code}`);
    });
    return this.status();
  }

  private async checkKey(apiKey: string) {
    if (this.options.verifyKey) return this.options.verifyKey(apiKey);
    // The Anthropic SDK comes with the agent.
    const entry = path.join(this.dir, 'node_modules', '@anthropic-ai', 'sdk', 'index.mjs');
    if (!fs.existsSync(entry)) throw new AppError('CONFLICT', 'Install the Claude agent first');
    const mod = (await import(pathToFileURL(entry).href)) as {
      default: new (o: { apiKey: string; maxRetries: number }) => {
        models: { list(q: { limit: number }): Promise<unknown> };
      };
      AuthenticationError: new (...args: never[]) => Error;
      PermissionDeniedError: new (...args: never[]) => Error;
      APIConnectionError: new (...args: never[]) => Error;
    };
    try {
      await new mod.default({ apiKey, maxRetries: 1 }).models.list({ limit: 1 });
    } catch (error) {
      if (error instanceof mod.AuthenticationError || error instanceof mod.PermissionDeniedError) {
        throw new AppError('BAD_REQUEST', 'Anthropic refused this API key');
      }
      if (error instanceof mod.APIConnectionError) {
        throw new AppError('CONFLICT', 'Could not reach Anthropic to check the key');
      }
      throw error;
    }
  }

  /** Checks the key with Anthropic, then keeps it encrypted in the data directory. */
  async connect(apiKey: string): Promise<ChatStatus> {
    this.assertAvailable();
    await this.checkKey(apiKey);
    const file = path.join(this.options.dataDir, KEY_FILE);
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(
      tmp,
      JSON.stringify({ secret: this.options.secretBox.encrypt(apiKey, KEY_CONTEXT) }),
      { mode: 0o600 },
    );
    fs.renameSync(tmp, file);
    this.endAll();
    return this.status();
  }

  disconnect(): ChatStatus {
    fs.rmSync(path.join(this.options.dataDir, KEY_FILE), { force: true });
    this.endAll();
    return this.status();
  }

  private loadSdk(): Promise<AgentSdk> {
    if (this.options.loadSdk) return (this.sdk ??= this.options.loadSdk());
    if (!this.installedVersion()) {
      return Promise.reject(new AppError('CONFLICT', 'Install the Claude agent first'));
    }
    const entry = pathToFileURL(path.join(this.packageDir, 'sdk.mjs')).href;
    return (this.sdk ??= import(entry) as Promise<AgentSdk>);
  }

  /** The agent's environment: the user's shell, this key, and a config folder of its own. */
  agentEnv(apiKey: string): Record<string, string> {
    const env = shellEnv(this.options.env ?? process.env);
    // No other credential or provider may take over from the key.
    for (const name of Object.keys(env)) {
      if (/^(ANTHROPIC_|CLAUDE_)/.test(name) || /^(AWS_BEARER_TOKEN_BEDROCK)$/.test(name)) {
        delete env[name];
      }
    }
    env.ANTHROPIC_API_KEY = apiKey;
    // Not ~/.claude: a claude.ai login stored there must never be used.
    env.CLAUDE_CONFIG_DIR = path.join(this.dir, 'config');
    env.DISABLE_AUTOUPDATER = '1';
    return env;
  }

  conversation(id: string): Conversation | undefined {
    return this.conversations.get(id);
  }

  /** Sends a message, starting the conversation (or moving it to another repository). */
  async send(id: string, target: ChatTarget, model: string, text: string): Promise<Conversation> {
    this.assertAvailable();
    const key = this.apiKey();
    if (!key) throw new AppError('CONFLICT', 'Connect your Anthropic account first');
    const ctx = await this.options.git.context(target.repoId, target.worktree ?? undefined);
    let conv = this.conversations.get(id);
    if (!conv) {
      this.evict();
      conv = new Conversation(id, this.options.logger);
      this.conversations.set(id, conv);
    }
    const sdk = await this.loadSdk();
    conv.send({ sdk, cwd: ctx.cwd, model, text, env: this.agentEnv(key.key) });
    return conv;
  }

  close(id: string) {
    this.conversations.get(id)?.end();
    this.conversations.delete(id);
  }

  private evict() {
    while (this.conversations.size >= MAX_CONVERSATIONS) {
      const idle =
        [...this.conversations.values()].find((c) => !c.busy) ??
        [...this.conversations.values()][0]!;
      this.close(idle.id);
    }
  }

  private endAll() {
    for (const id of [...this.conversations.keys()]) this.close(id);
  }

  stop() {
    this.endAll();
  }
}

/** A queue the agent reads its prompts from. */
class Inbox implements AsyncIterable<SdkUserMessage> {
  private items: SdkUserMessage[] = [];
  private wake: (() => void) | null = null;
  private ended = false;
  push(item: SdkUserMessage) {
    this.items.push(item);
    this.wake?.();
  }
  end() {
    this.ended = true;
    this.wake?.();
  }
  async *[Symbol.asyncIterator]() {
    while (true) {
      const item = this.items.shift();
      if (item) {
        yield item;
        continue;
      }
      if (this.ended) return;
      await new Promise<void>((r) => (this.wake = r));
      this.wake = null;
    }
  }
}

interface Pending {
  resolve: (allow: boolean, always: boolean) => void;
}

/** One chat: an agent session, its history and who is watching it. */
export class Conversation {
  readonly events: ChatEvent[] = [];
  busy = false;
  private readonly listeners = new Set<(m: ChatServerMessage) => void>();
  private query: AgentQuery | null = null;
  private inbox: Inbox | null = null;
  private abort: AbortController | null = null;
  private cwd: string | null = null;
  private model: string | null = null;
  private messageId = '';
  private readonly pending = new Map<string, Pending>();

  constructor(
    readonly id: string,
    private readonly logger: Logger,
  ) {}

  watch(listener: (m: ChatServerMessage) => void): () => void {
    this.listeners.add(listener);
    listener({ t: 'history', conversation: this.id, events: [...this.events], busy: this.busy });
    return () => this.listeners.delete(listener);
  }

  private broadcast(m: ChatServerMessage) {
    for (const l of this.listeners) l(m);
  }

  private emit(event: ChatEvent) {
    const last = this.events.at(-1);
    // Stored merged; sent as deltas.
    if (event.kind === 'text' && last?.kind === 'text' && last.id === event.id) {
      last.delta += event.delta;
    } else {
      this.events.push(event.kind === 'text' ? { ...event } : event);
      if (this.events.length > MAX_EVENTS) this.events.splice(0, this.events.length - MAX_EVENTS);
    }
    this.broadcast({ t: 'event', conversation: this.id, event });
  }

  private setBusy(busy: boolean) {
    if (this.busy === busy) return;
    this.busy = busy;
    this.broadcast({ t: 'busy', conversation: this.id, busy });
  }

  send(o: {
    sdk: AgentSdk;
    cwd: string;
    model: string;
    text: string;
    env: Record<string, string>;
  }) {
    // A new folder means a new agent: it works in one directory.
    if (this.query && this.cwd !== o.cwd) this.endAgent();
    if (!this.query) this.start(o);
    else if (this.model !== o.model) {
      this.model = o.model;
      void this.query.setModel(o.model).catch(() => {});
    }
    this.emit({ kind: 'user', text: o.text });
    this.setBusy(true);
    this.inbox!.push({
      type: 'user',
      message: { role: 'user', content: o.text },
      parent_tool_use_id: null,
      session_id: '',
    });
  }

  private start(o: { sdk: AgentSdk; cwd: string; model: string; env: Record<string, string> }) {
    const inbox = new Inbox();
    const abort = new AbortController();
    this.inbox = inbox;
    this.abort = abort;
    this.cwd = o.cwd;
    this.model = o.model;
    const query = o.sdk.query({
      prompt: inbox,
      options: {
        cwd: o.cwd,
        model: o.model,
        env: o.env,
        canUseTool: (tool, input, opts) => this.ask(tool, input, opts),
        includePartialMessages: true,
        // No settings files at all: a cloned repository's .claude/settings.json could
        // otherwise add hooks, allow rules or an `env` (e.g. ANTHROPIC_BASE_URL) that
        // the user never agreed to. Its CLAUDE.md is passed as text instead.
        settingSources: [],
        systemPrompt: { type: 'preset', preset: 'claude_code', append: promptFor(o.cwd) },
        permissionMode: 'default',
        abortController: abort,
      },
    });
    this.query = query;
    void (async () => {
      try {
        for await (const message of query) {
          if (this.query !== query) break;
          this.handle(message);
        }
      } catch (error) {
        if (this.query === query && !abort.signal.aborted) {
          this.emit({ kind: 'error', message: errorText(error) });
        }
      } finally {
        if (this.query === query) {
          this.query = null;
          this.inbox = null;
          this.denyAll();
          this.setBusy(false);
        }
      }
    })();
  }

  private handle(m: Record<string, unknown>) {
    const parent = m.parent_tool_use_id ?? null;
    switch (m.type) {
      case 'system': {
        if (m.subtype !== 'init') return;
        // The agent must be spending the user's key, never a stored claude.ai login.
        if (m.apiKeySource !== 'ANTHROPIC_API_KEY') {
          this.emit({
            kind: 'error',
            message: 'The agent did not use your API key, so the chat was stopped.',
          });
          this.endAgent();
          return;
        }
        this.emit({
          kind: 'ready',
          model: String(m.model ?? this.model),
          cwd: String(m.cwd ?? ''),
        });
        return;
      }
      case 'stream_event': {
        if (parent) return;
        const e = m.event as {
          type: string;
          index?: number;
          message?: { id?: string };
          delta?: { type: string; text?: string };
        };
        if (e.type === 'message_start') this.messageId = e.message?.id ?? randomUUID();
        if (e.type === 'content_block_delta' && e.delta?.type === 'text_delta' && e.delta.text) {
          this.emit({ kind: 'text', id: `${this.messageId}:${e.index ?? 0}`, delta: e.delta.text });
        }
        return;
      }
      case 'assistant': {
        if (parent) return;
        const message = m.message as { content?: Array<Record<string, unknown>> };
        for (const block of message.content ?? []) {
          if (block.type === 'tool_use') {
            this.emit({
              kind: 'tool',
              id: String(block.id),
              name: String(block.name),
              input: (block.input as Record<string, unknown>) ?? {},
            });
          }
        }
        if (typeof m.error === 'string')
          this.emit({ kind: 'error', message: assistantError(m.error) });
        return;
      }
      case 'user': {
        if (parent) return;
        const message = m.message as { content?: unknown };
        if (!Array.isArray(message.content)) return;
        for (const block of message.content as Array<Record<string, unknown>>) {
          if (block.type !== 'tool_result') continue;
          this.emit({
            kind: 'toolResult',
            id: String(block.tool_use_id),
            ok: block.is_error !== true,
            output: resultText(block.content).slice(0, MAX_OUTPUT),
          });
        }
        return;
      }
      case 'result': {
        const cost = typeof m.total_cost_usd === 'number' ? m.total_cost_usd : null;
        const errors = Array.isArray(m.errors) ? (m.errors as unknown[]).map(String) : [];
        this.emit({
          kind: 'done',
          costUsd: cost,
          error: m.subtype === 'success' ? null : (errors[0] ?? String(m.subtype)),
        });
        this.setBusy(false);
        return;
      }
      default:
        return;
    }
  }

  private async ask(
    tool: string,
    input: Record<string, unknown>,
    opts: { signal: AbortSignal; suggestions?: unknown[]; title?: string },
  ): Promise<PermissionResult> {
    const id = randomUUID();
    const diff = await this.proposedDiff(tool, input).catch(() => undefined);
    const answer = new Promise<{ allow: boolean; always: boolean }>((resolve) => {
      this.pending.set(id, { resolve: (allow, always) => resolve({ allow, always }) });
      opts.signal.addEventListener('abort', () => resolve({ allow: false, always: false }), {
        once: true,
      });
    });
    this.emit({
      kind: 'permission',
      id,
      tool,
      title: opts.title ?? `Claude wants to use ${tool}`,
      input,
      ...(diff ? { diff } : {}),
      canAlways: (opts.suggestions?.length ?? 0) > 0,
    });
    const { allow, always } = await answer;
    this.pending.delete(id);
    this.emit({ kind: 'permissionDone', id, allowed: allow });
    if (!allow) return { behavior: 'deny', message: 'The user declined this.' };
    return {
      behavior: 'allow',
      updatedInput: input,
      // "Allow for this chat" lasts for this session only: never written to a settings file.
      ...(always && opts.suggestions?.length
        ? {
            updatedPermissions: opts.suggestions.map((u) => ({
              ...(u as Record<string, unknown>),
              destination: 'session',
            })),
          }
        : {}),
    };
  }

  answer(id: string, allow: boolean, always: boolean) {
    this.pending.get(id)?.resolve(allow, always);
  }

  private denyAll() {
    for (const p of this.pending.values()) p.resolve(false, false);
    this.pending.clear();
  }

  /** What an edit would do to the file, for the permission prompt. */
  private async proposedDiff(tool: string, input: Record<string, unknown>) {
    if (!this.cwd || typeof input.file_path !== 'string') return undefined;
    if (!['Edit', 'Write', 'MultiEdit'].includes(tool)) return undefined;
    const file = path.resolve(this.cwd, input.file_path);
    const rel = path.relative(this.cwd, file).split(path.sep).join('/');
    let before: string;
    try {
      if (fs.statSync(file).size > MAX_DIFF_FILE) return undefined;
      before = fs.readFileSync(file, 'utf8');
    } catch {
      before = '';
    }
    let after: string;
    if (tool === 'Write') after = String(input.content ?? '');
    else {
      const edits =
        tool === 'MultiEdit' ? ((input.edits as Array<Record<string, unknown>>) ?? []) : [input];
      after = before;
      for (const e of edits) {
        const from = String(e.old_string ?? '');
        const to = String(e.new_string ?? '');
        if (!from) after = to + after;
        else after = e.replace_all ? after.split(from).join(to) : after.replace(from, () => to);
      }
    }
    return diffOf(before, after, rel.startsWith('..') ? input.file_path : rel);
  }

  stopTurn() {
    if (!this.query) return;
    this.denyAll();
    void this.query.interrupt().catch(() => {});
  }

  private endAgent() {
    const query = this.query;
    this.query = null;
    this.inbox?.end();
    this.inbox = null;
    this.denyAll();
    this.abort?.abort();
    try {
      query?.close();
    } catch (error) {
      this.logger.debug('Claude agent close failed', { error });
    }
    this.setBusy(false);
  }

  end() {
    this.endAgent();
    this.listeners.clear();
  }
}

function resultText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((c: { type?: string; text?: string }) =>
      c.type === 'text' ? (c.text ?? '') : `[${c.type}]`,
    )
    .join('\n');
}

function assistantError(code: string): string {
  switch (code) {
    case 'authentication_failed':
      return 'Anthropic refused the API key. Connect your account again.';
    case 'billing_error':
      return 'Your Anthropic account has no credit left for API use.';
    case 'rate_limit':
      return 'Rate limited by Anthropic; try again in a moment.';
    default:
      return `Claude could not answer (${code}).`;
  }
}

function errorText(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  return text.split('\n')[0]!.slice(0, 500);
}
