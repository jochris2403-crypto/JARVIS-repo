import fs from 'node:fs';
import path from 'node:path';
import type { ZohoBreakpoint, ZohoDebugSession, ZohoDiagnostic, ZohoStatus } from '@jarvis/shared';
import { nest, type SettingsFiles } from '../settings-files.js';
import type { BreakpointStore } from '../../debug/breakpoint-store.js';
import { saveDebugSource } from '../../debug/sources.js';
import { DebugSession, resolveLaunchConfig, type DebugHost } from './debug-session.js';
import {
  fromLspResult,
  JAVA_LANGUAGE_METHODS,
  OpenDocuments,
  saveClassSource,
  toLspParams,
} from './java-language.js';
import { JdtLs, type JdtLsState } from './jdtls.js';
import { locateJavaTooling, type JavaTooling as Tooling } from './java-locator.js';

/**
 * F.R.I.D.A.Y.'s Java tooling for Zoho Services: what VS Code's Java extensions do for
 * it. The language server imports and builds the projects, and Java debug sessions run
 * through the debugger plug-in, with breakpoints, stepping and hot code replace.
 */

export interface JavaToolingContext {
  /** Zoho Services' own folder (the language server's workspace goes under it). */
  dir: string;
  vscodeDir?: string;
  settings: SettingsFiles;
  env: () => NodeJS.ProcessEnv;
  log(lines: string[]): void;
  diagnostics(file: string, items: ZohoDiagnostic[]): void;
  progress(id: string, message: string | null): void;
  statusChanged(): void;
  sessionsChanged(sessions: ZohoDebugSession[]): void;
  debugOutput(session: string, category: string, text: string): void;
  /** F.R.I.D.A.Y.'s breakpoints and exception filters, shared by every debugger. */
  breakpoints: BreakpointStore;
  notify(level: 'info' | 'warning' | 'error' | 'success', message: string): void;
  runInTerminal(request: {
    title: string;
    cwd: string;
    command: string;
    env: Record<string, string>;
  }): { processId?: number };
}

const WATCH_SKIP = new Set([
  '.git',
  '.hg',
  '.svn',
  'node_modules',
  '.cide_bin',
  '.zcode',
  '.vscode',
  '.cursor',
  'hg-check',
  '.metadata',
]);

/** A Zoho (Eclipse-style) Java project: what the language server should import. */
export function isJavaProject(dir: string): boolean {
  return (
    (fs.existsSync(path.join(dir, '.project')) && fs.existsSync(path.join(dir, '.classpath'))) ||
    fs.existsSync(path.join(dir, '.zcode'))
  );
}

/** Shell-quotes one argument for `sh -c` (or cmd on Windows). */
function quote(arg: string): string {
  if (process.platform === 'win32') return /[\s"]/.test(arg) ? `"${arg.replace(/"/g, '""')}"` : arg;
  return /^[\w@%+=:,./-]+$/.test(arg) ? arg : `'${arg.replace(/'/g, `'\\''`)}'`;
}

export class JavaToolingService {
  private tooling: Tooling | null = null;
  private reason: string | undefined;
  private ls: JdtLs | null = null;
  private serverState: JdtLsState = 'stopped';
  private serverMessage: string | undefined;
  private active = false;
  private projects: string[] = [];
  private watchers = new Map<string, fs.FSWatcher>();
  private pendingChanges = new Map<string, 1 | 2 | 3>();
  private flushTimer: NodeJS.Timeout | null = null;
  private readonly sessions = new Map<string, DebugSession>();
  private debugDefaults: Record<string, unknown> = {};
  /** Java files open in the editor, kept across language server restarts. */
  private readonly documents = new OpenDocuments();

  constructor(private readonly ctx: JavaToolingContext) {
    this.refresh();
    ctx.breakpoints.onChange((file) => {
      if (!file) return;
      for (const s of this.sessions.values()) {
        if (s.state !== 'ended') void s.sendBreakpoints(file, ctx.breakpoints.get(file));
      }
    });
    ctx.breakpoints.onFiltersChange((kind) => {
      if (kind !== 'java') return;
      for (const s of this.sessions.values()) {
        if (s.state !== 'ended') void s.sendExceptionFilters();
      }
    });
  }

  /** Looks for the installed Java extensions again. */
  refresh() {
    const found = locateJavaTooling(this.ctx.vscodeDir);
    if ('error' in found) {
      this.tooling = null;
      this.reason = found.error;
    } else {
      this.tooling = found;
      this.reason = found.debugPlugin
        ? undefined
        : 'Install "Debugger for Java" in VS Code to debug.';
      this.debugDefaults = readDebugDefaults(found.debugPlugin);
    }
  }

  status(): ZohoStatus['java'] {
    return {
      available: this.tooling !== null,
      ...(this.reason ? { reason: this.reason } : {}),
      ...(this.tooling ? { home: this.tooling.java } : {}),
      server: this.serverState,
      ...(this.serverMessage ? { message: this.serverMessage } : {}),
      debugger: Boolean(this.tooling?.debugPlugin),
    };
  }

  // ── The language server ───────────────────────────────────────────────────

  private javaSettings(): Record<string, unknown> {
    return nest(this.ctx.settings.section('java', this.projects));
  }

  /** Zoho Services is on: import its Java projects. */
  activate() {
    this.active = true;
    this.ensureServer();
  }

  /** Zoho Services is off: stop debugging and the language server. */
  async deactivate() {
    this.active = false;
    for (const session of this.sessions.values()) await session.stop();
    this.unwatchAll();
    await this.ls?.stop();
    this.ls = null;
  }

  setProjects(projects: string[]) {
    this.projects = projects.filter(isJavaProject);
    this.ls?.setFolders(this.projects);
    this.watchProjects();
    this.ensureServer();
  }

  settingsChanged() {
    this.ls?.settingsChanged();
    void this.updateDebugSettings();
  }

  private ensureServer() {
    if (!this.active || !this.tooling || !this.projects.length) return;
    if (this.ls?.running) return;
    const ls = new JdtLs(
      this.tooling,
      path.join(this.ctx.dir, 'jdtls'),
      {
        log: (line) => this.ctx.log([line]),
        state: (state, message) => {
          this.serverState = state;
          this.serverMessage = message;
          this.ctx.statusChanged();
          if (state === 'ready') void this.updateDebugSettings();
        },
        diagnostics: (file, items) => this.ctx.diagnostics(file, items),
        progress: (id, message) => this.ctx.progress(id, message),
      },
      () => this.javaSettings(),
      this.ctx.env(),
      this.documents,
    );
    this.ls = ls;
    ls.start(this.projects);
    this.watchProjects();
  }

  private requireServer(): JdtLs {
    if (!this.tooling) throw new Error(this.reason ?? 'The Java language server is not installed.');
    this.ensureServer();
    if (!this.ls) throw new Error('Open a Zoho Java project first.');
    return this.ls;
  }

  /** The `java.*` and `vscode.java.*` commands the extension runs. */
  async command(command: string, args: unknown[]): Promise<unknown> {
    const ls = this.requireServer();
    switch (command) {
      case 'java.execute.workspaceCommand':
        return ls.executeCommand(String(args[0]), args.slice(1));
      case 'java.projectConfiguration.update': {
        const uri = uriOf(args[0]);
        await ls.whenReady();
        if (uri) ls.notify('java/projectConfigurationUpdate', { uri });
        return null;
      }
      case 'java.project.import.command':
        return ls.executeCommand('java.project.import', []);
      case 'java.workspace.compile':
      case 'java.build.workspace':
        return ls.request('java/buildWorkspace', args[0] === true);
      case 'java.server.mode.switch':
      case 'java.view.package.refresh':
      case 'java.clean.workspace':
        return null;
      default:
        if (command.startsWith('vscode.java.') || command.startsWith('java.'))
          return ls.executeCommand(command, args);
        throw new Error(`Unknown Java command ${command}`);
    }
  }

  // ── The editor: open Java files and language requests ───────────────────

  /** Whether a file is Java source in one of the imported projects. */
  private isProjectJava(file: string): boolean {
    if (!file.endsWith('.java')) return false;
    const resolved = path.resolve(file);
    return this.projects.some((p) => resolved.startsWith(path.resolve(p) + path.sep));
  }

  /** An editor tab opened, changed, saved or closed a Java file. */
  document(event: 'open' | 'change' | 'save' | 'close', file: string, text?: string) {
    if (event === 'close') {
      if (this.ls) this.ls.didClose(file);
      else this.documents.close(file);
      return;
    }
    if (!this.isProjectJava(file)) return;
    if (event === 'save') {
      this.ls?.didSave(file);
      return;
    }
    if (text === undefined) return;
    if (!this.ls) {
      // Kept for when the server starts.
      if (event === 'open') this.documents.open(file, text);
      else this.documents.change(file, text);
      return;
    }
    if (event === 'open') this.ls.didOpen(file, text);
    else this.ls.didChange(file, text);
  }

  /** A language request from the editor: Open Declaration, References, Call Hierarchy… */
  async languageRequest(method: string, params: unknown): Promise<unknown> {
    if (!(JAVA_LANGUAGE_METHODS as readonly string[]).includes(method)) {
      throw new Error(`Unsupported Java request ${method}`);
    }
    if (!this.tooling) throw new Error(this.reason ?? 'The Java language server is not installed.');
    if (!this.ls?.running) {
      throw new Error(
        this.active
          ? 'Open a Zoho Java project to use Java navigation.'
          : 'Turn on Zoho Services to use Java navigation.',
      );
    }
    if (method === 'stark/openClassFile') {
      const uri = (params as { uri?: unknown } | null)?.uri;
      if (typeof uri !== 'string' || !uri.startsWith('jdt://')) {
        throw new Error('A jdt:// class file URI is required');
      }
      const source = await this.ls.languageRequest('java/classFileContents', { uri });
      return { path: saveClassSource(uri, typeof source === 'string' ? source : '') };
    }
    return fromLspResult(await this.ls.languageRequest(method, toLspParams(params)));
  }

  // ── Files changed on disk → the language server builds ───────────────────

  private watchProjects() {
    if (!this.ls) return;
    for (const [dir, watcher] of this.watchers) {
      if (!this.projects.includes(dir)) {
        watcher.close();
        this.watchers.delete(dir);
      }
    }
    for (const dir of this.projects) {
      if (this.watchers.has(dir)) continue;
      try {
        const watcher = fs.watch(dir, { recursive: true }, (_event, name) => {
          if (!name) return;
          const rel = String(name);
          if (rel.split(/[\\/]/).some((part) => WATCH_SKIP.has(part))) return;
          const file = path.join(dir, rel);
          this.pendingChanges.set(file, fs.existsSync(file) ? 2 : 3);
          if (!this.flushTimer) this.flushTimer = setTimeout(() => this.flushChanges(), 200);
        });
        watcher.on('error', () => this.watchers.delete(dir));
        this.watchers.set(dir, watcher);
      } catch {
        // Recursive watching is not available here; the server still builds on import.
      }
    }
  }

  private flushChanges() {
    this.flushTimer = null;
    const changes = [...this.pendingChanges].map(([file, type]) => ({ file, type }));
    this.pendingChanges.clear();
    this.ls?.filesChanged(changes);
  }

  private unwatchAll() {
    for (const w of this.watchers.values()) w.close();
    this.watchers.clear();
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = null;
  }

  // ── Debugging ─────────────────────────────────────────────────────────────

  private debugSetting(key: string): unknown {
    const value = this.ctx.settings.get(`java.debug.settings.${key}`);
    return value !== undefined ? value : this.debugDefaults[key];
  }

  /** java-debug reads its settings (hot code replace, step filters…) from this command. */
  private async updateDebugSettings() {
    if (!this.ls || this.serverState !== 'ready' || !this.tooling?.debugPlugin) return;
    const settings: Record<string, unknown> = { ...this.debugDefaults };
    const flat = this.ctx.settings.section('java', this.projects);
    for (const [key, value] of Object.entries(flat)) {
      if (key.startsWith('java.debug.settings.'))
        settings[key.slice('java.debug.settings.'.length)] = value;
    }
    const nested = nest(settings);
    const jdwp = (nested.jdwp as Record<string, number> | undefined) ?? {};
    try {
      await this.ls.executeCommand('vscode.java.updateDebugSettings', [
        JSON.stringify({
          ...nested,
          logLevel: 'WARN',
          limitOfVariablesPerJdwpRequest: Math.max(jdwp.limitOfVariablesPerJdwpRequest ?? 100, 1),
          jdwpRequestTimeout: Math.max(jdwp.requestTimeout ?? 3000, 100),
          asyncJDWP: 'auto',
        }),
      ]);
    } catch (error) {
      this.ctx.log([`Could not update the debugger settings: ${String(error)}`]);
    }
  }

  private host(): DebugHost {
    return {
      executeCommand: (command, args) => this.requireServer().executeCommand(command, args),
      breakpoints: () => new Map(Object.entries(this.ctx.breakpoints.all())),
      breakpointsVerified: (file, result) => this.ctx.breakpoints.verified(file, result),
      exceptionFilters: () => this.ctx.breakpoints.exceptionFilters().java,
      changed: () => this.publishSessions(),
      output: (session, category, text) => this.ctx.debugOutput(session.id, category, text),
      runInTerminal: async ({ title, cwd, args, env }) => {
        const clean: Record<string, string> = {};
        for (const [k, v] of Object.entries(env)) if (typeof v === 'string') clean[k] = v;
        return this.ctx.runInTerminal({
          title,
          cwd,
          command: args.map(quote).join(' '),
          env: clean,
        });
      },
      hotCodeReplace: () => {
        const v = this.debugSetting('hotCodeReplace');
        return v === 'auto' || v === 'never' ? v : 'manual';
      },
      notify: (level, message) => this.ctx.notify(level, message),
      progress: (id, message) => this.ctx.progress(id, message),
    };
  }

  /** VS Code's `debug.startDebugging` for a Java launch configuration. */
  async startDebugging(folder: string | null, config: Record<string, unknown>): Promise<boolean> {
    if (!this.tooling?.debugPlugin)
      throw new Error(this.reason ?? 'The Java debugger is not installed.');
    const ls = this.requireServer();
    const name = String(config.name ?? 'Java');
    const progress = `debug-start:${name}`;
    this.ctx.progress(progress, `Starting ${name}…`);
    try {
      await ls.whenReady();
      const resolved = await resolveLaunchConfig(config, folder, this.host(), {
        ...(typeof this.debugSetting('vmArgs') === 'string'
          ? { vmArgs: String(this.debugSetting('vmArgs')) }
          : {}),
        console: String(this.debugSetting('console') ?? 'integratedTerminal'),
      });
      const session = new DebugSession(name, resolved, folder, this.host());
      this.sessions.set(session.id, session);
      this.publishSessions();
      try {
        await session.start();
      } catch (error) {
        await session.stop();
        throw error;
      }
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.ctx.notify('error', `Could not start ${name}: ${message}`);
      this.ctx.log([`[error] Could not start ${name}: ${message}`]);
      return false;
    } finally {
      this.ctx.progress(progress, null);
    }
  }

  sessionList(): ZohoDebugSession[] {
    return [...this.sessions.values()].map((s) => s.info());
  }

  private publishSessions() {
    // Ended sessions leave the list after a moment (their output stays in the console).
    for (const [id, s] of this.sessions) {
      if (s.state === 'ended')
        setTimeout(() => {
          if (this.sessions.get(id)?.state === 'ended') {
            this.sessions.delete(id);
            this.ctx.sessionsChanged(this.sessionList());
          }
        }, 4000).unref();
    }
    this.ctx.sessionsChanged(this.sessionList());
  }

  async debugRequest(
    session: string,
    command: string,
    args: Record<string, unknown>,
  ): Promise<unknown> {
    const s = this.sessions.get(session);
    if (!s) throw new Error('That debug session has ended');
    if (command === 'stark/runToLine') {
      await s.runToLine(String(args.path ?? ''), Number(args.line), this.ctx.breakpoints);
      return {};
    }
    if (command === 'stark/saveSource') {
      // A library class: its source as the language server shows it (attached or decompiled).
      const uri = typeof args.path === 'string' ? args.path : '';
      if (uri.startsWith('jdt://') && this.ls) {
        const text = await this.ls.languageRequest('java/classFileContents', { uri });
        return { path: saveClassSource(uri, typeof text === 'string' ? text : '') };
      }
      const r = (await s.request('source', {
        sourceReference: Number(args.sourceReference ?? 0),
        ...(uri ? { source: { path: uri } } : {}),
      })) as { content?: string };
      return {
        path: saveDebugSource(
          `${session}#${String(args.sourceReference)}`,
          String(args.name ?? 'Source.java'),
          r.content ?? '',
        ),
      };
    }
    return s.request(command, args);
  }

  async debugAction(session: string, action: string, threadId?: number) {
    const s = this.sessions.get(session);
    if (!s) throw new Error('That debug session has ended');
    if (action === 'restart') {
      await s.stop();
      await this.startDebugging(s.folder, s.config);
      return;
    }
    await s.action(action, threadId);
  }

  // ── Breakpoints (F.R.I.D.A.Y.'s, shared with every debugger) ──────────────

  breakpoints(): Record<string, ZohoBreakpoint[]> {
    return this.ctx.breakpoints.all();
  }

  setBreakpoints(file: string, list: Omit<ZohoBreakpoint, 'verified' | 'message'>[]) {
    this.ctx.breakpoints.set(file, list);
  }
}

function uriOf(value: unknown): string | null {
  if (!value) return null;
  if (typeof value === 'string') return value.startsWith('file:') ? value : `file://${value}`;
  const v = value as { external?: string; fsPath?: string };
  if (v.external) return v.external;
  if (v.fsPath) return `file://${v.fsPath}`;
  return null;
}

/** The defaults of `java.debug.settings.*` from the debugger extension's package.json. */
function readDebugDefaults(debugPlugin: string | null): Record<string, unknown> {
  if (!debugPlugin) return {};
  try {
    const pkgFile = path.join(path.dirname(path.dirname(debugPlugin)), 'package.json');
    const pkg = JSON.parse(fs.readFileSync(pkgFile, 'utf8')) as {
      contributes?: {
        configuration?:
          | { properties?: Record<string, { default?: unknown }> }
          | { properties?: Record<string, { default?: unknown }> }[];
      };
    };
    const conf = pkg.contributes?.configuration;
    const props = Array.isArray(conf)
      ? Object.assign({}, ...conf.map((c) => c.properties ?? {}))
      : (conf?.properties ?? {});
    const out: Record<string, unknown> = {};
    for (const [key, p] of Object.entries(props as Record<string, { default?: unknown }>)) {
      if (key.startsWith('java.debug.settings.') && p.default !== undefined) {
        out[key.slice('java.debug.settings.'.length)] = p.default;
      }
    }
    return out;
  } catch {
    return {};
  }
}
