import { spawn } from 'node:child_process';
import { AppError } from '../errors/app-error.js';

export interface GitRunOptions {
  cwd: string;
  /** Written to stdin, then closed. */
  input?: string;
  /** Extra environment for this command (e.g. a sequence editor). */
  env?: Record<string, string>;
  timeoutMs?: number;
  /** Exit codes that are not errors (e.g. 1 for `diff --no-index`, or a stopped rebase). */
  okCodes?: readonly number[];
  /** Largest stdout kept, in bytes; output past it is dropped and `truncated` is set. */
  maxOutputBytes?: number;
  signal?: AbortSignal;
  /** Receives stderr as it arrives (progress of clone, fetch, push). */
  onStderr?: (chunk: string) => void;
}

export interface GitRunResult {
  code: number;
  stdout: string;
  stderr: string;
  truncated: boolean;
}

export const DEFAULT_GIT_TIMEOUT_MS = 60_000;
const DEFAULT_MAX_OUTPUT = 32 * 1024 * 1024;

/**
 * Options set on every command: machine-readable paths, no colour, and the
 * `ext::` transport (which runs arbitrary commands) disabled.
 */
const BASE_ARGS = [
  '-c',
  'core.quotepath=off',
  '-c',
  'color.ui=false',
  '-c',
  'protocol.ext.allow=never',
  '-c',
  'advice.detachedHead=false',
];

/**
 * The environment git runs with. Git must never wait for a human: no terminal
 * prompts, ssh in batch mode, no pager, and editors that accept what git
 * prepared ("true" exits 0 and leaves the file as it is).
 */
export function gitEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  return {
    ...process.env,
    GIT_TERMINAL_PROMPT: '0',
    GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND ?? 'ssh -o BatchMode=yes',
    GIT_ASKPASS: '',
    SSH_ASKPASS: '',
    GIT_PAGER: 'cat',
    PAGER: 'cat',
    GIT_EDITOR: 'true',
    GIT_SEQUENCE_EDITOR: 'true',
    GIT_MERGE_AUTOEDIT: 'no',
    LC_ALL: 'C',
    LANG: 'C',
    ...extra,
  };
}

/**
 * Runs `git <args>` without a shell. Arguments are passed as an array, so no
 * value can be interpreted as shell syntax; callers put `--` before paths.
 * Throws GIT_FAILED with git's own message on an unexpected exit code.
 */
export function runGit(args: readonly string[], options: GitRunOptions): Promise<GitRunResult> {
  const {
    cwd,
    input,
    env,
    timeoutMs = DEFAULT_GIT_TIMEOUT_MS,
    okCodes = [0],
    maxOutputBytes = DEFAULT_MAX_OUTPUT,
    signal,
    onStderr,
  } = options;

  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn('git', [...BASE_ARGS, ...args], {
        cwd,
        env: gitEnv(env),
        shell: false,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });
    } catch (error) {
      reject(unavailable(error));
      return;
    }

    const out: Buffer[] = [];
    let outBytes = 0;
    let truncated = false;
    const err: Buffer[] = [];
    let errBytes = 0;
    let timedOut = false;
    let aborted = false;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
    }, timeoutMs);
    const onAbort = () => {
      aborted = true;
      child.kill('SIGTERM');
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    child.stdout.on('data', (chunk: Buffer) => {
      if (outBytes >= maxOutputBytes) {
        truncated = true;
        return;
      }
      const room = maxOutputBytes - outBytes;
      if (chunk.length > room) {
        out.push(chunk.subarray(0, room));
        outBytes = maxOutputBytes;
        truncated = true;
      } else {
        out.push(chunk);
        outBytes += chunk.length;
      }
    });
    child.stderr.on('data', (chunk: Buffer) => {
      if (errBytes < 1024 * 1024) {
        err.push(chunk);
        errBytes += chunk.length;
      }
      onStderr?.(chunk.toString('utf8'));
    });
    child.stdin.on('error', () => {
      // The command may exit before reading its input; that is reported through its exit code.
    });
    if (input !== undefined) child.stdin.end(input);
    else child.stdin.end();

    child.on('error', (error) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      reject(unavailable(error));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      const stdout = Buffer.concat(out).toString('utf8');
      const stderr = Buffer.concat(err).toString('utf8');
      if (aborted) {
        reject(new AppError('QUERY_CANCELLED', 'The Git command was cancelled'));
        return;
      }
      if (timedOut) {
        reject(
          new AppError('GIT_FAILED', `git ${args[0]} did not finish within ${timeoutMs / 1000}s`),
        );
        return;
      }
      const exit = code ?? -1;
      if (!okCodes.includes(exit)) {
        reject(gitFailure(args, stderr || stdout, exit));
        return;
      }
      resolve({ code: exit, stdout, stderr, truncated });
    });
  });
}

function unavailable(error: unknown): AppError {
  const code = (error as NodeJS.ErrnoException).code;
  if (code === 'ENOENT') {
    return new AppError(
      'GIT_UNAVAILABLE',
      'Git is not installed on the server (or not on its PATH)',
    );
  }
  return new AppError('GIT_FAILED', 'Git could not be started', { cause: error });
}

/** Turns git's stderr into a readable message; known situations get a clearer one. */
export function gitFailure(args: readonly string[], output: string, exitCode: number): AppError {
  const text = output.trim();
  if (/detected dubious ownership/i.test(text)) {
    return new AppError(
      'GIT_FAILED',
      'Git refuses this folder because it belongs to another user ("dubious ownership"). ' +
        'Run the server as the folder’s owner, or add it to safe.directory in the server user’s git config.',
      { details: { exitCode, output: text } },
    );
  }
  if (/Please tell me who you are|unable to auto-detect email address/i.test(text)) {
    return new AppError(
      'GIT_FAILED',
      'Git does not know who you are. Set your name and email (Changes → identity) and try again.',
      { details: { exitCode, output: text, reason: 'identity' } },
    );
  }
  if (
    /terminal prompts disabled|could not read Username|Permission denied \(publickey/i.test(text)
  ) {
    return new AppError(
      'GIT_FAILED',
      'The remote asked for credentials. Set up an SSH key or a credential helper for the server’s user, then try again.',
      { details: { exitCode, output: text, reason: 'auth' } },
    );
  }
  const lines = text
    .split('\n')
    .map((l) => l.replace(/^(fatal|error): /, '').trim())
    .filter(Boolean);
  const message = lines.slice(0, 6).join('\n') || `git ${args[0]} failed (exit ${exitCode})`;
  return new AppError('GIT_FAILED', message, { details: { exitCode, output: text } });
}

/** Rejects values that git would read as an option, before they reach a command line. */
export function assertNotOption(value: string, what: string): void {
  if (value.startsWith('-')) throw new AppError('BAD_REQUEST', `${what} cannot start with "-"`);
}

/**
 * Serialises commands that change a repository: two at once would fight over
 * `index.lock`. Reads don't queue.
 */
export class RepoLocks {
  private readonly tails = new Map<string, Promise<unknown>>();

  run<T>(key: string, task: () => Promise<T>): Promise<T> {
    const previous = this.tails.get(key) ?? Promise.resolve();
    const next = previous.then(task, task);
    const tail = next.catch(() => undefined);
    this.tails.set(key, tail);
    void tail.then(() => {
      if (this.tails.get(key) === tail) this.tails.delete(key);
    });
    return next;
  }
}
