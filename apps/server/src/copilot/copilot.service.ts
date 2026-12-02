import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { COPILOT_SERVER_VERSION, type CopilotCompletion, type CopilotStatus } from '@jarvis/shared';
import { z } from 'zod';
import { AppError } from '../errors/app-error.js';
import { languageOf } from '../lib/language-id.js';
import type { Logger } from '../lib/logger.js';
import { npmCommand } from '../lib/npm.js';
import type { GitService } from '../services/git.service.js';
import { SERVER_VERSION } from '../version.js';
import { LspClient, LspError } from './lsp-client.js';

const PACKAGE = '@github/copilot-language-server';
const MAX_OPEN_DOCS = 40;

export interface CopilotServiceOptions {
  enabled: boolean;
  reason?: string;
  /** Copilot's language server is installed under `<dataDir>/copilot`. */
  dataDir: string;
  git: GitService;
  logger: Logger;
  /** For tests: how to start the language server instead of node + the package. */
  spawnServer?: () => LspClient;
}

interface CompletionItem {
  insertText: string;
  range: { start: { line: number; character: number }; end: { line: number; character: number } };
  command?: { command: string; arguments?: unknown[] };
}

const statusResultSchema = z.object({
  status: z.string(),
  user: z.string().optional(),
  userCode: z.string().optional(),
  verificationUri: z.string().optional(),
});

/**
 * GitHub Copilot through GitHub's own language server (the one Copilot for Vim,
 * Zed and others use). It is downloaded on request — about 90 MB — and runs as the
 * server's user, so its GitHub sign-in is that user's, shared by everyone who uses
 * this JARVIS. Completions are asked for by the editor, one at a time.
 */
export class CopilotService {
  private readonly dir: string;
  private client: LspClient | null = null;
  private starting: Promise<LspClient> | null = null;
  private installing = false;
  private installError: string | null = null;
  private auth: CopilotStatus['auth'] = 'unknown';
  private user: string | null = null;
  private signIn: CopilotStatus['signIn'] = null;
  private message: string | null = null;
  private readonly docs = new Map<string, { version: number; text: string }>();
  private focused: string | null = null;
  private inflight: AbortController | null = null;
  private readonly items = new Map<string, CompletionItem>();

  constructor(private readonly options: CopilotServiceOptions) {
    this.dir = path.join(options.dataDir, 'copilot');
  }

  private get entry() {
    return path.join(this.dir, 'node_modules', ...PACKAGE.split('/'), 'dist', 'language-server.js');
  }

  private installedVersion(): string | null {
    try {
      const pkg = path.join(this.dir, 'node_modules', ...PACKAGE.split('/'), 'package.json');
      return (JSON.parse(fs.readFileSync(pkg, 'utf8')) as { version?: string }).version ?? null;
    } catch {
      return null;
    }
  }

  status(): CopilotStatus {
    const version = this.installedVersion();
    return {
      available: this.options.enabled,
      ...(this.options.enabled ? {} : { reason: this.options.reason }),
      installed: this.options.spawnServer ? true : version !== null && fs.existsSync(this.entry),
      installing: this.installing,
      installError: this.installError,
      version,
      running: !!this.client && !this.client.exited,
      auth: this.auth,
      user: this.user,
      signIn: this.signIn,
      message: this.message,
    };
  }

  private assertAvailable() {
    if (!this.options.enabled) {
      throw new AppError('FORBIDDEN', this.options.reason ?? 'Copilot is off on this server');
    }
  }

  /** Downloads the pinned language server into the data directory (no install scripts). */
  install(): CopilotStatus {
    this.assertAvailable();
    if (this.installing) return this.status();
    this.installing = true;
    this.installError = null;
    fs.mkdirSync(this.dir, { recursive: true });
    // Its own package.json, so npm never walks up into another project.
    fs.writeFileSync(
      path.join(this.dir, 'package.json'),
      JSON.stringify({ name: 'stark-copilot', private: true }, null, 2),
    );
    const npm = npmCommand();
    const child = spawn(
      npm.command,
      [
        ...npm.args,
        'install',
        '--prefix',
        this.dir,
        '--omit=optional',
        '--ignore-scripts',
        '--no-audit',
        '--no-fund',
        '--save-exact',
        `${PACKAGE}@${COPILOT_SERVER_VERSION}`,
      ],
      { cwd: this.dir, env: cleanEnv(), stdio: ['ignore', 'ignore', 'pipe'] },
    );
    let stderr = '';
    child.stderr.on('data', (d: Buffer) => (stderr = (stderr + String(d)).slice(-4000)));
    const timer = setTimeout(() => child.kill(), 10 * 60_000);
    const done = (error: string | null) => {
      clearTimeout(timer);
      this.installing = false;
      this.installError = error;
      if (error) this.options.logger.warn('Copilot install failed', { error });
    };
    child.on('error', (error) => done(`Could not run npm: ${error.message}`));
    child.on('exit', (code) => {
      if (code === 0 && fs.existsSync(this.entry)) {
        done(null);
        void this.ensureRunning().catch(() => {});
      } else {
        done(stderr.trim().split('\n').slice(-3).join('\n') || `npm exited with ${code}`);
      }
    });
    return this.status();
  }

  private folders() {
    return this.options.git
      .listRepos()
      .filter((r) => r.available)
      .map((r) => ({ uri: fileUrl(r.path), name: r.name }));
  }

  /** Starts the language server once and initialises it. */
  ensureRunning(): Promise<LspClient> {
    this.assertAvailable();
    if (this.client && !this.client.exited) return Promise.resolve(this.client);
    if (this.starting) return this.starting;
    if (!this.status().installed) {
      return Promise.reject(new AppError('CONFLICT', 'Install Copilot first'));
    }
    this.starting = (async () => {
      const client =
        this.options.spawnServer?.() ??
        new LspClient(process.execPath, [this.entry, '--stdio'], cleanEnv(), this.dir);
      client.onRequest('workspace/configuration', (params) => {
        const items = (params as { items?: unknown[] } | null)?.items ?? [];
        return items.map(() => null);
      });
      client.onRequest('window/showMessageRequest', (params) => {
        this.message = (params as { message?: string } | null)?.message ?? null;
        return null;
      });
      client.onRequest('window/showDocument', () => ({ success: false }));
      client.onRequest('client/registerCapability', () => null);
      client.onRequest('client/unregisterCapability', () => null);
      client.onNotification('window/showMessage', (params) => {
        this.message = (params as { message?: string } | null)?.message ?? null;
      });
      client.onNotification('didChangeStatus', (params) => {
        const p = params as { kind?: string; message?: string } | null;
        if (p?.kind === 'Error' || p?.kind === 'Warning') this.message = p.message ?? null;
        else if (p?.kind === 'Normal') this.message = null;
      });
      client.onExit(() => {
        if (this.client === client) {
          this.client = null;
          this.docs.clear();
          this.focused = null;
        }
      });
      await client.request('initialize', {
        processId: process.pid,
        workspaceFolders: this.folders(),
        capabilities: {
          workspace: { workspaceFolders: true, configuration: true },
          window: { showDocument: { support: false } },
        },
        initializationOptions: {
          editorInfo: { name: 'STARK', version: SERVER_VERSION },
          editorPluginInfo: { name: 'stark-friday-copilot', version: SERVER_VERSION },
        },
      });
      client.notify('initialized', {});
      client.notify('workspace/didChangeConfiguration', {
        settings: { telemetry: { telemetryLevel: 'off' } },
      });
      this.client = client;
      await this.refreshAuth().catch(() => {});
      return client;
    })().finally(() => {
      this.starting = null;
    });
    return this.starting;
  }

  private async refreshAuth() {
    const client = await this.ensureRunning();
    const result = statusResultSchema.parse(await client.request('checkStatus', {}));
    this.setAuth(result.status, result.user);
  }

  private setAuth(status: string, user?: string) {
    if (status === 'AlreadySignedIn') status = 'OK';
    if (['OK', 'MaybeOK', 'NotSignedIn', 'NotAuthorized'].includes(status)) {
      this.auth = status as CopilotStatus['auth'];
    }
    this.user = this.auth === 'OK' || this.auth === 'MaybeOK' ? (user ?? this.user) : null;
  }

  async check(): Promise<CopilotStatus> {
    if (this.options.enabled && this.status().installed) await this.refreshAuth().catch(() => {});
    return this.status();
  }

  /** Starts GitHub's device sign-in: the user enters the code at the address shown. */
  async startSignIn(): Promise<CopilotStatus> {
    const client = await this.ensureRunning();
    const result = statusResultSchema.parse(await client.request('signIn', {}));
    if (result.status === 'AlreadySignedIn' || result.status === 'OK') {
      this.setAuth('OK', result.user);
      this.signIn = null;
      return this.status();
    }
    if (result.userCode && result.verificationUri) {
      this.signIn = { userCode: result.userCode, verificationUri: result.verificationUri };
      // Resolves once the user has entered the code (or the code expires).
      client.request('signInConfirm', {}).then(
        (confirmed) => {
          const r = statusResultSchema.safeParse(confirmed);
          if (r.success) this.setAuth(r.data.status, r.data.user);
          this.signIn = null;
        },
        (error: unknown) => {
          this.signIn = null;
          this.message = error instanceof Error ? error.message : String(error);
        },
      );
    }
    return this.status();
  }

  async signOut(): Promise<CopilotStatus> {
    const client = await this.ensureRunning();
    const result = statusResultSchema.safeParse(await client.request('signOut', {}));
    this.setAuth(result.success ? result.data.status : 'NotSignedIn');
    if (this.auth === 'OK') this.auth = 'NotSignedIn';
    this.user = null;
    this.signIn = null;
    return this.status();
  }

  async complete(input: {
    root: string;
    path: string;
    text: string;
    version: number;
    position: { line: number; character: number };
    tabSize: number;
    insertSpaces: boolean;
    invoked: boolean;
  }): Promise<CopilotCompletion> {
    // After a restart nothing has asked yet: find out once, here.
    if (this.auth === 'unknown') await this.refreshAuth().catch(() => {});
    if (this.auth !== 'OK' && this.auth !== 'MaybeOK') return { items: [] };
    const client = await this.ensureRunning();
    const uri = fileUrl(path.join(input.root, input.path));
    const doc = this.docs.get(uri);
    if (!doc) {
      client.notify('textDocument/didOpen', {
        textDocument: {
          uri,
          languageId: languageOf(input.path),
          version: input.version,
          text: input.text,
        },
      });
      this.docs.set(uri, { version: input.version, text: input.text });
      while (this.docs.size > MAX_OPEN_DOCS) {
        const oldest = this.docs.keys().next().value!;
        this.docs.delete(oldest);
        client.notify('textDocument/didClose', { textDocument: { uri: oldest } });
      }
    } else if (doc.text !== input.text || doc.version !== input.version) {
      const version = Math.max(input.version, doc.version + 1);
      client.notify('textDocument/didChange', {
        textDocument: { uri, version },
        contentChanges: [{ text: input.text }],
      });
      this.docs.set(uri, { version, text: input.text });
    }
    if (this.focused !== uri) {
      client.notify('textDocument/didFocus', { textDocument: { uri } });
      this.focused = uri;
    }
    // A newer request replaces the one still running.
    this.inflight?.abort();
    const abort = new AbortController();
    this.inflight = abort;
    try {
      const result = (await client.request(
        'textDocument/inlineCompletion',
        {
          textDocument: { uri, version: this.docs.get(uri)!.version },
          position: input.position,
          context: { triggerKind: input.invoked ? 1 : 2 },
          formattingOptions: { tabSize: input.tabSize, insertSpaces: input.insertSpaces },
        },
        abort.signal,
      )) as { items?: CompletionItem[] } | CompletionItem[] | null;
      const list = Array.isArray(result) ? result : (result?.items ?? []);
      return {
        items: list.slice(0, 3).map((item) => {
          const uuid =
            typeof item.command?.arguments?.[0] === 'string' ? item.command.arguments[0] : null;
          if (uuid) {
            this.items.set(uuid, item);
            if (this.items.size > 50) this.items.delete(this.items.keys().next().value!);
          }
          return { insertText: item.insertText, range: item.range, uuid };
        }),
      };
    } catch (error) {
      // Superseded or cancelled requests are normal while typing.
      if (error instanceof LspError && [-32800, -32802].includes(error.code)) return { items: [] };
      if (error instanceof LspError && /Not authenticated|NoCopilotToken/i.test(error.message)) {
        this.auth = 'NotSignedIn';
        return { items: [] };
      }
      throw error;
    } finally {
      if (this.inflight === abort) this.inflight = null;
    }
  }

  /** Tells Copilot a suggestion was shown or accepted (it learns from both). */
  async event(uuid: string, event: 'shown' | 'accepted'): Promise<void> {
    const client = this.client;
    if (!client || client.exited) return;
    if (event === 'shown') {
      const item = this.items.get(uuid);
      if (item) client.notify('textDocument/didShowCompletion', { item });
    } else {
      await client
        .request('workspace/executeCommand', {
          command: 'github.copilot.didAcceptCompletionItem',
          arguments: [uuid],
        })
        .catch(() => {});
    }
  }

  stop() {
    this.client?.stop();
    this.client = null;
  }
}

/** The server's environment minus JARVIS's secrets and npm's run context. */
function cleanEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined || /^(JARVIS_|npm_)/i.test(key) || key === 'NODE_OPTIONS') continue;
    env[key] = value;
  }
  return env;
}

function fileUrl(p: string): string {
  return 'file://' + p.split(path.sep).map(encodeURIComponent).join('/');
}
