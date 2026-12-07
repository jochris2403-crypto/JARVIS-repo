import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  ChatAgentId,
  ChatAttachment,
  ChatChangeAction,
  ChatEvent,
  ChatServerMessage,
  ChatStatus,
  ChatTarget,
} from '@jarvis/shared';
import { AppError } from '../errors/app-error.js';
import type { Logger } from '../lib/logger.js';
import type { GitService } from '../services/git.service.js';
import { ChangeTracker } from './change-tracker.js';
import { AgentLocator } from './cli-agents.js';

const MAX_EVENTS = 4000;
const MAX_CONVERSATIONS = 12;
const MAX_OUTPUT = 6000;
/** Earlier turns repeated to an agent that cannot resume a session (Copilot CLI). */
const RECAP_TURNS = 6;
const RECAP_CHARS = 4000;
/** Tools whose result means files may have changed. */
const WRITING_TOOLS = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit', 'Bash']);

export interface ChatServiceOptions {
  enabled: boolean;
  reason?: string;
  /** Snapshots of each conversation's folder live in `<dataDir>/chat`. */
  dataDir: string;
  git: GitService;
  logger: Logger;
  /** The server's environment: PATH, and STARK_CHAT_*_BIN to point at other binaries. */
  env?: NodeJS.ProcessEnv;
  /** Moves a file to the Trash (undoing a file the agent created). */
  trash: (file: string) => void;
}

const APPEND_PROMPT = [
  'You are working inside F.R.I.D.A.Y., the code editor of the STARK web IDE.',
  'The user reads your replies in a chat panel next to their editor, rendered as Markdown.',
  'Edit files directly with your tools: the editor shows each change and the user keeps or undoes it.',
  'Refer to files by their path relative to the working directory.',
].join(' ');
const MAX_INSTRUCTIONS = 40_000;

/**
 * The prompt addition for one folder: ours, plus the repository's CLAUDE.md read as
 * plain text (the CLI runs without the repository's own settings files).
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

/** A path from the browser, made absolute inside the folder; anything outside is refused. */
export function insideFolder(cwd: string, rel: string): string {
  const abs = path.resolve(cwd, rel);
  const back = path.relative(cwd, abs);
  if (back === '' || back.startsWith('..') || path.isAbsolute(back)) {
    throw new AppError('BAD_REQUEST', `${rel} is not a file in this folder`);
  }
  return abs;
}

const fence = (text: string) => {
  // A fence longer than any run of backticks inside.
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map((m) => m[0].length));
  return '`'.repeat(longest + 1);
};

/**
 * The message the agent gets: what the user typed, then what they attached from the
 * editor, with each file's absolute path and the selected code itself.
 */
export function buildPrompt(
  text: string,
  attachments: ChatAttachment[],
  cwd: string,
): { prompt: string; labels: string[] } {
  if (attachments.length === 0) return { prompt: text, labels: [] };
  const parts: string[] = [];
  const labels: string[] = [];
  for (const a of attachments) {
    const abs = insideFolder(cwd, a.path);
    if (a.kind === 'file') {
      labels.push(a.path);
      if (a.content !== undefined) {
        const f = fence(a.content);
        parts.push(
          `File: ${abs}\n(It has unsaved changes in the editor; this is the editor's text, not what is on disk.)\n${f}\n${a.content}\n${f}`,
        );
      } else {
        parts.push(`File: ${abs}`);
      }
    } else {
      const lines =
        a.fromLine === a.toLine ? `line ${a.fromLine}` : `lines ${a.fromLine}-${a.toLine}`;
      labels.push(`${a.path}:${a.fromLine}${a.toLine !== a.fromLine ? `-${a.toLine}` : ''}`);
      const f = fence(a.text);
      parts.push(`Selection from ${abs}, ${lines}:\n${f}${a.language ?? ''}\n${a.text}\n${f}`);
    }
  }
  return {
    prompt: `${text}\n\n<attached-context>\nThe user attached this from the editor:\n\n${parts.join('\n\n')}\n</attached-context>`,
    labels,
  };
}

/**
 * The chat panel of F.R.I.D.A.Y.: runs the coding agent CLI the user set up (Claude
 * Code or GitHub Copilot CLI), signed in with the user's own account, in the folder.
 * The agent edits files itself; every change it makes waits to be kept or undone.
 */
export class ChatService {
  readonly agents: AgentLocator;
  private readonly conversations = new Map<string, Conversation>();

  constructor(private readonly options: ChatServiceOptions) {
    this.agents = new AgentLocator({ env: options.env });
  }

  async status(force = false): Promise<ChatStatus> {
    return {
      available: this.options.enabled,
      ...(this.options.enabled ? {} : { reason: this.options.reason }),
      agents: this.options.enabled ? await this.agents.all(force) : [],
    };
  }

  private assertAvailable() {
    if (!this.options.enabled) {
      throw new AppError('FORBIDDEN', this.options.reason ?? 'The chat is off on this server');
    }
  }

  conversation(id: string): Conversation | undefined {
    return this.conversations.get(id);
  }

  /** Sends a message, starting the conversation (or moving it to another folder or agent). */
  async send(
    id: string,
    o: {
      target: ChatTarget;
      agent: ChatAgentId;
      model: string;
      text: string;
      attachments: ChatAttachment[];
      allowCommands: boolean;
    },
  ): Promise<Conversation> {
    this.assertAvailable();
    const agent = await this.agents.status(o.agent);
    if (!agent.command) {
      throw new AppError('CONFLICT', `${agent.label} is not installed on this machine`);
    }
    if (agent.signedIn === false) {
      throw new AppError(
        'CONFLICT',
        `${agent.label} is not signed in. Run \`${agent.loginCommand}\` in the terminal.`,
      );
    }
    const ctx = await this.options.git.context(o.target.repoId, o.target.worktree ?? undefined);
    const { prompt, labels } = buildPrompt(o.text, o.attachments, ctx.cwd);
    let conv = this.conversations.get(id);
    if (!conv) {
      this.evict();
      conv = new Conversation(id, {
        logger: this.options.logger,
        snapshots: path.join(this.options.dataDir, 'chat', id),
        trash: this.options.trash,
      });
      this.conversations.set(id, conv);
    }
    conv.send({
      agent: o.agent,
      command: agent.command,
      // On a subscription, the CLI's cost figure is not what the user pays.
      showCost: agent.authMethod !== 'claude.ai',
      env: this.agents.env(),
      cwd: ctx.cwd,
      model: o.model,
      text: o.text,
      prompt,
      labels,
      allowCommands: o.allowCommands,
    });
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

  stop() {
    for (const id of [...this.conversations.keys()]) this.close(id);
  }
}

interface TurnInput {
  agent: ChatAgentId;
  command: string;
  showCost: boolean;
  env: Record<string, string>;
  cwd: string;
  model: string;
  text: string;
  prompt: string;
  labels: string[];
  allowCommands: boolean;
}

/** One running agent CLI: Claude Code stays up between turns, Copilot runs once per turn. */
interface Runner {
  readonly key: string;
  turn(prompt: string): void;
  stop(): void;
  end(): void;
}

interface RunnerHost {
  handle(message: Record<string, unknown>): void;
  text(id: string, delta: string): void;
  finished(error: string | null, costUsd: number | null): void;
  sessionId: string | null;
}

/** Lines of JSON from a child's stdout. */
function onLines(child: ChildProcess, each: (line: string) => void) {
  let buffer = '';
  child.stdout!.setEncoding('utf8');
  child.stdout!.on('data', (chunk: string) => {
    buffer += chunk;
    let nl: number;
    while ((nl = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (line) each(line);
    }
  });
}

function tail(child: ChildProcess): () => string {
  let err = '';
  child.stderr?.setEncoding('utf8');
  child.stderr?.on('data', (d: string) => (err = (err + d).slice(-4000)));
  return () => err.trim().split('\n').slice(-3).join('\n');
}

/** Claude Code in print mode, reading messages from stdin and streaming JSON events. */
class ClaudeRunner implements Runner {
  private child: ChildProcess;
  private stopping = false;
  private inTurn = false;

  constructor(
    readonly key: string,
    o: TurnInput,
    private readonly host: RunnerHost,
    logger: Logger,
  ) {
    const args = [
      '-p',
      '--input-format',
      'stream-json',
      '--output-format',
      'stream-json',
      '--verbose',
      '--include-partial-messages',
      // Edits need no question: each one waits in the editor to be kept or undone.
      '--permission-mode',
      'acceptEdits',
      // The user's own settings only: a cloned repository's .claude/settings.json could
      // otherwise add hooks or an env the user never agreed to. CLAUDE.md is sent as text.
      '--setting-sources',
      'user',
      '--strict-mcp-config',
      '--append-system-prompt',
      promptFor(o.cwd),
      ...(o.model !== 'default' ? ['--model', o.model] : []),
      ...(o.allowCommands ? ['--allowedTools', 'Bash'] : []),
      ...(host.sessionId ? ['--resume', host.sessionId] : []),
    ];
    this.child = spawn(o.command, args, {
      cwd: o.cwd,
      env: o.env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    const err = tail(this.child);
    onLines(this.child, (line) => {
      let m: Record<string, unknown>;
      try {
        m = JSON.parse(line) as Record<string, unknown>;
      } catch {
        return;
      }
      if (m.type === 'result') this.inTurn = false;
      host.handle(m);
    });
    this.child.on('error', (error) => {
      logger.warn('Chat agent failed to start', { error });
      if (this.inTurn) host.finished(`Could not run Claude Code: ${error.message}`, null);
      this.inTurn = false;
    });
    this.child.on('exit', (code) => {
      if (!this.inTurn) return;
      this.inTurn = false;
      host.finished(
        this.stopping ? 'Stopped' : err() || `Claude Code exited with code ${code}`,
        null,
      );
    });
    this.child.stdin!.on('error', () => {});
  }

  get alive() {
    return this.child.exitCode === null && this.child.signalCode === null && !this.child.killed;
  }

  turn(prompt: string) {
    this.inTurn = true;
    this.child.stdin!.write(
      `${JSON.stringify({
        type: 'user',
        message: { role: 'user', content: prompt },
        parent_tool_use_id: null,
        session_id: this.host.sessionId ?? '',
      })}\n`,
    );
  }

  stop() {
    if (!this.inTurn) return;
    // The SDK's interrupt; the process is ended if it does not stop by itself.
    this.child.stdin!.write(
      `${JSON.stringify({
        type: 'control_request',
        request_id: randomUUID(),
        request: { subtype: 'interrupt' },
      })}\n`,
    );
    const timer = setTimeout(() => {
      if (this.inTurn) {
        this.stopping = true;
        this.child.kill('SIGTERM');
      }
    }, 3000);
    timer.unref();
  }

  end() {
    this.stopping = true;
    this.inTurn = false;
    this.child.stdin!.end();
    this.child.kill('SIGTERM');
  }
}

/** GitHub Copilot CLI: one `copilot -p` per turn, its plain-text answer streamed. */
class CopilotRunner implements Runner {
  private child: ChildProcess | null = null;
  private turns = 0;
  private stopping = false;

  constructor(
    readonly key: string,
    private readonly o: TurnInput,
    private readonly host: RunnerHost,
  ) {}

  turn(prompt: string) {
    const o = this.o;
    const id = `copilot-${++this.turns}`;
    this.stopping = false;
    const args = [
      '-p',
      prompt,
      '-s',
      '--no-ask-user',
      ...(o.allowCommands ? ['--allow-all-tools'] : ['--allow-tool=write', '--allow-tool=read']),
      ...(o.model !== 'default' ? [`--model=${o.model}`] : []),
    ];
    const child = spawn(o.command, args, {
      cwd: o.cwd,
      env: o.env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    this.child = child;
    const err = tail(child);
    child.stdout!.setEncoding('utf8');
    child.stdout!.on('data', (chunk: string) => this.host.text(id, chunk));
    let finished = false;
    const finish = (error: string | null) => {
      if (finished) return;
      finished = true;
      this.child = null;
      this.host.finished(error, null);
    };
    child.on('error', (error) => finish(`Could not run Copilot CLI: ${error.message}`));
    child.on('exit', (code) =>
      finish(
        this.stopping ? 'Stopped' : code === 0 ? null : err() || `Copilot CLI exited with ${code}`,
      ),
    );
  }

  stop() {
    this.stopping = true;
    this.child?.kill('SIGTERM');
  }

  end() {
    this.stop();
  }
}

/** One chat: an agent, its history, the changes waiting for review, and who watches. */
export class Conversation {
  readonly events: ChatEvent[] = [];
  busy = false;
  sessionId: string | null = null;
  private readonly listeners = new Set<(m: ChatServerMessage) => void>();
  private runner: Runner | null = null;
  private tracker: ChangeTracker | null = null;
  private messageId = '';
  private queue: TurnInput[] = [];
  private current: TurnInput | null = null;
  private capturing: ReturnType<typeof setTimeout> | null = null;
  private readonly recap: { user: string; reply: string }[] = [];
  private reply = '';

  constructor(
    readonly id: string,
    private readonly o: {
      logger: Logger;
      snapshots: string;
      trash: (file: string) => void;
    },
  ) {}

  watch(listener: (m: ChatServerMessage) => void): () => void {
    this.listeners.add(listener);
    listener({ t: 'history', conversation: this.id, events: [...this.events], busy: this.busy });
    void this.publishChanges(listener);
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
    if (event.kind === 'text') this.reply += event.delta;
    this.broadcast({ t: 'event', conversation: this.id, event });
  }

  private setBusy(busy: boolean) {
    if (this.busy === busy) return;
    this.busy = busy;
    this.broadcast({ t: 'busy', conversation: this.id, busy });
  }

  private async publishChanges(only?: (m: ChatServerMessage) => void) {
    if (!this.tracker) return;
    try {
      const files = await this.tracker.changes();
      const m: ChatServerMessage = { t: 'changes', conversation: this.id, files };
      if (only) only(m);
      else this.broadcast(m);
    } catch (error) {
      this.o.logger.debug('Chat changes failed', { error });
    }
  }

  /** Snapshots after the agent wrote; quick writes in a row are taken together. */
  private scheduleCapture() {
    if (this.capturing) clearTimeout(this.capturing);
    this.capturing = setTimeout(() => {
      this.capturing = null;
      void this.tracker
        ?.capture()
        .then(() => this.publishChanges())
        .catch((error: unknown) => this.o.logger.debug('Chat snapshot failed', { error }));
    }, 300);
  }

  send(o: TurnInput) {
    this.emit({
      kind: 'user',
      text: o.text,
      ...(o.labels.length ? { attachments: o.labels } : {}),
    });
    // One turn at a time: each starts from a snapshot of the folder.
    if (this.busy) this.queue.push(o);
    else void this.start(o);
    this.setBusy(true);
  }

  private async start(o: TurnInput) {
    this.current = o;
    this.reply = '';
    this.setBusy(true);
    if (this.tracker && this.tracker.cwd !== o.cwd) {
      // Another folder: its changes were reviewed or stay as they are on disk.
      this.tracker.dispose();
      this.tracker = null;
    }
    this.tracker ??= new ChangeTracker(o.cwd, { dir: this.o.snapshots, trash: this.o.trash });
    try {
      await this.tracker.begin();
    } catch (error) {
      this.o.logger.warn('Chat snapshot failed', { error });
      this.emit({
        kind: 'error',
        message: `Changes cannot be tracked for review in this folder: ${errorText(error)}`,
      });
    }
    const key = [o.agent, o.cwd, o.model, o.allowCommands, o.command].join('|');
    // Another agent, folder, model or permission, or a Claude Code that exited: a new
    // process (Claude Code resumes the same session, so the conversation goes on).
    if (
      this.runner &&
      (this.runner.key !== key || (this.runner instanceof ClaudeRunner && !this.runner.alive))
    ) {
      this.endRunner();
    }
    if (!this.runner) {
      this.runner =
        o.agent === 'claude'
          ? new ClaudeRunner(key, o, this, this.o.logger)
          : new CopilotRunner(key, o, this);
      if (o.agent === 'copilot')
        this.emit({ kind: 'ready', agent: 'copilot', model: o.model, cwd: o.cwd });
    }
    this.runner.turn(o.agent === 'copilot' ? this.withRecap(o.prompt) : o.prompt);
  }

  /** Copilot CLI cannot resume a session from here: the last turns go with the prompt. */
  private withRecap(prompt: string): string {
    if (this.recap.length === 0) return prompt;
    const lines = this.recap
      .slice(-RECAP_TURNS)
      .map(
        (t) =>
          `User: ${t.user.slice(0, RECAP_CHARS)}\nYou answered: ${t.reply.slice(0, RECAP_CHARS)}`,
      );
    return `Earlier in this conversation:\n\n${lines.join('\n\n')}\n\nNow:\n\n${prompt}`;
  }

  // RunnerHost
  text(id: string, delta: string) {
    this.emit({ kind: 'text', id, delta });
  }

  finished(error: string | null, costUsd: number | null) {
    const turn = this.current;
    this.current = null;
    if (turn) this.recap.push({ user: turn.text, reply: this.reply });
    if (this.capturing) clearTimeout(this.capturing);
    this.capturing = null;
    const after = this.tracker?.capture().catch((e: unknown) => {
      this.o.logger.debug('Chat snapshot failed', { error: e });
    });
    void Promise.resolve(after).then(async () => {
      this.emit({ kind: 'done', costUsd: turn?.showCost ? costUsd : null, error });
      await this.publishChanges();
      const next = this.queue.shift();
      if (next) void this.start(next);
      else this.setBusy(false);
    });
  }

  handle(m: Record<string, unknown>) {
    const parent = m.parent_tool_use_id ?? null;
    switch (m.type) {
      case 'system': {
        if (m.subtype !== 'init') return;
        if (typeof m.session_id === 'string') this.sessionId = m.session_id;
        this.emit({
          kind: 'ready',
          agent: 'claude',
          model: String(m.model ?? this.current?.model ?? ''),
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
          const id = String(block.tool_use_id);
          const tool = [...this.events]
            .reverse()
            .find(
              (e): e is Extract<ChatEvent, { kind: 'tool' }> => e.kind === 'tool' && e.id === id,
            );
          this.emit({
            kind: 'toolResult',
            id,
            ok: block.is_error !== true,
            output: resultText(block.content).slice(0, MAX_OUTPUT),
          });
          if (tool && WRITING_TOOLS.has(tool.name) && block.is_error !== true)
            this.scheduleCapture();
        }
        return;
      }
      case 'result': {
        const denials = Array.isArray(m.permission_denials)
          ? (m.permission_denials as Array<{ tool_name?: unknown; tool_input?: unknown }>)
          : [];
        if (denials.length) {
          this.emit({
            kind: 'denied',
            tools: denials.slice(0, 10).map((d) => ({
              name: String(d.tool_name ?? 'tool'),
              detail: describeInput(d.tool_input),
            })),
          });
        }
        const cost = typeof m.total_cost_usd === 'number' ? m.total_cost_usd : null;
        const errors = Array.isArray(m.errors) ? (m.errors as unknown[]).map(String) : [];
        const failed = m.subtype !== 'success' || m.is_error === true;
        this.finished(
          failed
            ? (errors[0] ?? (typeof m.result === 'string' ? m.result : String(m.subtype)))
            : null,
          cost,
        );
        return;
      }
      default:
        return;
    }
  }

  /** Keep or undo: one change, one file, or everything. */
  async resolve(action: ChatChangeAction, file: string | null, hunk: string | null) {
    if (!this.tracker) throw new AppError('NOT_FOUND', 'There are no changes to review');
    try {
      await this.tracker.resolve(action, file, hunk);
    } finally {
      await this.publishChanges();
    }
  }

  stopTurn() {
    this.queue = [];
    this.runner?.stop();
  }

  private endRunner() {
    const runner = this.runner;
    this.runner = null;
    try {
      runner?.end();
    } catch (error) {
      this.o.logger.debug('Chat agent end failed', { error });
    }
  }

  end() {
    this.queue = [];
    this.endRunner();
    this.tracker?.dispose();
    this.tracker = null;
    this.listeners.clear();
  }
}

function describeInput(input: unknown): string {
  if (!input || typeof input !== 'object') return '';
  const i = input as Record<string, unknown>;
  const value = i.command ?? i.file_path ?? i.url ?? i.pattern ?? '';
  return String(value).slice(0, 300);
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
      return 'The agent is not signed in. Run `claude auth login` in the terminal, then try again.';
    case 'billing_error':
      return 'Your account has no usage left for now.';
    case 'rate_limit':
      return 'Rate limited; try again in a moment.';
    default:
      return `The agent could not answer (${code}).`;
  }
}

function errorText(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  return text.split('\n')[0]!.slice(0, 500);
}
