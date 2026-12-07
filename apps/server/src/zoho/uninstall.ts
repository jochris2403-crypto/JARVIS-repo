import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  ZohoCleanupItem,
  ZohoCleanupResult,
  ZohoProjectInfo,
  ZohoUninstallPlan,
} from '@jarvis/shared';
import { AppError } from '../errors/app-error.js';
import { findZohoProjects } from './db-config.js';

/*
 * Uninstalling a Zoho Services project, which the extension itself cannot do: stops what
 * runs from it, moves its deployment, the extension's data for it and (if chosen) its
 * source folder to the Trash, and forgets it in STARK (repository list, breakpoints).
 * Nothing is deleted outright, and the database schema is left alone (it is data, and
 * the projects share one schema name). "Leftovers" are the same kinds of things that no
 * project uses any more.
 *
 * The browser only sends item ids; every action is taken from a plan computed again here.
 */

export interface RunningProcess {
  pid: number;
  command: string;
}

export interface UninstallDeps {
  home: string;
  /** Where Zoho projects may be: STARK's folders and repositories, the clone folder. */
  roots(): string[];
  repos(): { id: string; name: string; path: string; available: boolean }[];
  removeRepo(id: string): void;
  /** Forgets a project Zoho Services keeps outside the repository list (Mercurial clones). */
  forgetProject(project: string): void;
  breakpointFiles(): string[];
  removeBreakpoints(files: string[]): void;
  /** Folders never to move: STARK itself, its data. */
  protectedPaths(): string[];
  /** The Java language server's data folder (heap dumps left by crashes). */
  javaDir: string | null;
  processes(): Promise<RunningProcess[]>;
  kill(pid: number, signal: NodeJS.Signals): void;
  alive(pid: number): boolean;
  /** Moves a file or folder to the Trash; returns where it went. */
  trash(target: string): string;
  /** Why a source folder should not go (uncommitted or unpushed changes), or null. */
  sourceWarning(dir: string): Promise<string | null>;
  /** Tells the extension (if running) that projects changed. */
  changed(): void;
}

const CONF = path.join('.zcode', 'zohoprojectconf.json');

interface Project {
  path: string;
  name: string;
  repoName: string;
  deployPath: string | null;
  schema: string;
  dbHost: string;
}

function readProject(dir: string): Project {
  let conf: Record<string, unknown> = {};
  try {
    conf = JSON.parse(fs.readFileSync(path.join(dir, CONF), 'utf8')) as Record<string, unknown>;
  } catch {
    // A broken configuration: the folder is still a project.
  }
  const s = (k: string) => (typeof conf[k] === 'string' ? (conf[k] as string) : '');
  const deploy = s('ZIDE.DEPLOY_PATH');
  return {
    path: dir,
    name: path.basename(dir),
    repoName: s('ZIDE.REPO_NAME') || path.basename(dir),
    deployPath: deploy ? path.resolve(deploy) : null,
    schema: s('ZIDE.SCHEMA_NAME'),
    dbHost: s('ZIDE_DB_HOSTNAME'),
  };
}

/** `child` is `parent` or inside it. */
export function within(child: string, parent: string): boolean {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/** Command lines that mention a folder (as a whole path, not a longer name's prefix). */
export function mentions(command: string, dir: string): boolean {
  let at = command.indexOf(dir);
  while (at >= 0) {
    const next = command[at + dir.length];
    if (next === undefined || next === path.sep || /[\s"':=;,]/.test(next)) return true;
    at = command.indexOf(dir, at + 1);
  }
  return false;
}

export class ZohoUninstaller {
  constructor(private readonly deps: UninstallDeps) {}

  private get extensionDataDir() {
    return path.join(this.deps.home, '.extensions', 'zoho-services');
  }

  /** Every Zoho project on this machine that STARK or the extension can know about. */
  private allProjects(): Project[] {
    const roots = new Set<string>([
      ...this.deps.roots(),
      path.join(this.deps.home, 'VsCode-ZohoServices'),
    ]);
    for (const r of this.deps.repos()) {
      roots.add(r.path);
      roots.add(path.dirname(r.path));
    }
    for (const r of [...roots]) roots.add(path.dirname(r));
    const dirs = findZohoProjects([...roots].filter((r) => r !== path.parse(r).root));
    return dirs.map(readProject);
  }

  private project(dir: string): { project: Project; others: Project[] } {
    const resolved = path.resolve(dir);
    const all = this.allProjects();
    const project = all.find((p) => p.path === resolved);
    if (!project) throw AppError.notFound(`${dir} is not a Zoho project`);
    return { project, others: all.filter((p) => p.path !== resolved) };
  }

  async projects(): Promise<ZohoProjectInfo[]> {
    const procs = await this.safeProcesses();
    return this.allProjects().map((p) => ({
      path: p.path,
      name: p.name,
      deployPath: p.deployPath,
      running: procs.some(
        (x) => (p.deployPath && mentions(x.command, p.deployPath)) || mentions(x.command, p.path),
      ),
    }));
  }

  private async safeProcesses(): Promise<RunningProcess[]> {
    try {
      return (await this.deps.processes()).filter((p) => p.pid !== process.pid);
    } catch {
      return [];
    }
  }

  /** Why a folder must not be moved, or null when it may. */
  private refusal(target: string, keep: string[]): string | null {
    const t = path.resolve(target);
    if (t === path.parse(t).root || t.split(path.sep).filter(Boolean).length < 2)
      return 'too close to the top of the disk';
    if (within(this.deps.home, t)) return 'it holds the home folder';
    for (const p of this.deps.protectedPaths()) {
      if (within(p, t) || within(t, p)) return `it holds or is inside ${p}`;
    }
    for (const k of keep) {
      if (within(k, t)) return `${k} is inside it`;
    }
    return null;
  }

  async plan(dir: string): Promise<ZohoUninstallPlan> {
    const { project, others } = this.project(dir);
    const items: ZohoCleanupItem[] = [];
    const kept: string[] = [];
    const otherPaths = others.flatMap((o) => [o.path, ...(o.deployPath ? [o.deployPath] : [])]);

    // 1. What runs from it (its server, a build), stopped first.
    for (const p of await this.safeProcesses()) {
      const fromDeploy = project.deployPath && mentions(p.command, project.deployPath);
      if (!fromDeploy && !mentions(p.command, project.path)) continue;
      items.push({
        id: `process:${p.pid}`,
        kind: 'process',
        label: `Stop process ${p.pid}`,
        detail: p.command.length > 300 ? `${p.command.slice(0, 300)}…` : p.command,
        checked: true,
      });
    }

    // 2. The deployment.
    if (project.deployPath) {
      const shared = others.find((o) => o.deployPath && within(o.deployPath, project.deployPath!));
      const refusal = this.refusal(project.deployPath, otherPaths);
      if (!fs.existsSync(project.deployPath)) {
        kept.push(`The deployment folder ${project.deployPath} no longer exists.`);
      } else if (shared) {
        kept.push(`The deployment ${project.deployPath} is also used by ${shared.name}.`);
      } else if (refusal) {
        kept.push(`The deployment ${project.deployPath} is kept: ${refusal}.`);
      } else {
        items.push({
          id: `path:deployment:${project.deployPath}`,
          kind: 'deployment',
          label: 'Deployment',
          detail: 'The server, its configuration, logs and the downloaded build',
          path: project.deployPath,
          checked: true,
        });
      }
    }

    // 3. The extension's own data for it.
    const meta = path.join(this.extensionDataDir, project.repoName);
    if (
      plainName(project.repoName) &&
      fs.existsSync(meta) &&
      !this.refusal(meta, otherPaths) &&
      !others.some((o) => o.repoName === project.repoName || o.name === project.repoName)
    ) {
      items.push({
        id: `path:extensionData:${meta}`,
        kind: 'extensionData',
        label: 'Zoho Services data',
        detail: 'What the extension records about changed files for this project',
        path: meta,
        checked: true,
      });
    }

    // 4. STARK's records.
    const repos = this.deps.repos().filter((r) => within(r.path, project.path));
    items.push({
      id: `registry:${project.path}`,
      kind: 'registry',
      label: 'Remove from STARK',
      detail: repos.length
        ? `Forget ${repos.map((r) => r.name).join(', ')} in E.D.I.T.H. and F.R.I.D.A.Y.; Java stops loading it`
        : 'Forget it in Zoho Services; Java stops loading it',
      checked: true,
    });
    const bps = this.deps.breakpointFiles().filter((f) => within(f, project.path));
    if (bps.length) {
      items.push({
        id: `breakpoints:${project.path}`,
        kind: 'breakpoints',
        label: `Breakpoints (${bps.length} file${bps.length === 1 ? '' : 's'})`,
        checked: true,
      });
    }

    // 5. The source folder itself, only when asked for.
    const sourceRefusal = this.refusal(project.path, otherPaths);
    if (sourceRefusal) {
      kept.push(`The project folder is kept: ${sourceRefusal}.`);
    } else {
      const warning = await this.deps.sourceWarning(project.path).catch(() => null);
      items.push({
        id: `path:source:${project.path}`,
        kind: 'source',
        label: 'Project folder (source code)',
        detail: 'The cloned repository',
        path: project.path,
        checked: false,
        ...(warning ? { warning } : {}),
      });
    }

    if (project.schema) {
      kept.push(
        `The database schema “${project.schema}”${project.dbHost ? ` on ${project.dbHost}` : ''} is left in place: it holds data${
          others.some((o) => o.schema === project.schema)
            ? ' and other projects use the same name'
            : ''
        }. Drop it in VERONICA if you no longer need it.`,
      );
    }
    kept.push(
      'Zoho Services’ shared tools (~/.cide) and global settings stay: every project uses them.',
    );
    return { project: project.path, name: project.name, items, kept };
  }

  /** Things no project uses any more. */
  async leftovers(): Promise<ZohoCleanupItem[]> {
    const all = this.allProjects();
    const items: ZohoCleanupItem[] = [];
    const used = new Set(all.flatMap((p) => [p.repoName, p.name]));
    const keep = all.flatMap((p) => [p.path, ...(p.deployPath ? [p.deployPath] : [])]);

    for (const e of readDirs(this.extensionDataDir)) {
      if (used.has(e)) continue;
      const full = path.join(this.extensionDataDir, e);
      items.push({
        id: `path:extensionData:${full}`,
        kind: 'extensionData',
        label: `Zoho Services data for ${e}`,
        detail: 'No project of that name exists',
        path: full,
        checked: false,
      });
    }

    const deployRoots = new Set<string>();
    for (const p of all) if (p.deployPath) deployRoots.add(path.dirname(p.deployPath));
    for (const r of this.deps.roots()) deployRoots.add(path.join(r, 'deployment'));
    for (const root of deployRoots) {
      for (const e of readDirs(root)) {
        const full = path.join(root, e);
        if (keep.some((k) => within(k, full) || within(full, k))) continue;
        // Only folders that look like a deployment (the extension unpacks AdventNet there).
        if (!fs.existsSync(path.join(full, 'AdventNet'))) continue;
        if (this.refusal(full, keep)) continue;
        items.push({
          id: `path:deployment:${full}`,
          kind: 'deployment',
          label: `Deployment ${e}`,
          detail: 'No project deploys here',
          path: full,
          checked: false,
        });
      }
    }

    for (const r of this.deps.repos()) {
      if (r.available || fs.existsSync(r.path)) continue;
      items.push({
        id: `repo:${r.id}`,
        kind: 'registry',
        label: `Repository entry ${r.name}`,
        detail: `${r.path} no longer exists`,
        checked: false,
      });
    }

    const missing = this.deps.breakpointFiles().filter((f) => !fs.existsSync(f));
    if (missing.length) {
      items.push({
        id: 'breakpoints:missing',
        kind: 'breakpoints',
        label: `Breakpoints in ${missing.length} deleted file${missing.length === 1 ? '' : 's'}`,
        checked: false,
      });
    }

    if (this.deps.javaDir) {
      for (const f of readFiles(this.deps.javaDir)) {
        if (!f.endsWith('.hprof')) continue;
        const full = path.join(this.deps.javaDir, f);
        items.push({
          id: `path:heapDump:${full}`,
          kind: 'heapDump',
          label: `Java heap dump ${f}`,
          detail: `${formatSize(fileSize(full))}, written when the Java language server ran out of memory`,
          path: full,
          checked: false,
        });
      }
    }
    return items;
  }

  async uninstall(dir: string, chosen: string[]): Promise<ZohoCleanupResult> {
    const plan = await this.plan(dir);
    const result = await this.run(plan.items, chosen);
    this.deps.changed();
    return result;
  }

  async clean(chosen: string[]): Promise<ZohoCleanupResult> {
    const result = await this.run(await this.leftovers(), chosen);
    this.deps.changed();
    return result;
  }

  private async run(items: ZohoCleanupItem[], chosen: string[]): Promise<ZohoCleanupResult> {
    const want = new Set(chosen);
    const selected = items.filter((i) => want.has(i.id));
    const result: ZohoCleanupResult = { done: [], failed: [] };
    const attempt = async (item: ZohoCleanupItem, action: () => Promise<void> | void) => {
      try {
        await action();
        result.done.push({ id: item.id, label: item.label });
      } catch (error) {
        result.failed.push({
          id: item.id,
          label: item.label,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    };
    // Processes first: a running server keeps its files open.
    for (const item of selected.filter((i) => i.kind === 'process')) {
      await attempt(item, () => this.stopProcess(Number(item.id.slice('process:'.length))));
    }
    for (const item of selected.filter((i) => i.kind !== 'process')) {
      await attempt(item, () => this.apply(item));
    }
    return result;
  }

  private async stopProcess(pid: number) {
    if (!this.deps.alive(pid)) return;
    this.deps.kill(pid, 'SIGTERM');
    for (let i = 0; i < 50 && this.deps.alive(pid); i++) await sleep(100);
    if (this.deps.alive(pid)) {
      this.deps.kill(pid, 'SIGKILL');
      for (let i = 0; i < 20 && this.deps.alive(pid); i++) await sleep(100);
    }
    if (this.deps.alive(pid)) throw new Error(`Process ${pid} did not stop`);
  }

  private apply(item: ZohoCleanupItem) {
    if (item.id.startsWith('path:')) {
      if (!item.path) throw new Error('No path');
      if (!fs.existsSync(item.path)) return;
      this.deps.trash(item.path);
      return;
    }
    if (item.id.startsWith('registry:')) {
      const project = item.id.slice('registry:'.length);
      for (const r of this.deps.repos()) if (within(r.path, project)) this.deps.removeRepo(r.id);
      this.deps.forgetProject(project);
      return;
    }
    if (item.id.startsWith('repo:')) {
      this.deps.removeRepo(item.id.slice('repo:'.length));
      return;
    }
    if (item.id === 'breakpoints:missing') {
      this.deps.removeBreakpoints(this.deps.breakpointFiles().filter((f) => !fs.existsSync(f)));
      return;
    }
    if (item.id.startsWith('breakpoints:')) {
      const project = item.id.slice('breakpoints:'.length);
      this.deps.removeBreakpoints(this.deps.breakpointFiles().filter((f) => within(f, project)));
      return;
    }
    throw new Error(`Unknown item ${item.id}`);
  }
}

// ── Helpers ─────────────────────────────────────────────────────────────────

/** A single folder name (the extension's per-project data is `<data>/<name>`). */
const plainName = (name: string) => !!name && name !== '.' && name !== '..' && !/[\\/]/.test(name);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function readDirs(dir: string): string[] {
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
      .map((e) => e.name);
  } catch {
    return [];
  }
}

function readFiles(dir: string): string[] {
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => e.name);
  } catch {
    return [];
  }
}

function fileSize(file: string): number {
  try {
    return fs.statSync(file).size;
  } catch {
    return 0;
  }
}

function formatSize(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(0)} MB`;
  return `${Math.ceil(bytes / 1024)} KB`;
}

function run(cmd: string, args: string[], cwd?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { cwd, timeout: 15_000, maxBuffer: 16 * 1024 * 1024 }, (error, stdout) =>
      error ? reject(error) : resolve(stdout),
    );
  });
}

/** Processes with their full command lines (`ps`; macOS and Linux). */
export async function listProcesses(): Promise<RunningProcess[]> {
  const out = await run('ps', ['-axww', '-o', 'pid=,command=']);
  return out
    .split('\n')
    .map((line) => /^\s*(\d+)\s+(.*)$/.exec(line))
    .filter((m): m is RegExpExecArray => !!m)
    .map((m) => ({ pid: Number(m[1]), command: m[2]! }));
}

export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** The user's Trash: ~/.Trash on macOS, the freedesktop one elsewhere. */
export function trashFolder(home = os.homedir()): string {
  return process.platform === 'darwin'
    ? path.join(home, '.Trash')
    : path.join(home, '.local', 'share', 'Trash', 'files');
}

/** Moves a file or folder into a Trash folder under a name not already taken. */
export function moveToTrash(target: string, trash = trashFolder()): string {
  fs.mkdirSync(trash, { recursive: true });
  const base = path.basename(target);
  let dest = path.join(trash, base);
  for (let n = 2; fs.existsSync(dest); n++) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    dest = path.join(trash, `${base} ${stamp}${n > 2 ? ` ${n}` : ''}`);
  }
  try {
    fs.renameSync(target, dest);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EXDEV') {
      throw new Error(`${target} is on another disk; move it to the Trash yourself`, {
        cause: error,
      });
    }
    throw error;
  }
  if (process.platform !== 'darwin' && path.basename(path.dirname(trash)) === 'Trash') {
    const info = path.join(path.dirname(trash), 'info', `${path.basename(dest)}.trashinfo`);
    try {
      fs.mkdirSync(path.dirname(info), { recursive: true });
      fs.writeFileSync(
        info,
        `[Trash Info]\nPath=${encodeURI(target)}\nDeletionDate=${new Date().toISOString().slice(0, 19)}\n`,
      );
    } catch {
      // The file is in the Trash; only "Restore" lacks its origin.
    }
  }
  return dest;
}

/** Uncommitted or unpushed work in a Git or Mercurial folder, in words. */
export async function sourceWarning(dir: string): Promise<string | null> {
  if (fs.existsSync(path.join(dir, '.git'))) {
    const status = await run('git', ['status', '--porcelain'], dir).catch(() => null);
    if (status === null) return 'Its Git status could not be read';
    const changed = status.split('\n').filter(Boolean).length;
    if (changed) return `${changed} uncommitted change${changed === 1 ? '' : 's'}`;
    const ahead = await run('git', ['rev-list', '--count', '@{upstream}..HEAD'], dir).catch(
      () => null,
    );
    if (ahead === null)
      return 'The branch has no upstream, so unpushed commits cannot be ruled out';
    if (Number(ahead.trim()) > 0) return `${ahead.trim()} commit(s) not pushed`;
    return null;
  }
  if (fs.existsSync(path.join(dir, '.hg'))) {
    const status = await run('hg', ['status'], dir).catch(() => null);
    if (status === null) return 'Its Mercurial status could not be read';
    const changed = status.split('\n').filter(Boolean).length;
    if (changed) return `${changed} uncommitted change${changed === 1 ? '' : 's'}`;
    const out = await run('hg', ['outgoing', '-q'], dir).catch(() => '');
    if (out.trim()) return 'Commits not pushed';
    return null;
  }
  return 'Not under version control: its files exist only here';
}
