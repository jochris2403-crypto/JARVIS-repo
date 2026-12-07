import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  ZohoAlert,
  ZohoDiagnostic,
  ZohoFieldType,
  ZohoForm,
  ZohoFormAction,
  ZohoFormField,
  ZohoMenuItem,
  ZohoTreeNode,
} from '@jarvis/shared';
import type { SettingsScope as Scope } from '../settings-files.js';
import type { HostState } from './host-state.js';
import {
  Diagnostic,
  DiagnosticSeverity,
  Disposable,
  EventEmitter,
  Position,
  Range,
  TextDocument,
  Uri,
  languageOf,
} from './primitives.js';

/**
 * F.R.I.D.A.Y.'s implementation of the Zoho Code IDE (`zcode`) extension API: the API the
 * Zoho Services logic is written against. It replaces the extension's own `out/zcode`
 * (which maps the same API onto VS Code), so the extension's logic runs unchanged and
 * F.R.I.D.A.Y. draws what VS Code would.
 */

export const SettingsScope = { User: 'user', Workspace: 'workspace', Project: 'project' } as const;
export const MessageType = {
  INFO: 'info',
  WARNING: 'warning',
  ERROR: 'error',
  SUCCESS: 'success',
} as const;
export const FormInputType = {
  TEXT_FIELD: 'textfield',
  PASSWORD_FIELD: 'passwordfield',
  LIST: 'list',
  CHECK_BOX: 'checkbox',
  FILE_EXPLORER: 'fileexplorer',
  LABEL: 'label',
} as const;
export const FormActionType = {
  SUBMIT: 'submit',
  CANCEL: 'cancel',
  SECONDARY: 'secondary',
} as const;

/* eslint-disable @typescript-eslint/no-explicit-any -- the extension's objects are untyped JavaScript */
type Any = any;

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

// ── Commands ────────────────────────────────────────────────────────────────

type CommandHandler = (...args: Any[]) => unknown;

export class CommandRegistry {
  private readonly handlers = new Map<string, { handler: CommandHandler; token: Disposable }>();

  constructor(
    private readonly builtin: (id: string, args: unknown[]) => Promise<unknown> | undefined,
  ) {}

  register(id: string, handler: CommandHandler): Disposable {
    // Zoho Code IDE allowed re-registering an id (the menus rebuild per project).
    this.handlers.get(id)?.token.dispose();
    const token = new Disposable(() => {
      if (this.handlers.get(id)?.token === token) this.handlers.delete(id);
    });
    this.handlers.set(id, { handler, token });
    return token;
  }

  has(id: string): boolean {
    return this.handlers.has(id);
  }

  /** Runs a command; like the VS Code adapter, a failure is logged and gives `undefined`. */
  async execute(id: string, ...args: unknown[]): Promise<unknown> {
    try {
      return await this.run(id, args);
    } catch (error) {
      console.error(`Failed to execute command "${id}":`, error);
      return undefined;
    }
  }

  /** Runs a command and lets a failure through (for the `vscode` API, which rejects). */
  async run(id: string, args: unknown[]): Promise<unknown> {
    const entry = this.handlers.get(id);
    if (entry) return await entry.handler(...args);
    const builtin = this.builtin(id, args);
    if (builtin) return await builtin;
    console.warn(`Zoho Services: command "${id}" is not available in F.R.I.D.A.Y.`);
    return undefined;
  }

  disposeAll() {
    for (const { token } of [...this.handlers.values()]) token.dispose();
    this.handlers.clear();
  }
}

// ── Form dialogs ────────────────────────────────────────────────────────────

let formSeq = 0;

function normalizeOptions(values: unknown): { id: string; label: string }[] {
  if (!Array.isArray(values)) return [];
  return values.map((value) => {
    if (typeof value === 'string') return { id: value, label: value };
    const option = value as { id?: unknown; label?: unknown };
    const id = String(option?.id ?? option?.label ?? '');
    return { id, label: String(option?.label ?? id) };
  });
}

function normalizeField(input: Any): ZohoFormField {
  const rawType = String(input.type ?? FormInputType.TEXT_FIELD).toLowerCase();
  const password = Boolean(input.password) || rawType === 'passwordfield' || rawType === 'password';
  const known: ZohoFieldType[] = [
    'textfield',
    'passwordfield',
    'list',
    'checkbox',
    'fileexplorer',
    'label',
  ];
  const type = password
    ? 'passwordfield'
    : known.includes(rawType as ZohoFieldType)
      ? (rawType as ZohoFieldType)
      : 'textfield';
  return {
    id: String(input.id),
    label: String(input.label ?? input.id),
    type,
    value: input.value === undefined || input.value === null ? '' : String(input.value),
    options: normalizeOptions(input.values),
    disabled: Boolean(input.disabled),
    placeholder: String(input.placeholder ?? input.placeHolder ?? ''),
    description: String(input.description ?? ''),
  };
}

function actionType(action: Any): ZohoFormAction['type'] {
  const type = String(action?.type ?? '').toLowerCase();
  return type === 'submit' || type === 'cancel' ? type : 'secondary';
}

export class HostFormDialog {
  readonly id = `form-${++formSeq}`;
  private disposed = false;
  private shown = false;
  private errors: Record<string, string> = {};
  private busy: string | null = null;

  constructor(
    private readonly config: Any,
    private readonly state: HostState,
    private readonly forms: Map<string, HostFormDialog>,
    private readonly showError: (message: string) => void,
  ) {}

  view(): ZohoForm {
    return {
      id: this.id,
      title: String(this.config.title ?? ''),
      description: String(this.config.description ?? ''),
      fields: (this.config.inputs ?? []).map(normalizeField),
      actions: (this.config.actions ?? []).map((a: Any) => ({
        id: String(a.id),
        label: String(a.label ?? a.id),
        type: actionType(a),
      })),
      errors: this.errors,
      busy: this.busy,
    };
  }

  show() {
    if (this.disposed) return;
    this.shown = true;
    this.forms.set(this.id, this);
    this.state.ui({ t: 'form', form: this.view() });
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.forms.delete(this.id);
    if (this.shown) this.state.ui({ t: 'formClosed', id: this.id });
  }

  /** The window was closed in the browser (the webview panel's close button in VS Code). */
  dismissed() {
    this.disposed = true;
    this.forms.delete(this.id);
  }

  async act(actionId: string, submitted: Record<string, string>) {
    const action = (this.config.actions ?? []).find((a: Any) => String(a.id) === actionId);
    if (!action || this.disposed) return;
    if (actionType(action) === 'submit') {
      const errors = this.validate(submitted);
      if (Object.keys(errors).length > 0) {
        this.errors = errors;
        this.state.ui({ t: 'form', form: this.view() });
        return;
      }
    }
    this.errors = {};
    this.busy = actionId;
    this.state.ui({ t: 'form', form: this.view() });
    try {
      await action.action?.(this.toFormData(submitted));
    } catch (error) {
      this.showError(`${String(action.label)} failed: ${errorText(error)}`);
    } finally {
      this.busy = null;
      if (!this.disposed) this.state.ui({ t: 'form', form: this.view() });
    }
  }

  /** Handlers receive the input list with `value` set to what was entered; checkboxes as booleans. */
  private toFormData(submitted: Record<string, string>) {
    return (this.config.inputs ?? []).map((input: Any) => {
      const raw = submitted[String(input.id)];
      const isCheckbox = String(input.type ?? '').toLowerCase() === FormInputType.CHECK_BOX;
      return { ...input, value: isCheckbox ? raw === 'true' : (raw ?? '') };
    });
  }

  private validate(submitted: Record<string, string>): Record<string, string> {
    const errors: Record<string, string> = {};
    for (const input of this.config.inputs ?? []) {
      if (typeof input.validation !== 'function') continue;
      try {
        const error = input.validation(submitted[String(input.id)] ?? '');
        if (error) errors[String(input.id)] = String(error);
      } catch (error) {
        errors[String(input.id)] = errorText(error);
      }
    }
    return errors;
  }
}

// ── Tree views ──────────────────────────────────────────────────────────────

function nodePath(node: Any): string | undefined {
  const data = node?.data;
  const fromData = data?._nodeData?.path ?? data?.path;
  if (typeof fromData === 'string' && fromData) return fromData;
  if (typeof node?.id === 'string' && node.id.startsWith('file://')) {
    try {
      return Uri.parse(node.id).fsPath;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function labelText(label: unknown): string {
  if (label && typeof label === 'object' && 'label' in label) return String((label as Any).label);
  return String(label ?? '');
}

export function toTreeNode(node: Any): ZohoTreeNode {
  const filePath = nodePath(node);
  return {
    id: String(node.id),
    label: labelText(node.label),
    ...(node.description !== undefined && node.description !== false
      ? { description: String(node.description) }
      : {}),
    ...(typeof node.tooltip === 'string' ? { tooltip: node.tooltip } : {}),
    ...(node.icon ? { icon: String(node.icon) } : {}),
    ...(node.contextValue ? { contextValue: String(node.contextValue) } : {}),
    hasChildren: Boolean(node.hasChildren),
    runnable: Boolean(node.command?.command),
    ...(filePath ? { path: filePath } : {}),
  };
}

export class HostTreePanel {
  private readonly nodesById = new Map<string, Any>();
  private readonly parentById = new Map<string, string>();
  private pushedRoots: Any[] | undefined;
  private searchKey = '';
  private readonly clearSearch = new EventEmitter<void>();

  constructor(
    readonly config: Any,
    private readonly provider: Any,
    private readonly state: HostState,
    private readonly onDispose: () => void,
  ) {}

  get id(): string {
    return String(this.config.id);
  }

  node(id: string): Any {
    return this.nodesById.get(id);
  }

  async children(parentId: string): Promise<ZohoTreeNode[]> {
    if (!parentId && this.pushedRoots) {
      this.register(this.pushedRoots, undefined);
      return this.pushedRoots.map(toTreeNode);
    }
    const children = this.searchKey
      ? ((await this.provider.searchChildren?.(parentId, this.searchKey)) ?? [])
      : await this.provider.getChildren(parentId);
    const nodes: Any[] = children ?? [];
    this.register(nodes, parentId || undefined);
    return nodes.map(toTreeNode);
  }

  toggled(id: string, expanded: boolean) {
    if (expanded) this.provider.onNodeExpanded?.(id);
    else this.provider.onNodeCollapsed?.(id);
  }

  onDidClearSearch(listener: () => unknown) {
    return this.clearSearch.event(listener);
  }

  refreshNode(nodeId?: string) {
    const known = nodeId !== undefined && this.nodesById.has(nodeId);
    this.state.ui({ t: 'treeChanged', view: this.id, node: known ? (nodeId as string) : null });
  }

  expandNode(nodeId: string) {
    if (this.nodesById.has(nodeId)) this.state.ui({ t: 'treeExpand', view: this.id, node: nodeId });
  }

  clearTree() {
    this.nodesById.clear();
    this.parentById.clear();
    this.pushedRoots = undefined;
  }

  /** Zoho Code IDE pushed nodes into the tree; roots are kept and served on the next request. */
  addChildren(nodes: Any[], parentNodeId?: string) {
    if (parentNodeId) {
      this.register(nodes, parentNodeId);
      this.refreshNode(parentNodeId);
      return;
    }
    this.pushedRoots = nodes;
    this.register(nodes, undefined);
    this.state.ui({ t: 'treeChanged', view: this.id, node: null });
  }

  async setSearch(searchKey: string) {
    const trimmed = searchKey.trim();
    this.searchKey = trimmed;
    this.pushedRoots = undefined;
    this.state.ui({ t: 'treeChanged', view: this.id, node: null });
    if (!trimmed) {
      this.provider.onSearchCleared?.();
      this.clearSearch.fire();
    }
  }

  get searchOptions() {
    return this.config.searchOptions;
  }

  dispose() {
    this.clearSearch.dispose();
    this.nodesById.clear();
    this.parentById.clear();
    this.onDispose();
  }

  private register(nodes: Any[], parentId: string | undefined) {
    for (const node of nodes) {
      this.nodesById.set(String(node.id), node);
      if (parentId) this.parentById.set(String(node.id), parentId);
      else this.parentById.delete(String(node.id));
    }
  }
}

// ── Menus ───────────────────────────────────────────────────────────────────

function sortByGroup(items: Any[]): Any[] {
  return items
    .map((item, index) => ({ item, index }))
    .sort((left, right) => {
      const a = String(left.item.group ?? '');
      const b = String(right.item.group ?? '');
      if (a !== b) return a.localeCompare(b, undefined, { numeric: true });
      return left.index - right.index;
    })
    .map((entry) => entry.item);
}

export class MenuModel {
  private roots: Any[] = [];
  private readonly byId = new Map<string, Any>();

  set(items: Any[]) {
    this.roots = items;
  }

  view(): ZohoMenuItem[] {
    this.byId.clear();
    const walk = (items: Any[], prefix: string): ZohoMenuItem[] =>
      sortByGroup(items).map((item, index) => {
        const id = `${prefix}${index}`;
        this.byId.set(id, item);
        const children = Array.isArray(item.subMenus) ? walk(item.subMenus, `${id}/`) : [];
        return {
          id,
          label: String(item.label ?? ''),
          ...(item.tooltip ? { tooltip: String(item.tooltip) } : {}),
          ...(item.icon ? { icon: String(item.icon) } : {}),
          runnable: children.length === 0 && Boolean(item.command),
          children,
        };
      });
    return walk(this.roots, '');
  }

  item(id: string): Any {
    return this.byId.get(id);
  }
}

// ── File watching ───────────────────────────────────────────────────────────

/** VS Code's default `files.watcherExclude`. */
const WATCH_EXCLUDES = [
  /[\\/]\.git[\\/]objects([\\/]|$)/,
  /[\\/]\.git[\\/]subtree-cache([\\/]|$)/,
  /[\\/]\.hg[\\/]store([\\/]|$)/,
  /[\\/]node_modules[\\/][^\\/]+[\\/]/,
];

class FileWatcher {
  private readonly created = new EventEmitter<Uri>();
  private readonly changed = new EventEmitter<Uri>();
  private readonly deleted = new EventEmitter<Uri>();
  private watcher: fs.FSWatcher | null = null;
  private readonly pending = new Map<string, NodeJS.Timeout>();

  constructor(globPattern: string) {
    const separator = globPattern.indexOf('/**');
    const base = separator >= 0 ? globPattern.slice(0, separator) : globPattern;
    if (!path.isAbsolute(base)) return;
    try {
      this.watcher = fs.watch(base, { recursive: true, persistent: false }, (_event, name) => {
        if (!name) return;
        const full = path.join(base, String(name));
        if (WATCH_EXCLUDES.some((re) => re.test(full))) return;
        // Coalesce the bursts a single save produces.
        clearTimeout(this.pending.get(full));
        this.pending.set(
          full,
          setTimeout(() => {
            this.pending.delete(full);
            this.emit(full);
          }, 80),
        );
      });
      this.watcher.on('error', (error) =>
        console.warn(`Zoho Services: watching ${base} stopped:`, error),
      );
    } catch (error) {
      console.warn(`Zoho Services: could not watch ${base}:`, error);
    }
  }

  private emit(full: string) {
    let stat: fs.Stats | null;
    try {
      stat = fs.statSync(full);
    } catch {
      stat = null;
    }
    const uri = Uri.file(full);
    if (!stat) this.deleted.fire(uri);
    // A file whose contents were written within a second of its creation is new.
    else if (stat.isFile() && Math.abs(stat.mtimeMs - stat.birthtimeMs) < 1000)
      this.created.fire(uri);
    else if (stat.isFile()) this.changed.fire(uri);
    else this.created.fire(uri);
  }

  onDidCreate(listener: (uri: Uri) => unknown) {
    return this.created.event(listener);
  }

  onDidChange(listener: (uri: Uri) => unknown) {
    return this.changed.event(listener);
  }

  onDidDelete(listener: (uri: Uri) => unknown) {
    return this.deleted.event(listener);
  }

  dispose() {
    this.watcher?.close();
    this.watcher = null;
    for (const timer of this.pending.values()) clearTimeout(timer);
    this.pending.clear();
    this.created.dispose();
    this.changed.dispose();
    this.deleted.dispose();
  }
}

// ── Tasks ───────────────────────────────────────────────────────────────────

interface ZTask {
  label: string;
  command?: string;
  args?: string[];
  cwd?: string;
  env?: Record<string, string>;
  projectPath?: string;
}

interface TaskEndEvent {
  task: ZTask;
  exitCode: number | undefined;
}

const taskKey = (label: string, projectPath?: string) =>
  `${projectPath ?? ''}|${label.toLowerCase()}`;

function commandLineOf(task: ZTask): string {
  const args = Array.isArray(task.args) ? task.args : [];
  const command = typeof task.command === 'string' ? task.command : '';
  return [command, ...args]
    .filter((part) => part !== '')
    .join(' ')
    .trim();
}

class TaskRunner {
  private readonly tasksByProject = new Map<string, ZTask[]>();
  private readonly started = new Map<string, ZTask>();
  private readonly endListeners = new Set<(event: TaskEndEvent) => unknown>();
  private readonly buffered: TaskEndEvent[] = [];
  private readonly exitCodes = new Map<string, number>();
  private readonly exitWaiters = new Map<string, ((code: number) => void)[]>();

  constructor(private readonly state: HostState) {}

  registerTasks(projectPath: string, tasks: ZTask[]) {
    this.tasksByProject.set(projectPath, tasks ?? []);
  }

  async fetchTasks(projectPath?: string): Promise<ZTask[]> {
    if (projectPath) return this.tasksByProject.get(projectPath) ?? [];
    return [...this.tasksByProject.values()].flat();
  }

  /** Every registered task, for the browser's "Run Task" list. */
  all(): { label: string; projectPath?: string }[] {
    return [...this.tasksByProject.values()]
      .flat()
      .map((t) => ({ label: t.label, ...(t.projectPath ? { projectPath: t.projectPath } : {}) }));
  }

  find(label: string, projectPath?: string): ZTask | undefined {
    const matches = (t: ZTask) => t.label?.toLowerCase() === label.toLowerCase();
    if (projectPath) return (this.tasksByProject.get(projectPath) ?? []).find(matches);
    return [...this.tasksByProject.values()].flat().find(matches);
  }

  async executeTask(task: ZTask): Promise<void> {
    const commandLine = commandLineOf(task);
    const unresolved = [...commandLine.matchAll(/\$\{([^}]+)\}/g)].map((m) => m[1]);
    if (unresolved.length > 0) {
      throw new Error(
        `Zoho Services task "${task.label}" has unresolved placeholders: ${unresolved.join(', ')}. ` +
          'These come from zohoprojectconf.json; the project may not have been analysed yet.',
      );
    }
    if (!commandLine) throw new Error(`Zoho Services task "${task.label}" has no command to run.`);
    const key = taskKey(task.label, task.projectPath);
    this.started.set(key, task);
    try {
      await this.state.rpc.request('task.run', {
        key,
        label: task.label,
        commandLine,
        cwd: task.cwd ?? task.projectPath ?? os.homedir(),
        env: task.env ?? {},
        projectPath: task.projectPath ?? null,
      });
    } catch (error) {
      this.started.delete(key);
      throw error;
    }
  }

  async executeTaskAndWait(task: ZTask): Promise<number | undefined> {
    const key = taskKey(task.label, task.projectPath);
    this.exitCodes.delete(key);
    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (exitCode: number | undefined, error?: unknown) => {
        if (settled) return;
        settled = true;
        subscription.dispose();
        if (error) {
          reject(error instanceof Error ? error : new Error(String(error)));
          return;
        }
        if (typeof exitCode === 'number' && exitCode !== 0) {
          reject(new Error(`Zoho Services task "${task.label}" exited with code ${exitCode}.`));
          return;
        }
        resolve(exitCode);
      };
      const subscription = this.onDidEndTask((event) => {
        const sameLabel = event.task.label?.toLowerCase() === task.label.toLowerCase();
        const sameProject =
          !event.task.projectPath ||
          !task.projectPath ||
          event.task.projectPath === task.projectPath;
        if (sameLabel && sameProject) finish(event.exitCode);
      });
      void this.waitForExit(key).then((code) => finish(code));
      void this.executeTask(task).catch((error: unknown) => finish(undefined, error));
    });
  }

  onDidEndTask(listener: (event: TaskEndEvent) => unknown): Disposable {
    this.endListeners.add(listener);
    if (this.buffered.length > 0) {
      const replay = this.buffered.splice(0);
      setTimeout(() => {
        for (const event of replay) void this.invoke(listener, event);
      }, 0);
    }
    return new Disposable(() => this.endListeners.delete(listener));
  }

  /** The server says a task's process ended. */
  ended(key: string, exitCode: number) {
    this.exitCodes.set(key, exitCode);
    const waiters = this.exitWaiters.get(key) ?? [];
    this.exitWaiters.delete(key);
    for (const resolve of waiters) resolve(exitCode);
    const task = this.started.get(key);
    this.started.delete(key);
    if (!task) return;
    if (exitCode !== 0)
      console.error(`Zoho Services task "${task.label}" exited with code ${exitCode}.`);
    const event: TaskEndEvent = { task, exitCode };
    if (this.endListeners.size === 0) {
      if (this.buffered.length < 16) this.buffered.push(event);
      return;
    }
    for (const listener of this.endListeners) void this.invoke(listener, event);
  }

  private waitForExit(key: string): Promise<number> {
    const already = this.exitCodes.get(key);
    if (typeof already === 'number') return Promise.resolve(already);
    return new Promise((resolve) => {
      const list = this.exitWaiters.get(key) ?? [];
      list.push(resolve);
      this.exitWaiters.set(key, list);
    });
  }

  private async invoke(listener: (event: TaskEndEvent) => unknown, event: TaskEndEvent) {
    try {
      await listener(event);
    } catch (error) {
      console.error(`Zoho Services task end handler failed for "${event.task.label}":`, error);
    }
  }
}

// ── Diagnostics ─────────────────────────────────────────────────────────────

const SEVERITY: Record<number, ZohoDiagnostic['severity']> = {
  [DiagnosticSeverity.Error]: 'error',
  [DiagnosticSeverity.Warning]: 'warning',
  [DiagnosticSeverity.Information]: 'info',
  [DiagnosticSeverity.Hint]: 'hint',
};

class Diagnostics {
  private readonly byOwner = new Map<string, Map<string, ZohoDiagnostic[]>>();

  constructor(private readonly state: HostState) {}

  collection(name: string) {
    const files = new Map<string, ZohoDiagnostic[]>();
    this.byOwner.set(`${name}#${this.byOwner.size}`, files);
    const push = (file: string) => this.publish(file);
    const keyOf = (uri: Any) => (typeof uri === 'string' ? path.resolve(uri) : (uri as Uri).fsPath);
    return {
      name,
      set: (uri: Any, diagnostics?: Any[]) => {
        if (Array.isArray(uri)) {
          for (const [entryUri, entryDiagnostics] of uri) {
            files.set(keyOf(entryUri), (entryDiagnostics ?? []).map(convert));
            push(keyOf(entryUri));
          }
          return;
        }
        const file = keyOf(uri);
        if (!diagnostics) files.delete(file);
        else files.set(file, diagnostics.map(convert));
        push(file);
      },
      delete: (uri: Any) => {
        const file = keyOf(uri);
        files.delete(file);
        push(file);
      },
      clear: () => {
        const all = [...files.keys()];
        files.clear();
        for (const file of all) push(file);
      },
      get: (uri: Any) => files.get(keyOf(uri)),
      has: (uri: Any) => files.has(keyOf(uri)),
      forEach: (callback: (uri: Uri, items: ZohoDiagnostic[]) => void) => {
        for (const [file, items] of files) callback(Uri.file(file), items);
      },
      dispose: () => {
        const all = [...files.keys()];
        files.clear();
        for (const file of all) push(file);
      },
    };
  }

  private publish(file: string) {
    const items: ZohoDiagnostic[] = [];
    for (const files of this.byOwner.values()) items.push(...(files.get(file) ?? []));
    this.state.ui({ t: 'diagnostics', path: file, items });
  }
}

function convert(d: Any): ZohoDiagnostic {
  const range = d.range ?? new Range(0, 0, 0, 0);
  return {
    line: Number(range.start?.line ?? 0),
    column: Number(range.start?.character ?? 0),
    endLine: Number(range.end?.line ?? range.start?.line ?? 0),
    endColumn: Number(range.end?.character ?? range.start?.character ?? 0),
    message: String(d.message ?? ''),
    severity: SEVERITY[Number(d.severity ?? DiagnosticSeverity.Error)] ?? 'error',
    ...(d.source ? { source: String(d.source) } : {}),
    ...(d.code !== undefined && d.code !== null ? { code: String(d.code) } : {}),
  };
}

// ── Documents ───────────────────────────────────────────────────────────────

export class Documents {
  private readonly docs = new Map<string, TextDocument>();
  activePath: string | null = null;
  readonly opened = new EventEmitter<TextDocument>();
  readonly saved = new EventEmitter<TextDocument>();

  /** The document for a file, read again from disk (the same object each time, as in VS Code). */
  load(file: string): TextDocument {
    const full = path.resolve(file);
    const text = fs.readFileSync(full, 'utf8');
    const existing = this.docs.get(full);
    if (existing) {
      existing.update(text);
      return existing;
    }
    const doc = new TextDocument(Uri.file(full), text, languageOf(full));
    this.docs.set(full, doc);
    return doc;
  }

  active(): { document: TextDocument | undefined } | undefined {
    if (!this.activePath) return { document: undefined };
    try {
      return { document: this.load(this.activePath) };
    } catch {
      return { document: undefined };
    }
  }

  event(kind: 'open' | 'save' | 'active', file: string | null) {
    if (kind === 'active') {
      this.activePath = file ? path.resolve(file) : null;
      return;
    }
    if (!file) return;
    let doc: TextDocument;
    try {
      doc = this.load(file);
    } catch {
      return;
    }
    if (kind === 'open') this.opened.fire(doc);
    else this.saved.fire(doc);
  }
}

// ── The API object ──────────────────────────────────────────────────────────

export interface ZcodeRuntime {
  api: Record<string, unknown>;
  commands: CommandRegistry;
  forms: Map<string, HostFormDialog>;
  trees: Map<string, HostTreePanel>;
  menu: MenuModel;
  tasks: TaskRunner;
  documents: Documents;
  debugProviders: Map<string, Any>;
  /** Sends the menu tree to the browser. */
  pushMenu(): void;
  pushTrees(): void;
}

let progressSeq = 0;

export function createZcode(
  state: HostState,
  builtinCommand: (id: string, args: unknown[]) => Promise<unknown> | undefined,
): ZcodeRuntime {
  const commands = new CommandRegistry(builtinCommand);
  const forms = new Map<string, HostFormDialog>();
  const trees = new Map<string, HostTreePanel>();
  const menu = new MenuModel();
  const tasks = new TaskRunner(state);
  const documents = new Documents();
  const diagnostics = new Diagnostics(state);
  const debugProviders = new Map<string, Any>();

  const notify = (level: 'info' | 'warning' | 'error' | 'success') => (message: unknown) =>
    state.ui({ t: 'notify', level, message: String(message) });
  const showErrorMessage = notify('error');

  const pushMenu = () => state.ui({ t: 'menu', menu: menu.view() });
  const pushTrees = () =>
    state.ui({
      t: 'trees',
      trees: [...trees.values()].map((tree) => ({
        id: tree.id,
        label: String(tree.config.label ?? tree.id),
        ...(tree.searchOptions?.placeholder
          ? { searchPlaceholder: String(tree.searchOptions.placeholder) }
          : {}),
      })),
    });

  const progress = (message: unknown, kind: 'notification' | 'status') => {
    const id = `progress-${++progressSeq}`;
    let done = false;
    state.ui({ t: 'progress', progress: { id, message: String(message), kind } });
    return {
      setMessage(next: unknown) {
        if (!done) state.ui({ t: 'progress', progress: { id, message: String(next), kind } });
      },
      dispose() {
        if (done) return;
        done = true;
        state.ui({ t: 'progressDone', id });
      },
    };
  };

  async function showAlertDialog(config: Any): Promise<string> {
    const actions: Any[] = config?.actions ?? [{ id: 'ok', label: 'OK', type: 'submit' }];
    const cancel = actions.find((a) => actionType(a) === 'cancel');
    const type = String(config?.type ?? MessageType.INFO).toLowerCase();
    const alert: Omit<ZohoAlert, 'id'> = {
      title: String(config?.title ?? ''),
      message: String(config?.message ?? ''),
      type: (['info', 'warning', 'error', 'success'].includes(type)
        ? type
        : 'info') as ZohoAlert['type'],
      actions: actions.map((a) => ({
        id: String(a.id),
        label: String(a.label ?? a.id),
        type: actionType(a),
      })),
      modal: true,
    };
    const answer = await state.rpc.request<string | null>('ui.alert', alert);
    if (answer === null || answer === undefined) return cancel ? String(cancel.id) : '';
    return String(answer);
  }

  const resolveScopeProject = (scope: Scope, resource?: Any): string | undefined => {
    if (scope !== 'project') return undefined;
    if (resource)
      return typeof resource === 'string' ? path.resolve(resource) : (resource as Uri).fsPath;
    return state.projects[0];
  };

  const isWritable = (scope: Scope, resource?: Any) => {
    if (scope === 'user') return true;
    if (scope === 'project') {
      const project = resolveScopeProject(scope, resource);
      return Boolean(project && state.projectOf(project) === path.resolve(project));
    }
    return state.projects.length > 0;
  };

  const api: Record<string, unknown> = {
    Uri,
    Disposable,
    Position,
    Range,
    Diagnostic,
    DiagnosticSeverity,
    SettingsScope,
    MessageType,
    FormInputType,
    FormActionType,
    ZOHO_SERVICES_TASK_TYPE: 'zohoservices',
    ZOHO_SERVICES_MENU_VIEW_ID: 'zohoservicesView',
    setExtensionContext: () => undefined,
    initializeMenuView: () => new Disposable(() => undefined),
    refreshMenuView: () => pushMenu(),
    registerCompatibilityCommands: () => [],
    registerTreeSearchCommand: () => new Disposable(() => undefined),
    registerTaskProvider: () => new Disposable(() => undefined),
    disposeCommands: () => commands.disposeAll(),

    workbench: {
      isDesktop: true,
      showErrorMessage,
      showInformationMessage: notify('info'),
      showWarningMessage: notify('warning'),
      showSuccessMessage: notify('success'),
      showProgressLoading: (message: unknown) => progress(message, 'notification'),
      createProgressBar: (message: unknown) => progress(message, 'status'),
      showAlertDialog,
      createFormDialog: (config: Any) => new HostFormDialog(config, state, forms, showErrorMessage),
      createTreeviewPanel: (config: Any, provider: Any) => {
        const id = String(config.id);
        trees.get(id)?.dispose();
        const panel = new HostTreePanel(config, provider, state, () => {
          if (trees.get(id) === panel) trees.delete(id);
          pushTrees();
        });
        trees.set(id, panel);
        pushTrees();
        return panel;
      },
      createLogChannel: (name: string) => ({
        log: (message: unknown) => state.ui({ t: 'log', channel: name, lines: [String(message)] }),
        appendLine: (message: unknown) =>
          state.ui({ t: 'log', channel: name, lines: [String(message)] }),
        show: () => state.ui({ t: 'showChannel', channel: name }),
        dispose: () => undefined,
      }),
      registerMenus: (location: string, items: Any[]) => {
        if (location !== 'titlebar') return new Disposable(() => undefined);
        const topLevel = items.length === 1 && items[0].subMenus ? items[0].subMenus : items;
        menu.set(topLevel);
        pushMenu();
        return new Disposable(() => {
          menu.set([]);
          pushMenu();
        });
      },
    },

    workspace: {
      get projects() {
        return state.projects.map((p) => Uri.file(p));
      },
      onDidProjectAdded: (listener: (uri: Uri) => unknown) => state.projectAdded.event(listener),
      onDidProjectRemoved: (listener: (uri: Uri) => unknown) =>
        state.projectRemoved.event(listener),
      onDidUpdatePreviewURL: (listener: () => unknown) =>
        state.settingsChanged.event((change) => {
          if (
            change.key === 'zohoservices.preview.urlTemplate' ||
            change.key === 'zohoservices.server.httpsPort'
          )
            return listener();
          return undefined;
        }),
      createFileSystemWatcher: (glob: string) => new FileWatcher(glob),
      createProject: async (projectPath: string) => {
        const resolved = path.resolve(projectPath);
        if (state.projects.some((p) => path.resolve(p) === resolved)) return;
        await state.rpc.request('project.create', { path: resolved });
      },
      previewURL: (port?: number | string) => {
        const template = String(
          state.settings.get('zohoservices.preview.urlTemplate') ?? 'https://{hostname}:{port}',
        );
        const httpsPort = String(state.settings.get('zohoservices.server.httpsPort') ?? '8443');
        const hostname = os.hostname();
        const host = hostname.toLowerCase().endsWith('.csez.zohocorpin.com')
          ? hostname
          : `${hostname}.csez.zohocorpin.com`;
        return template.replace('{hostname}', host).replace('{port}', String(port ?? httpsPort));
      },
    },

    commands: {
      registerCommand: (id: string, handler: CommandHandler) => commands.register(id, handler),
      executeCommand: (id: string, ...args: unknown[]) => commands.execute(id, ...args),
    },

    settings: {
      getValue: async (key: string, scope: Scope = 'workspace', resource?: Any) =>
        state.settings.get(key, resolveScopeProject(scope, resource)),
      setValue: async (key: string, value: unknown, scope: Scope = 'workspace', resource?: Any) => {
        if (!isWritable(scope, resource)) {
          console.warn(`Deferring setting "${key}": no writable ${scope} scope yet.`);
          return;
        }
        try {
          state.writeSetting(scope, key, value, resolveScopeProject(scope, resource));
        } catch (error) {
          console.error(`Failed to update setting "${key}":`, error);
        }
      },
      getScopedValue: (key: string, scope: Scope = 'workspace', resource?: Any) => {
        const inspected = state.settings.inspect(key, resolveScopeProject(scope, resource));
        if (scope === 'project') return inspected.workspaceFolderValue;
        if (scope === 'user') return inspected.globalValue;
        return inspected.workspaceValue;
      },
    },

    editor: {
      get activeTextEditor() {
        return documents.active();
      },
      openTextDocument: async (uri: Any) =>
        documents.load(typeof uri === 'string' ? uri : (uri as Uri).fsPath),
      showTextDocument: async (doc: Any) => {
        const file = doc?.uri?.fsPath ?? doc?.fileName;
        if (file) state.ui({ t: 'openFile', path: String(file) });
        return { document: doc };
      },
      onDidSaveTextDocument: (listener: (doc: TextDocument) => unknown) =>
        documents.saved.event(listener),
      onDidOpenTextDocument: (listener: (doc: TextDocument) => unknown) =>
        documents.opened.event(listener),
    },

    terminal: {
      registerTasks: (projectPath: string, list: ZTask[]) => tasks.registerTasks(projectPath, list),
      fetchTasks: (projectPath?: string) => tasks.fetchTasks(projectPath),
      executeTask: (task: ZTask) => tasks.executeTask(task),
      executeTaskAndWait: (task: ZTask) => tasks.executeTaskAndWait(task),
      onDidEndTask: (listener: (event: TaskEndEvent) => unknown) => tasks.onDidEndTask(listener),
    },

    debug: {
      startDebugging: async (folder: Any, nameOrConfiguration: Any) => {
        try {
          return await state.rpc.request<boolean>('debug.start', {
            folder: folder ? (folder as Uri).fsPath : null,
            config:
              typeof nameOrConfiguration === 'string'
                ? { name: nameOrConfiguration }
                : nameOrConfiguration,
          });
        } catch (error) {
          console.error('Failed to start debugging:', error);
          showErrorMessage(errorText(error));
          return false;
        }
      },
      registerDebugConfigurationProvider: (debugType: string, provider: Any) => {
        debugProviders.set(debugType, provider);
        return new Disposable(() => {
          if (debugProviders.get(debugType) === provider) debugProviders.delete(debugType);
        });
      },
    },

    languages: {
      createDiagnosticCollection: (name: string) => diagnostics.collection(name),
    },

    extensions: {
      get list() {
        const entries = [
          { id: state.init.extensionId, version: state.init.extensionVersion, isActive: true },
          ...(state.init.java
            ? [
                { id: 'redhat.java', version: '', isActive: true },
                { id: 'vscjava.vscode-java-debug', version: '', isActive: true },
              ]
            : []),
        ];
        return entries.flatMap((entry) => {
          const [, name] = entry.id.split('.');
          return name && name !== entry.id ? [entry, { ...entry, id: name }] : [entry];
        });
      },
    },

    user: {
      get email() {
        return state.userEmail();
      },
    },
  };

  return {
    api,
    commands,
    forms,
    trees,
    menu,
    tasks,
    documents,
    debugProviders,
    pushMenu,
    pushTrees,
  };
}
