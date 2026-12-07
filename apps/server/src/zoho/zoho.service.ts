import { fork, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  ZohoDbConfig,
  ZohoDbConfigUpdate,
  ZohoAlert,
  ZohoClientMessage,
  ZohoContributes,
  ZohoDiagnostic,
  ZohoExtensionInfo,
  ZohoForm,
  ZohoInputBox,
  ZohoMenuItem,
  ZohoProgress,
  ZohoQuickPick,
  ZohoServerMessage,
  ZohoSetupInput,
  ZohoSnapshot,
  ZohoStatus,
  ZohoTreeView,
} from '@jarvis/shared';
import { AppError } from '../errors/app-error.js';
import type { Logger } from '../lib/logger.js';
import type { GitService } from '../services/git.service.js';
import { shellEnv, type TerminalService } from '../services/terminal.service.js';
import type { HostInit } from './host/host-state.js';
import {
  installVsix,
  locateExtension,
  readContributes,
  settingDefaults,
  ZOHO_EXTENSION_ID,
} from './extension-locator.js';
import { ChannelLogs, redactSecrets } from './channel-logs.js';
import {
  ZohoUninstaller,
  isAlive,
  listProcesses,
  moveToTrash,
  sourceWarning,
} from './uninstall.js';
import { findZohoProjects, readDbConfig, writeDbConfig } from './db-config.js';
import { BreakpointStore } from '../debug/breakpoint-store.js';
import { DEBUG_SOURCES_DIR } from '../debug/sources.js';
import { ExternalFiles } from './external-files.js';
import { CLASS_SOURCES_DIR } from './java/java-language.js';
import { JavaToolingService } from './java/java-tooling.js';
import { Rpc } from './rpc.js';
import { SettingsFiles, type SettingsScope } from './settings-files.js';

interface Setup {
  enabled: boolean;
  extensionPath: string | null;
  /** Projects that are not Git repositories (Mercurial clones), so not in E.D.I.T.H.'s list. */
  extraProjects: string[];
}

export interface ZohoServiceOptions {
  /** Like the terminal: off when the server is reachable from other machines. */
  enabled: boolean;
  reason?: string;
  dataDir: string;
  git: GitService;
  terminal: TerminalService;
  logger: Logger;
  /** F.R.I.D.A.Y.'s Java tooling; `null` turns it off (tests). Found from VS Code's Java extensions by default. */
  java?: JavaToolingService | null;
  /** Where VS Code keeps extensions (tests point this elsewhere). */
  vscodeExtensionsDir?: string;
  /** Node options for the host process (tests load TypeScript through tsx). */
  hostExecArgv?: string[];
  /** F.R.I.D.A.Y.'s breakpoints (the debug service's); a store of its own when omitted. */
  breakpoints?: BreakpointStore;
  /** The home folder (tests use a fixture): the extension's data and ~/VsCode-ZohoServices. */
  home?: string;
  /** Process control for uninstalling (tests replace them). */
  processes?: () => Promise<{ pid: number; command: string }[]>;
  kill?: (pid: number, signal: NodeJS.Signals) => void;
  alive?: (pid: number) => boolean;
  /** Moves a file or folder to the Trash (tests use a folder of their own). */
  trash?: (target: string) => string;
}

const CHANNEL_LINES = 3000;
const HOST_CHANNEL = 'Extension Host';
const JAVA_CHANNEL = 'Java';
const DEBUG_CHANNEL = 'Debug Console';

type Listener = (message: ZohoServerMessage) => void;

/** Finds the host's entry file next to this module: TypeScript in development, the bundle otherwise. */
function hostEntry(): { file: string; execArgv: string[] } {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const execArgv = process.execArgv.filter(
    (a) => !a.startsWith('--inspect') && !a.startsWith('--watch'),
  );
  const candidates = [
    path.join(here, 'host', 'host-main.ts'),
    path.join(here, 'zoho-host.js'),
    path.join(here, 'zoho-host.mjs'),
  ];
  const file = candidates.find((c) => fs.existsSync(c));
  if (!file) throw new Error('The Zoho Services host is missing from this build.');
  return { file, execArgv: file.endsWith('.ts') ? execArgv : [] };
}

/**
 * Zoho Services for F.R.I.D.A.Y.: runs the installed Zoho Services extension in a host
 * process and keeps what it shows (menus, the Deployment Viewer, dialogs, progress,
 * output) so every browser tab draws the same thing.
 */
export class ZohoService {
  private readonly dir: string;
  /** Output channels are also written to `<data>/zoho-services/logs`. */
  private readonly logs: ChannelLogs;
  /** The folder selected in F.R.I.D.A.Y.: new projects are cloned into it. */
  private currentFolder: string | null = null;
  private setup: Setup;
  private readonly settings: SettingsFiles;
  private extension: ZohoExtensionInfo | null = null;
  private contributes: ZohoContributes | null = null;
  private child: ChildProcess | null = null;
  private rpc: Rpc | null = null;
  private hostState: ZohoStatus['host'] = 'stopped';
  private hostError: string | undefined;
  private activated = false;
  private crashes = 0;
  private stopping = false;

  private menu: ZohoMenuItem[] = [];
  private trees: ZohoTreeView[] = [];
  private readonly forms = new Map<string, ZohoForm>();
  private readonly progress = new Map<string, ZohoProgress>();
  private readonly channels = new Map<string, string[]>();
  private readonly diagnostics = new Map<string, ZohoDiagnostic[]>();
  private readonly alerts = new Map<
    string,
    { alert: ZohoAlert; resolve: (id: string | null) => void }
  >();
  private readonly picks = new Map<
    string,
    { pick: ZohoQuickPick; resolve: (i: number | null) => void }
  >();
  private readonly boxes = new Map<
    string,
    { box: ZohoInputBox; resolve: (v: string | null) => void }
  >();
  private readonly listeners = new Set<Listener>();

  /** Files opened outside the repositories (deployments, Mercurial projects). */
  readonly files: ExternalFiles;
  private readonly java: JavaToolingService | null;
  private readonly uninstaller: ZohoUninstaller;
  private readonly bps: BreakpointStore;
  /** Problems by source (the extension's codecheck, the Java compiler), then by file. */
  private readonly diagnosticSources = new Map<string, Map<string, ZohoDiagnostic[]>>();

  constructor(private readonly options: ZohoServiceOptions) {
    this.dir = path.join(options.dataDir, 'zoho-services');
    this.logs = new ChannelLogs(path.join(this.dir, 'logs'));
    this.files = new ExternalFiles(options.dataDir, () => [
      ...this.projects(),
      CLASS_SOURCES_DIR,
      DEBUG_SOURCES_DIR,
    ]);
    this.setup = this.readSetup();
    this.settings = new SettingsFiles(this.dir);
    this.refreshExtension();
    this.bps =
      options.breakpoints ??
      new BreakpointStore(options.dataDir, path.join(this.dir, 'breakpoints.json'));
    this.bps.onChange(() => this.broadcast({ t: 'breakpoints', breakpoints: this.bps.all() }));
    this.java = options.java === undefined ? this.createJavaTooling() : options.java;
    options.git.onReposChanged(() => this.projectsChanged());
    this.uninstaller = new ZohoUninstaller({
      home: options.home ?? os.homedir(),
      roots: () => {
        const roots = [...this.projects()];
        if (this.currentFolder) roots.push(this.currentFolder);
        const clone = this.cloneFolder();
        if (clone) roots.push(clone);
        return roots;
      },
      repos: () => this.options.git.listRepos(),
      removeRepo: (id) => this.options.git.removeRepo(id),
      forgetProject: (project) => {
        const before = this.setup.extraProjects.length;
        this.setup.extraProjects = this.setup.extraProjects.filter(
          (p) => path.resolve(p) !== path.resolve(project),
        );
        if (this.setup.extraProjects.length !== before) this.writeSetup();
      },
      breakpointFiles: () => this.bps.files(),
      removeBreakpoints: (files) => {
        for (const f of files) this.bps.set(f, []);
      },
      protectedPaths: () =>
        [options.dataDir, process.cwd(), process.argv[1] ? path.dirname(process.argv[1]) : '']
          .filter(Boolean)
          .map((p) => path.resolve(p)),
      javaDir: this.java ? path.join(this.dir, 'jdtls') : null,
      processes: options.processes ?? listProcesses,
      kill: options.kill ?? ((pid, signal) => process.kill(pid, signal)),
      alive: options.alive ?? isAlive,
      trash: options.trash ?? ((target) => moveToTrash(target)),
      sourceWarning,
      changed: () => {
        this.projectsChanged();
        void this.rpc?.request('command', { command: 'zohoservices.refreshMenu' }).catch(() => {});
      },
    });
  }

  // ── Uninstalling projects ──────────────────────────────────────────────────

  zohoProjects() {
    return this.uninstaller.projects();
  }

  uninstallPlan(project: string) {
    return this.uninstaller.plan(project);
  }

  uninstall(project: string, items: string[]) {
    return this.uninstaller.uninstall(project, items);
  }

  leftovers() {
    return this.uninstaller.leftovers();
  }

  cleanLeftovers(items: string[]) {
    return this.uninstaller.clean(items);
  }

  private createJavaTooling(): JavaToolingService {
    return new JavaToolingService({
      dir: this.dir,
      ...(this.options.vscodeExtensionsDir ? { vscodeDir: this.options.vscodeExtensionsDir } : {}),
      settings: this.settings,
      env: () => shellEnv(),
      log: (lines) =>
        this.appendChannel(
          JAVA_CHANNEL,
          lines.flatMap((l) => l.split(/\r?\n/)),
        ),
      diagnostics: (file, items) => this.setDiagnostics('java', file, items),
      progress: (id, message) =>
        this.applyUi(
          message === null
            ? { t: 'progressDone', id }
            : { t: 'progress', progress: { id, message, kind: 'status' } },
        ),
      statusChanged: () => this.broadcastStatus(),
      sessionsChanged: (sessions) => this.broadcast({ t: 'debugSessions', sessions }),
      debugOutput: (session, category, text) => {
        const lines = text.replace(/\r?\n$/, '').split(/\r?\n/);
        this.appendChannel(
          DEBUG_CHANNEL,
          category === 'stderr' ? lines.map((l) => `[stderr] ${l}`) : lines,
        );
        this.broadcast({ t: 'debugOutput', session, category, text });
      },
      breakpoints: this.bps,
      notify: (level, message) => this.broadcast({ t: 'notify', level, message }),
      runInTerminal: ({ title, cwd, command, env }) => {
        const repoId = this.repoIdOf(cwd);
        const session = this.options.terminal.create({
          repoId: repoId ?? '',
          cwd: fs.existsSync(cwd) ? cwd : (this.projects()[0] ?? process.cwd()),
          cols: 120,
          rows: 30,
          command,
          env,
          title,
        });
        this.broadcast({
          t: 'openTerminal',
          repoId,
          session: session.id,
          name: title,
          focus: true,
        });
        return {};
      },
    });
  }

  /** Sets one source's problems for a file and sends the file's combined list. */
  private setDiagnostics(source: string, file: string, items: ZohoDiagnostic[]) {
    let bySource = this.diagnosticSources.get(source);
    if (!bySource) {
      bySource = new Map();
      this.diagnosticSources.set(source, bySource);
    }
    if (items.length) bySource.set(file, items);
    else bySource.delete(file);
    const combined = [...this.diagnosticSources.values()].flatMap((m) => m.get(file) ?? []);
    if (combined.length) this.diagnostics.set(file, combined);
    else this.diagnostics.delete(file);
    this.broadcast({ t: 'diagnostics', path: file, items: combined });
  }

  // ── Setup ─────────────────────────────────────────────────────────────────

  private readSetup(): Setup {
    try {
      const raw = JSON.parse(
        fs.readFileSync(path.join(this.dir, 'setup.json'), 'utf8'),
      ) as Partial<Setup>;
      return {
        enabled: raw.enabled === true,
        extensionPath: typeof raw.extensionPath === 'string' ? raw.extensionPath : null,
        extraProjects: Array.isArray(raw.extraProjects) ? raw.extraProjects.map(String) : [],
      };
    } catch {
      return { enabled: false, extensionPath: null, extraProjects: [] };
    }
  }

  private writeSetup() {
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const file = path.join(this.dir, 'setup.json');
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.setup, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, file);
  }

  private refreshExtension() {
    this.extension = locateExtension({
      customPath: this.setup.extensionPath,
      installDir: path.join(this.dir, 'extensions'),
      vscodeDir: this.options.vscodeExtensionsDir,
    });
    this.contributes = this.extension ? readContributes(this.extension.path) : null;
    this.settings.setDefaults(settingDefaults(this.contributes));
  }

  /** Starts the host if Zoho Services is turned on (called once the server is up). */
  start() {
    if (this.setup.enabled && this.options.enabled) this.launch();
  }

  status(): ZohoStatus {
    return {
      available: this.options.enabled,
      ...(this.options.enabled
        ? {}
        : { reason: this.options.reason ?? 'Zoho Services is off on this server.' }),
      enabled: this.setup.enabled,
      extension: this.extension,
      host: this.hostState,
      ...(this.hostError ? { hostError: this.hostError } : {}),
      activated: this.activated,
      java: this.java?.status() ?? {
        available: false,
        reason: 'Java tooling is not available.',
      },
    };
  }

  async configure(input: ZohoSetupInput): Promise<ZohoStatus> {
    if (!this.options.enabled)
      throw new AppError('FORBIDDEN', this.status().reason ?? 'Unavailable');
    if (input.extensionPath !== undefined) {
      const chosen = input.extensionPath ? path.resolve(input.extensionPath) : null;
      if (chosen && !locateExtension({ customPath: chosen, installDir: '' })) {
        throw new AppError('BAD_REQUEST', `${chosen} does not hold the Zoho Services extension`);
      }
      this.setup.extensionPath = chosen;
    }
    if (input.enabled !== undefined) this.setup.enabled = input.enabled;
    this.writeSetup();
    this.refreshExtension();
    this.java?.refresh();
    await this.stopHost();
    if (!this.setup.enabled) await this.java?.deactivate();
    if (this.setup.enabled) this.launch();
    this.broadcastStatus();
    return this.status();
  }

  async install(file: string): Promise<ZohoStatus> {
    if (!this.options.enabled)
      throw new AppError('FORBIDDEN', this.status().reason ?? 'Unavailable');
    let info: ZohoExtensionInfo;
    try {
      info = await installVsix(file, path.join(this.dir, 'extensions'));
    } catch (error) {
      throw new AppError('BAD_REQUEST', error instanceof Error ? error.message : String(error));
    }
    this.setup.extensionPath = info.path;
    return this.configure({ enabled: true });
  }

  async restart(): Promise<ZohoStatus> {
    await this.stopHost();
    this.crashes = 0;
    if (this.setup.enabled && this.options.enabled) this.launch();
    return this.status();
  }

  async stop() {
    this.stopping = true;
    await this.stopHost();
    await this.java?.deactivate();
  }

  // ── Projects ──────────────────────────────────────────────────────────────

  /** The open projects: E.D.I.T.H.'s repositories plus Zoho projects that are not Git clones. */
  projects(): string[] {
    const repos = this.options.git
      .listRepos()
      .filter((r) => r.available)
      .map((r) => r.path);
    const extra = this.setup.extraProjects.filter(
      (p) => fs.existsSync(p) && !repos.some((r) => path.resolve(r) === path.resolve(p)),
    );
    return [...repos, ...extra];
  }

  /** The database login of each Zoho project open in STARK (and those directly inside it). */
  dbConfigs(): ZohoDbConfig[] {
    return findZohoProjects(this.projects()).map(readDbConfig);
  }

  /** Changes a Zoho project's MySQL login; the next run or debug uses it. */
  updateDbConfig(input: ZohoDbConfigUpdate): ZohoDbConfig {
    const project = path.resolve(input.project);
    if (!findZohoProjects(this.projects()).includes(project)) {
      throw AppError.notFound(`${input.project} is not an open Zoho project`);
    }
    return writeDbConfig({ ...input, project });
  }

  /**
   * Where the extension clones new projects: the folder selected in F.R.I.D.A.Y., like the
   * folder open in VS Code. When that folder is itself a Zoho project, beside it instead.
   * `null` keeps the extension's own folder (~/VsCode-ZohoServices).
   */
  cloneFolder(): string | null {
    const folder = this.currentFolder;
    if (!folder) return null;
    if (fs.existsSync(path.join(folder, '.zcode', 'zohoprojectconf.json')))
      return path.dirname(folder);
    return folder;
  }

  /** The E.D.I.T.H. repository a path belongs to, if any. */
  repoIdOf(file: string): string | null {
    const resolved = path.resolve(file);
    const match = this.options.git
      .listRepos()
      .filter((r) => resolved === r.path || resolved.startsWith(r.path + path.sep))
      .sort((a, b) => b.path.length - a.path.length)[0];
    return match?.id ?? null;
  }

  private projectsChanged() {
    const projects = this.projects();
    this.java?.setProjects(projects);
    void this.rpc?.request('projects', { projects }).catch(() => {});
  }

  private async createProject(projectPath: string) {
    const resolved = path.resolve(projectPath);
    try {
      await this.options.git.addRepo({ path: resolved, init: false });
    } catch (error) {
      const reason =
        error instanceof AppError
          ? (error.details as { reason?: string } | undefined)?.reason
          : undefined;
      if (error instanceof AppError && error.code === 'CONFLICT') return;
      if (reason !== 'not-a-repo') throw error;
      // A Mercurial clone: Zoho Services works with it; the editor needs a Git repository.
      if (!this.setup.extraProjects.includes(resolved)) {
        this.setup.extraProjects.push(resolved);
        this.writeSetup();
      }
      this.projectsChanged();
      this.broadcast({
        t: 'notify',
        level: 'info',
        message: `${path.basename(resolved)} was added to Zoho Services. It is not a Git repository, so F.R.I.D.A.Y.'s editor cannot open it as a project.`,
      });
    }
  }

  // ── Browser side ──────────────────────────────────────────────────────────

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    listener({ t: 'snapshot', snapshot: this.snapshot() });
    return () => this.listeners.delete(listener);
  }

  snapshot(): ZohoSnapshot {
    return {
      status: this.status(),
      contributes: this.contributes,
      menu: this.menu,
      trees: this.trees,
      forms: [...this.forms.values()],
      alerts: [...this.alerts.values()].map((a) => a.alert),
      quickPicks: [...this.picks.values()].map((p) => p.pick),
      inputBoxes: [...this.boxes.values()].map((b) => b.box),
      progress: [...this.progress.values()],
      channels: Object.fromEntries(this.channels),
      diagnostics: Object.fromEntries(this.diagnostics),
      settings: this.settingValues(),
      debugSessions: this.java?.sessionList() ?? [],
      breakpoints: this.bps.all(),
    };
  }

  private settingValues(): Record<string, unknown> {
    const values: Record<string, unknown> = {};
    for (const setting of this.contributes?.configuration ?? []) {
      values[setting.key] = this.settings.get(setting.key);
    }
    return values;
  }

  updateSetting(key: string, value: unknown) {
    if (!this.contributes?.configuration.some((c) => c.key === key)) {
      throw new AppError('BAD_REQUEST', `${key} is not a Zoho Services setting`);
    }
    this.settings.set('user', key, value === '' ? undefined : value);
    this.settingChanged({ key, scope: 'user' });
  }

  private settingChanged(change: { key: string; scope: SettingsScope; project?: string }) {
    void this.rpc?.request('settings.changed', change).catch(() => {});
    if (change.key.startsWith('java.')) this.java?.settingsChanged();
    this.broadcast({ t: 'settings', settings: this.settingValues() });
  }

  private broadcast(message: ZohoServerMessage) {
    for (const listener of this.listeners) {
      try {
        listener(message);
      } catch {
        // A closing socket.
      }
    }
  }

  private broadcastStatus() {
    this.broadcast({ t: 'status', status: this.status() });
  }

  /** A message from a browser tab. `reply` answers only that tab. */
  async handleClient(message: ZohoClientMessage, reply: Listener): Promise<void> {
    switch (message.t) {
      case 'workspace': {
        const folder = message.folder ? path.resolve(message.folder) : null;
        this.currentFolder = folder && isDirectory(folder) ? folder : null;
        await this.rpc?.request('cloneFolder', { folder: this.cloneFolder() }).catch(() => {});
        return;
      }
      case 'alertAnswer': {
        const entry = this.alerts.get(message.id);
        if (!entry) return;
        this.alerts.delete(message.id);
        this.broadcast({ t: 'alertClosed', id: message.id });
        entry.resolve(message.action);
        return;
      }
      case 'quickPickAnswer': {
        const entry = this.picks.get(message.id);
        if (!entry) return;
        this.picks.delete(message.id);
        this.broadcast({ t: 'quickPickClosed', id: message.id });
        entry.resolve(message.index);
        return;
      }
      case 'inputBoxAnswer': {
        const entry = this.boxes.get(message.id);
        if (!entry) return;
        this.boxes.delete(message.id);
        this.broadcast({ t: 'inputBoxClosed', id: message.id });
        entry.resolve(message.value);
        return;
      }
      case 'formDismiss':
        this.forms.delete(message.id);
        this.broadcast({ t: 'formClosed', id: message.id });
        await this.call('formDismiss', { id: message.id });
        return;
      case 'treeChildren':
        try {
          const nodes = await this.call<ZohoSnapshot['trees']>('treeChildren', {
            view: message.view,
            parent: message.parent,
          });
          reply({ t: 'treeChildren', req: message.req, nodes: (nodes ?? []) as never });
        } catch (error) {
          reply({
            t: 'treeChildren',
            req: message.req,
            nodes: [],
            error: error instanceof Error ? error.message : String(error),
          });
        }
        return;
      case 'command':
        await this.call('command', { command: message.command, node: message.node });
        return;
      case 'menuInvoke':
        await this.call('menuInvoke', { id: message.id });
        return;
      case 'treeInvoke':
        await this.call('treeInvoke', { view: message.view, id: message.id });
        return;
      case 'treeToggle':
        await this.call('treeToggle', {
          view: message.view,
          id: message.id,
          expanded: message.expanded,
        });
        return;
      case 'treeSearch':
        await this.call('treeSearch', { view: message.view, text: message.text });
        return;
      case 'formAction':
        await this.call('formAction', {
          id: message.id,
          action: message.action,
          values: message.values,
        });
        return;
      case 'editor':
        await this.call('editor', { event: message.event, path: message.path });
        return;
      case 'javaDocument':
        this.java?.document(message.event, message.path, message.text);
        return;
      case 'javaRequest':
        try {
          if (!this.java) throw new Error('Java support is not available on this server');
          const body = await this.java.languageRequest(message.method, message.params);
          reply({ t: 'javaReply', req: message.req, body });
        } catch (error) {
          reply({
            t: 'javaReply',
            req: message.req,
            error: error instanceof Error ? error.message : String(error),
          });
        }
        return;
      case 'debugRequest':
        try {
          if (!this.java) throw new Error('Java debugging is not available');
          const body = await this.java.debugRequest(message.session, message.command, message.args);
          reply({ t: 'debugReply', req: message.req, body });
        } catch (error) {
          reply({
            t: 'debugReply',
            req: message.req,
            error: error instanceof Error ? error.message : String(error),
          });
        }
        return;
      case 'debugAction':
        try {
          await this.java?.debugAction(message.session, message.action, message.threadId);
        } catch (error) {
          reply({
            t: 'notify',
            level: 'error',
            message: error instanceof Error ? error.message : String(error),
          });
        }
        return;
      case 'setBreakpoints':
        this.java?.setBreakpoints(path.resolve(message.path), message.breakpoints);
        return;
    }
  }

  /** Registered Zoho Services tasks (for "Run Task"). */
  async tasks(): Promise<{ label: string; projectPath?: string }[]> {
    return (await this.call<{ label: string; projectPath?: string }[]>('tasks', {})) ?? [];
  }

  async runTask(label: string, projectPath?: string) {
    if (!this.rpc) throw new AppError('CONFLICT', 'Zoho Services is not running');
    await this.rpc.request('task.start', { label, projectPath });
  }

  private async call<T = unknown>(method: string, params: unknown): Promise<T | undefined> {
    if (!this.rpc) {
      if (method !== 'editor' && method !== 'formDismiss') {
        this.broadcast({ t: 'notify', level: 'warning', message: 'Zoho Services is not running.' });
      }
      return undefined;
    }
    return this.rpc.request<T>(method, params);
  }

  // ── The host process ──────────────────────────────────────────────────────

  private launch() {
    if (this.child || !this.extension) {
      if (!this.extension) {
        this.hostError =
          'The Zoho Services extension was not found. Install it in VS Code, or install its .vsix here.';
        this.broadcastStatus();
      }
      return;
    }
    let entry: { file: string; execArgv: string[] };
    try {
      entry = hostEntry();
    } catch (error) {
      this.hostState = 'crashed';
      this.hostError = error instanceof Error ? error.message : String(error);
      this.broadcastStatus();
      return;
    }
    const projects = this.projects();
    const init: HostInit = {
      extensionPath: this.extension.path,
      extensionId: ZOHO_EXTENSION_ID,
      extensionVersion: this.extension.version,
      settingsDir: this.dir,
      defaults: settingDefaults(this.contributes),
      projects,
      cloneFolder: this.cloneFolder(),
      java: this.java?.status().available ?? false,
    };
    this.java?.setProjects(projects);
    this.java?.activate();
    this.hostState = 'starting';
    this.hostError = undefined;
    this.activated = false;
    this.stopping = false;
    this.appendChannel(HOST_CHANNEL, [
      `Starting Zoho Services ${this.extension.version} from ${this.extension.path}`,
    ]);
    const child = fork(entry.file, [], {
      cwd: this.extension.path,
      execArgv: this.options.hostExecArgv ?? entry.execArgv,
      env: { ...shellEnv(), ZOHO_HOST_INIT: JSON.stringify(init) },
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      serialization: 'json',
    });
    this.child = child;
    const rpc = new Rpc({
      send: (message) => child.send(message as never),
      onMessage: (listener) => child.on('message', listener),
    });
    this.rpc = rpc;
    const relay = (chunk: Buffer) =>
      this.appendChannel(HOST_CHANNEL, chunk.toString('utf8').split(/\r?\n/).filter(Boolean));
    child.stdout?.on('data', relay);
    child.stderr?.on('data', relay);
    this.registerHostHandlers(rpc);
    child.on('exit', (code, signal) => {
      if (this.child !== child) return;
      rpc.close('Zoho Services stopped');
      this.child = null;
      this.rpc = null;
      this.clearHostUi();
      const expected = this.stopping;
      this.hostState = expected ? 'stopped' : 'crashed';
      this.activated = false;
      if (!expected) {
        this.hostError = `The Zoho Services host stopped (${signal ?? `exit code ${code}`}).`;
        this.options.logger.warn('Zoho Services host stopped', { code, signal });
        this.appendChannel(HOST_CHANNEL, [this.hostError]);
        // Like an extension host: restart once, then wait for the user.
        if (this.crashes++ < 1 && this.setup.enabled) setTimeout(() => this.launch(), 1000).unref();
      }
      this.broadcastStatus();
    });
    this.broadcastStatus();
  }

  private async stopHost() {
    const child = this.child;
    if (!child) return;
    this.stopping = true;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        resolve();
      }, 3000);
      child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
      child.kill('SIGTERM');
    });
  }

  private clearHostUi() {
    this.menu = [];
    this.trees = [];
    this.forms.clear();
    this.progress.clear();
    for (const { resolve } of this.alerts.values()) resolve(null);
    for (const { resolve } of this.picks.values()) resolve(null);
    for (const { resolve } of this.boxes.values()) resolve(null);
    this.alerts.clear();
    this.picks.clear();
    this.boxes.clear();
    this.broadcast({ t: 'snapshot', snapshot: this.snapshot() });
  }

  private appendChannel(channel: string, raw: string[]) {
    if (raw.length === 0) return;
    const lines = raw.map(redactSecrets);
    this.logs.append(channel, lines);
    const list = this.channels.get(channel) ?? [];
    list.push(...lines);
    if (list.length > CHANNEL_LINES) list.splice(0, list.length - CHANNEL_LINES);
    this.channels.set(channel, list);
    this.broadcast({ t: 'log', channel, lines });
  }

  /** Keeps what the host shows, then passes it on to the browsers. */
  private applyUi(message: ZohoServerMessage) {
    switch (message.t) {
      case 'menu':
        this.menu = message.menu;
        break;
      case 'trees':
        this.trees = message.trees;
        break;
      case 'form':
        this.forms.set(message.form.id, message.form);
        break;
      case 'formClosed':
        this.forms.delete(message.id);
        break;
      case 'progress':
        this.progress.set(message.progress.id, message.progress);
        break;
      case 'progressDone':
        this.progress.delete(message.id);
        break;
      case 'log':
        this.appendChannel(
          message.channel,
          message.lines.flatMap((l) => l.split(/\r?\n/)),
        );
        return;
      case 'diagnostics':
        this.setDiagnostics('extension', message.path, message.items);
        return;
      default:
        break;
    }
    this.broadcast(message);
  }

  private registerHostHandlers(rpc: Rpc) {
    rpc.handle<ZohoServerMessage, null>('ui', (message) => {
      this.applyUi(message);
      return null;
    });
    rpc.handle<{ level: string; text: string }, null>('host.log', ({ level, text }) => {
      const prefix = level === 'error' ? '[error] ' : level === 'warn' ? '[warning] ' : '';
      this.appendChannel(
        HOST_CHANNEL,
        text.split(/\r?\n/).map((l) => prefix + l),
      );
      return null;
    });
    rpc.handle('host.ready', () => {
      this.hostState = 'running';
      this.broadcastStatus();
      return null;
    });
    rpc.handle<{ error?: string }, null>('host.activated', ({ error }) => {
      this.activated = !error;
      this.crashes = 0;
      if (error) this.hostError = `Activation failed: ${error}`;
      this.broadcastStatus();
      return null;
    });
    rpc.handle('host.reload', () => {
      void this.restart();
      return null;
    });
    rpc.handle<Omit<ZohoAlert, 'id'>, string | null>(
      'ui.alert',
      (alert) =>
        new Promise((resolve) => {
          const full: ZohoAlert = { ...alert, id: randomUUID() };
          this.alerts.set(full.id, { alert: full, resolve });
          this.broadcast({ t: 'alert', alert: full });
        }),
    );
    rpc.handle<Omit<ZohoQuickPick, 'id'>, number | null>(
      'ui.quickPick',
      (pick) =>
        new Promise((resolve) => {
          const full: ZohoQuickPick = { ...pick, id: randomUUID() };
          this.picks.set(full.id, { pick: full, resolve });
          this.broadcast({ t: 'quickPick', pick: full });
        }),
    );
    rpc.handle<Omit<ZohoInputBox, 'id'>, string | null>(
      'ui.inputBox',
      (box) =>
        new Promise((resolve) => {
          const full: ZohoInputBox = { ...box, id: randomUUID() };
          this.boxes.set(full.id, { box: full, resolve });
          this.broadcast({ t: 'inputBox', box: full });
        }),
    );
    rpc.handle<{ path: string }, null>('project.create', async ({ path: projectPath }) => {
      await this.createProject(projectPath);
      return null;
    });
    rpc.handle<
      {
        key: string;
        label: string;
        commandLine: string;
        cwd: string;
        env: Record<string, string>;
        projectPath: string | null;
      },
      { session: string }
    >('task.run', (task) => {
      const repoId = this.repoIdOf(task.projectPath ?? task.cwd);
      const session = this.options.terminal.create({
        repoId: repoId ?? '',
        cwd: fs.existsSync(task.cwd) ? task.cwd : (task.projectPath ?? process.cwd()),
        cols: 120,
        rows: 30,
        command: task.commandLine,
        env: task.env,
        title: task.label,
        onExit: (exitCode) => {
          void this.rpc?.request('task.end', { key: task.key, exitCode }).catch(() => {});
        },
      });
      this.broadcast({
        t: 'openTerminal',
        repoId,
        session: session.id,
        name: task.label,
        focus: false,
      });
      return { session: session.id };
    });
    rpc.handle<{ title: string; cwd: string | null }, null>('terminal.new', ({ title, cwd }) => {
      const dir = cwd && fs.existsSync(cwd) ? cwd : (this.projects()[0] ?? process.cwd());
      const repoId = this.repoIdOf(dir);
      const session = this.options.terminal.create({
        repoId: repoId ?? '',
        cwd: dir,
        cols: 120,
        rows: 30,
      });
      this.broadcast({ t: 'openTerminal', repoId, session: session.id, name: title, focus: true });
      return null;
    });
    rpc.handle<{ folder: string | null; config: Record<string, unknown> }, boolean>(
      'debug.start',
      async ({ folder, config }) => {
        const java = this.java;
        if (!java?.status().available) {
          throw new Error(
            java?.status().reason ?? 'Java debugging is not available in F.R.I.D.A.Y.',
          );
        }
        let resolved = config;
        if (typeof config.type === 'string' && config.type !== 'java') {
          resolved =
            (await rpc.request<Record<string, unknown>>('debug.resolve', {
              type: config.type,
              config,
            })) ?? config;
        }
        return java.startDebugging(folder, resolved);
      },
    );
    rpc.handle<{ command: string; args: unknown[] }, unknown>(
      'java.command',
      ({ command, args }) => {
        const java = this.java;
        if (!java?.status().available)
          throw new Error('The Java language server is not available.');
        return java.command(command, args ?? []);
      },
    );
    rpc.handle<{ key: string; scope: SettingsScope; project?: string }, null>(
      'settings.changed',
      (change) => {
        if (change.key.startsWith('java.')) this.java?.settingsChanged();
        this.broadcast({ t: 'settings', settings: this.settingValues() });
        return null;
      },
    );
  }

  /** Asks the host to resend its menus and open dialogs (after a browser reconnects). */
  async resync() {
    await this.call('snapshot', {});
  }
}

function isDirectory(dir: string): boolean {
  try {
    return fs.statSync(dir).isDirectory();
  } catch {
    return false;
  }
}
