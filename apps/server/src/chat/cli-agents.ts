import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CHAT_AGENTS, type ChatAgentId, type ChatAgentStatus } from '@jarvis/shared';
import { shellEnv } from '../services/terminal.service.js';

/** How long a detection result is reused before the CLI is asked again. */
const CACHE_MS = 15_000;
const PROBE_TIMEOUT_MS = 10_000;

function isExecutable(file: string): boolean {
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

/** Runs a probe; a non-zero exit still gives its output (a logged-out `auth status`). */
function run(command: string, args: string[], env: Record<string, string>): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      command,
      args,
      { env, timeout: PROBE_TIMEOUT_MS, maxBuffer: 1024 * 1024, windowsHide: true },
      (error, stdout) => {
        if (error && typeof error.code !== 'number') reject(error);
        else resolve(String(stdout));
      },
    );
  });
}

/** Where each CLI is usually installed, besides PATH. */
function knownPlaces(id: ChatAgentId): string[] {
  const home = os.homedir();
  const exe = process.platform === 'win32' ? `${id}.exe` : id;
  const dirs = [
    path.join(home, '.local', 'bin'),
    ...(id === 'claude' ? [path.join(home, '.claude', 'local')] : []),
    path.join(home, '.npm-global', 'bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
  ];
  return dirs.map((d) => path.join(d, exe));
}

export interface AgentLocatorOptions {
  /** The server's environment (PATH, and overrides such as STARK_CHAT_CLAUDE_BIN for tests). */
  env?: NodeJS.ProcessEnv;
}

/**
 * Finds the coding agent CLIs on the server and whether they are signed in, without
 * running a prompt. Only `loggedIn` and the kind of login leave this class: never the
 * account's e-mail or organisation.
 */
export class AgentLocator {
  private readonly cache = new Map<ChatAgentId, { at: number; status: ChatAgentStatus }>();

  constructor(private readonly options: AgentLocatorOptions = {}) {}

  private get source(): NodeJS.ProcessEnv {
    return this.options.env ?? process.env;
  }

  /** The environment an agent runs with: the user's shell, without an API key taking over. */
  env(): Record<string, string> {
    const env = shellEnv(this.source);
    // The CLI must use the user's own sign-in, not a key the server happens to have.
    delete env.ANTHROPIC_API_KEY;
    delete env.STARK_CHAT_CLAUDE_BIN;
    delete env.STARK_CHAT_COPILOT_BIN;
    env.NO_COLOR = '1';
    // A terminal look is not wanted: the output is parsed.
    delete env.FORCE_COLOR;
    return env;
  }

  /** The command to run, or null when the CLI is not installed. */
  command(id: ChatAgentId): string | null {
    const override =
      this.source[id === 'claude' ? 'STARK_CHAT_CLAUDE_BIN' : 'STARK_CHAT_COPILOT_BIN'];
    if (override) return isExecutable(override) ? override : null;
    const exe = process.platform === 'win32' ? `${id}.exe` : id;
    for (const dir of (shellEnv(this.source).PATH ?? '').split(path.delimiter)) {
      if (dir && !/node_modules[\\/]\.bin$/.test(dir) && isExecutable(path.join(dir, exe))) {
        return path.join(dir, exe);
      }
    }
    return knownPlaces(id).find(isExecutable) ?? null;
  }

  async status(id: ChatAgentId, force = false): Promise<ChatAgentStatus> {
    const hit = this.cache.get(id);
    if (!force && hit && Date.now() - hit.at < CACHE_MS) return hit.status;
    const meta = CHAT_AGENTS.find((a) => a.id === id)!;
    const command = this.command(id);
    const status: ChatAgentStatus = {
      id,
      label: meta.label,
      installed: command !== null,
      command,
      version: null,
      signedIn: null,
      authMethod: null,
      installCommand: meta.installCommand,
      loginCommand: meta.loginCommand,
      docs: meta.docs,
    };
    if (command) {
      const env = this.env();
      status.version =
        (await run(command, ['--version'], env).catch(() => ''))
          .trim()
          .split('\n')[0]
          ?.slice(0, 80) || null;
      if (id === 'claude') {
        const auth = await run(command, ['auth', 'status', '--json'], env).catch(() => '');
        try {
          const parsed = JSON.parse(auth) as { loggedIn?: unknown; authMethod?: unknown };
          status.signedIn = parsed.loggedIn === true;
          status.authMethod =
            status.signedIn && typeof parsed.authMethod === 'string'
              ? parsed.authMethod.slice(0, 40)
              : null;
        } catch {
          status.signedIn = null;
        }
      } else {
        // Copilot CLI has no status command; a token in the environment signs it in.
        const tokens = ['COPILOT_GITHUB_TOKEN', 'GH_TOKEN', 'GITHUB_TOKEN'];
        const hasToken = tokens.some((t) => this.source[t]);
        const stored = fs.existsSync(path.join(os.homedir(), '.copilot'));
        status.signedIn = hasToken ? true : null;
        status.authMethod = hasToken ? 'token' : stored ? 'stored login (unverified)' : null;
      }
    }
    this.cache.set(id, { at: Date.now(), status });
    return status;
  }

  all(force = false): Promise<ChatAgentStatus[]> {
    return Promise.all(CHAT_AGENTS.map((a) => this.status(a.id, force)));
  }
}
