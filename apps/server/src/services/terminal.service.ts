import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import type { TerminalInfo, TerminalServerMessage, TerminalSession } from '@jarvis/shared';
import { AppError } from '../errors/app-error.js';

/** The part of node-pty's `IPty` the terminal uses. */
export interface Pty {
  readonly pid: number;
  /** Name of the foreground process (the shell when idle). */
  readonly process: string;
  onData(listener: (data: string) => void): { dispose(): void };
  onExit(listener: (event: { exitCode: number }) => void): { dispose(): void };
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(signal?: string): void;
}

export interface PtyModule {
  spawn(
    file: string,
    args: string[],
    options: {
      name: string;
      cols: number;
      rows: number;
      cwd: string;
      env: Record<string, string>;
    },
  ): Pty;
}

/**
 * Loads node-pty, which is an optional native module: when it is missing (the portable
 * build, an unsupported platform) the terminal reports itself unavailable instead.
 */
export function loadNodePty(): PtyModule | null {
  try {
    const require = createRequire(import.meta.url);
    const dir = path.dirname(require.resolve('node-pty/package.json'));
    // npm can skip the package's install script, which leaves the prebuilt
    // spawn-helper without its executable bit (posix_spawnp then fails).
    for (const helper of [
      path.join(dir, 'prebuilds', `${process.platform}-${process.arch}`, 'spawn-helper'),
      path.join(dir, 'build', 'Release', 'spawn-helper'),
    ]) {
      try {
        const mode = fs.statSync(helper).mode;
        if ((mode & 0o111) === 0) fs.chmodSync(helper, mode | 0o755);
      } catch {
        // Not present for this platform.
      }
    }
    return require('node-pty') as PtyModule;
  } catch {
    return null;
  }
}

/** Something that receives a session's frames: one browser tab's socket. */
export interface TerminalListener {
  send(message: TerminalServerMessage): void;
  close(): void;
}

interface Session {
  info: TerminalSession;
  pty: Pty;
  /** Runs a command (a task) rather than an interactive shell. */
  task: boolean;
  /** Names the foreground process has when the shell itself is idle. */
  idleNames: Set<string>;
  /** Recent output, replayed to a socket that attaches later. */
  chunks: string[];
  size: number;
  /** Current terminal size, so output is replayed at the width it was written for. */
  cols: number;
  rows: number;
  listeners: Set<TerminalListener>;
  busySince: number | null;
  /** The last busy process, named in the `done` frame. */
  lastBusy: string | null;
  poll: ReturnType<typeof setInterval>;
  reap: ReturnType<typeof setTimeout> | null;
}

export interface TerminalServiceOptions {
  enabled: boolean;
  /** Shown when the terminal is off. */
  reason?: string;
  loadPty?: () => PtyModule | null;
  /** Added to every new shell's environment (e.g. how to reach the Claude Code bridge). */
  extraEnv?: () => Record<string, string>;
  shell?: string;
  maxSessions?: number;
  /** Characters of output kept per session for replay. */
  replayChars?: number;
  /** A session no browser is attached to is closed after this long. */
  detachedTtlMs?: number;
  pollMs?: number;
  now?: () => number;
}

/** A `Pty` over plain pipes, for running a task when node-pty is not installed. */
function pipePty(
  file: string,
  args: string[],
  options: { cwd: string; env: Record<string, string> },
): Pty {
  const child = spawn(file, args, {
    cwd: options.cwd,
    env: options.env,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const name = path.basename(file);
  return {
    pid: child.pid ?? 0,
    get process() {
      return name;
    },
    onData(listener) {
      const relay = (chunk: Buffer) => listener(chunk.toString('utf8').replace(/\r?\n/g, '\r\n'));
      child.stdout.on('data', relay);
      child.stderr.on('data', relay);
      return {
        dispose: () => {
          child.stdout.off('data', relay);
          child.stderr.off('data', relay);
        },
      };
    },
    onExit(listener) {
      let done = false;
      const finish = (code: number | null) => {
        if (done) return;
        done = true;
        listener({ exitCode: code ?? 1 });
      };
      child.on('close', finish);
      child.on('error', () => finish(1));
      return { dispose: () => child.off('close', finish) };
    },
    write(data) {
      child.stdin.write(data);
    },
    resize() {
      // Pipes have no size.
    },
    kill(signal) {
      child.kill((signal as NodeJS.Signals | undefined) ?? 'SIGTERM');
    },
  };
}

/** Markers of a Claude Code session that may have started JARVIS (one is a secret). */
const CLAUDE_SESSION_KEYS = new Set([
  'CLAUDECODE',
  'CLAUDE_CODE_ENTRYPOINT',
  'CLAUDE_CODE_CHILD_SESSION',
  'CLAUDE_CODE_MESSAGING_TOKEN',
  'CLAUDE_CODE_SSE_PORT',
]);

/**
 * The shell's environment: the server's, minus what JARVIS and npm added. `npm run`
 * exports `EDITOR=vi` (which makes zsh start in vi mode, so Esc / Option+Backspace stop
 * editing the line) and prepends its `node_modules/.bin` folders to PATH.
 */
export function shellEnv(source: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const underNpm = Boolean(source.npm_lifecycle_event || source.npm_execpath);
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(source)) {
    if (value === undefined) continue;
    if (/^(JARVIS_|npm_)/i.test(key) || key === 'INIT_CWD' || key === 'NODE_OPTIONS') continue;
    // A Claude Code session that started JARVIS must not look like the parent of the shell's.
    if (CLAUDE_SESSION_KEYS.has(key)) continue;
    env[key] = value;
  }
  if (underNpm) {
    // npm fills in its default editor when none was set; the user's shell sets its own.
    const npmDefault = process.platform === 'win32' ? 'notepad.exe' : 'vi';
    for (const key of ['EDITOR', 'VISUAL'] as const) {
      if (env[key] === npmDefault || (env[key] && env[key] === source.npm_config_editor))
        delete env[key];
    }
    if (env.PATH) {
      env.PATH = env.PATH.split(path.delimiter)
        .filter((dir) => !/[\\/]node_modules[\\/]\.bin$|[\\/]@npmcli[\\/]run-script[\\/]/.test(dir))
        .join(path.delimiter);
    }
  }
  env.TERM = 'xterm-256color';
  env.COLORTERM = 'truecolor';
  env.TERM_PROGRAM = 'STARK';
  env.LANG ??= 'en_US.UTF-8';
  return env;
}

function defaultShell(): string {
  if (process.platform === 'win32') return process.env.COMSPEC ?? 'powershell.exe';
  return process.env.SHELL || (fs.existsSync('/bin/zsh') ? '/bin/zsh' : '/bin/bash');
}

/**
 * Shells for F.R.I.D.A.Y.'s terminal. Each session outlives the socket that opened it,
 * so a page reload or a switch to another module reattaches to the same shell and
 * replays its recent output.
 */
export class TerminalService {
  private readonly sessions = new Map<string, Session>();
  private pty: PtyModule | null | undefined;
  private readonly shell: string;
  private readonly maxSessions: number;
  private readonly replayChars: number;
  private readonly detachedTtlMs: number;
  private readonly pollMs: number;
  private readonly now: () => number;

  private extraEnv: () => Record<string, string>;

  constructor(private readonly options: TerminalServiceOptions) {
    this.extraEnv = options.extraEnv ?? (() => ({}));
    this.shell = options.shell ?? defaultShell();
    this.maxSessions = options.maxSessions ?? 8;
    this.replayChars = options.replayChars ?? 200_000;
    this.detachedTtlMs = options.detachedTtlMs ?? 60 * 60_000;
    this.pollMs = options.pollMs ?? 400;
    this.now = options.now ?? Date.now;
  }

  private module(): PtyModule | null {
    if (this.pty === undefined) this.pty = (this.options.loadPty ?? loadNodePty)();
    return this.pty;
  }

  private unavailableReason(): string | null {
    if (!this.options.enabled) return this.options.reason ?? 'The terminal is turned off.';
    if (!this.module()) {
      return 'The terminal needs the node-pty module, which is not installed in this build.';
    }
    return null;
  }

  info(): TerminalInfo {
    const reason = this.unavailableReason();
    return {
      available: reason === null,
      ...(reason ? { reason } : { shell: this.shell }),
      maxSessions: this.maxSessions,
      sessions: reason ? [] : [...this.sessions.values()].map((s) => ({ ...s.info })),
    };
  }

  create(input: {
    repoId: string;
    cwd: string;
    cols: number;
    rows: number;
    /** Runs this command line (in a login shell) instead of an interactive shell: a task. */
    command?: string;
    env?: Record<string, string>;
    /** The tab's name (a task's label). */
    title?: string;
    onExit?: (exitCode: number) => void;
  }): TerminalSession {
    const isTask = input.command !== undefined;
    // A task needs no pseudo-terminal module: it falls back to plain pipes.
    const reason = isTask
      ? this.options.enabled
        ? null
        : (this.options.reason ?? 'The terminal is turned off.')
      : this.unavailableReason();
    if (reason) throw new AppError('FORBIDDEN', reason);
    // Tasks end on their own, so they do not count against the limit.
    const shells = [...this.sessions.values()].filter((s) => !s.task).length;
    if (!isTask && shells >= this.maxSessions) {
      throw new AppError(
        'CONFLICT',
        `At most ${this.maxSessions} terminals can be open; close one first`,
      );
    }
    const args = isTask
      ? process.platform === 'win32'
        ? ['/d', '/s', '/c', input.command!]
        : ['-l', '-c', input.command!]
      : process.platform === 'win32'
        ? []
        : ['-l'];
    const file =
      isTask && process.platform === 'win32' ? (process.env.COMSPEC ?? 'cmd.exe') : this.shell;
    const spawnOptions = {
      name: 'xterm-256color',
      cols: input.cols,
      rows: input.rows,
      cwd: input.cwd,
      env: { ...shellEnv(), ...this.extraEnv(), ...(input.env ?? {}) },
    };
    const module = this.module();
    const pty = module ? module.spawn(file, args, spawnOptions) : pipePty(file, args, spawnOptions);
    const base = path.basename(this.shell).replace(/\.exe$/i, '');
    const session: Session = {
      info: {
        id: randomUUID(),
        repoId: input.repoId,
        cwd: input.cwd,
        shell: this.shell,
        process: base,
        busy: false,
        createdAt: new Date(this.now()).toISOString(),
        exitCode: null,
        ...(input.title ? { title: input.title } : {}),
      },
      pty,
      task: isTask,
      // A task is busy until it exits.
      idleNames: isTask ? new Set<string>() : new Set([base, `-${base}`, 'login']),
      chunks: [],
      size: 0,
      cols: input.cols,
      rows: input.rows,
      listeners: new Set(),
      busySince: null,
      lastBusy: null,
      poll: setInterval(() => this.pollProcess(session), this.pollMs),
      reap: null,
    };
    session.poll.unref?.();
    pty.onData((data) => {
      session.chunks.push(data);
      session.size += data.length;
      this.trim(session);
      this.broadcast(session, { t: 'out', d: data });
    });
    pty.onExit(({ exitCode }) => {
      clearInterval(session.poll);
      session.info.exitCode = exitCode;
      session.info.busy = false;
      this.broadcast(session, { t: 'exit', code: exitCode });
      if (session.listeners.size === 0) this.scheduleReap(session, 5 * 60_000);
      try {
        input.onExit?.(exitCode);
      } catch {
        // The listener's own failure must not break the terminal.
      }
    });
    this.sessions.set(session.info.id, session);
    this.scheduleReap(session, this.detachedTtlMs);
    return { ...session.info };
  }

  /** Keeps the replay buffer under its cap, cutting at a line break where possible. */
  private trim(session: Session) {
    while (session.size > this.replayChars && session.chunks.length > 1) {
      session.size -= session.chunks.shift()!.length;
    }
    if (session.size > this.replayChars && session.chunks.length === 1) {
      const only = session.chunks[0]!;
      let cut = only.length - this.replayChars;
      const nl = only.indexOf('\n', cut);
      if (nl >= 0 && nl - cut < 4096) cut = nl + 1;
      session.chunks[0] = only.slice(cut);
      session.size = session.chunks[0].length;
    }
  }

  private pollProcess(session: Session) {
    if (session.info.exitCode !== null) return;
    let name: string;
    try {
      name = session.pty.process || session.info.process;
    } catch {
      return;
    }
    name = path.basename(name);
    if (name === session.info.process) return;
    const busy = !session.idleNames.has(name);
    const wasBusy = session.info.busy;
    session.info.process = name;
    session.info.busy = busy;
    this.broadcast(session, { t: 'state', process: name, busy });
    if (busy && !wasBusy) session.busySince = this.now();
    if (!busy && wasBusy && session.busySince !== null) {
      this.broadcast(session, {
        t: 'done',
        process: session.lastBusy ?? name,
        ms: this.now() - session.busySince,
      });
      session.busySince = null;
    }
    if (busy) session.lastBusy = name;
  }

  private broadcast(session: Session, message: TerminalServerMessage) {
    for (const listener of session.listeners) {
      try {
        listener.send(message);
      } catch {
        // A closing socket; it detaches itself.
      }
    }
  }

  private scheduleReap(session: Session, ms: number) {
    if (session.reap) clearTimeout(session.reap);
    session.reap = setTimeout(() => this.kill(session.info.id), ms);
    session.reap.unref?.();
  }

  has(id: string): boolean {
    return this.sessions.has(id);
  }

  /** Attaches a socket: replays recent output, then streams. Returns the detach function. */
  attach(id: string, listener: TerminalListener): () => void {
    const session = this.sessions.get(id);
    if (!session) throw new AppError('NOT_FOUND', 'That terminal is no longer running');
    if (session.reap) clearTimeout(session.reap);
    session.reap = null;
    session.listeners.add(listener);
    listener.send({
      t: 'replay',
      d: session.chunks.join(''),
      cols: session.cols,
      rows: session.rows,
    });
    listener.send({ t: 'state', process: session.info.process, busy: session.info.busy });
    if (session.info.exitCode !== null) listener.send({ t: 'exit', code: session.info.exitCode });
    return () => {
      session.listeners.delete(listener);
      if (session.listeners.size === 0 && this.sessions.has(id)) {
        this.scheduleReap(
          session,
          session.info.exitCode === null ? this.detachedTtlMs : 5 * 60_000,
        );
      }
    };
  }

  /** Sets what is added to the environment of shells started from now on. */
  setExtraEnv(extraEnv: () => Record<string, string>) {
    this.extraEnv = extraEnv;
  }

  write(id: string, data: string) {
    const session = this.sessions.get(id);
    if (session && session.info.exitCode === null) session.pty.write(data);
  }

  resize(id: string, cols: number, rows: number) {
    const session = this.sessions.get(id);
    if (!session || session.info.exitCode !== null) return;
    try {
      session.pty.resize(cols, rows);
      session.cols = cols;
      session.rows = rows;
    } catch {
      // The process exited between the check and the call.
    }
  }

  kill(id: string): boolean {
    const session = this.sessions.get(id);
    if (!session) return false;
    this.sessions.delete(id);
    clearInterval(session.poll);
    if (session.reap) clearTimeout(session.reap);
    if (session.info.exitCode === null) {
      try {
        session.pty.kill(process.platform === 'win32' ? undefined : 'SIGHUP');
      } catch {
        // Already gone.
      }
    }
    for (const listener of session.listeners) listener.close();
    session.listeners.clear();
    return true;
  }

  /** Ends every shell (server shutdown). */
  shutdown() {
    for (const id of [...this.sessions.keys()]) this.kill(id);
  }
}
