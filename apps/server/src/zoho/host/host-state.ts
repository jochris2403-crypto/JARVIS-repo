import { execFileSync } from 'node:child_process';
import path from 'node:path';
import type { ZohoServerMessage } from '@jarvis/shared';
import type { Rpc } from '../rpc.js';
import { SettingsFiles, type SettingsScope } from '../settings-files.js';
import { EventEmitter, Uri } from './primitives.js';

/** What the server tells a new host process. */
export interface HostInit {
  extensionPath: string;
  extensionId: string;
  extensionVersion: string;
  /** Folder of F.R.I.D.A.Y.'s user / workspace settings files. */
  settingsDir: string;
  /** Default values of contributed settings. */
  defaults: Record<string, unknown>;
  projects: string[];
  /** Where new projects are cloned (the folder selected in F.R.I.D.A.Y.); null: the extension's own. */
  cloneFolder: string | null;
  /** Java language server and debugger are available. */
  java: boolean;
}

export interface SettingsChange {
  key: string;
  scope: SettingsScope;
  project?: string;
}

/** State shared by the `zcode` and `vscode` modules the host gives the extension. */
export class HostState {
  readonly settings: SettingsFiles;
  projects: string[];
  cloneFolder: string | null;
  readonly projectAdded = new EventEmitter<Uri>();
  readonly projectRemoved = new EventEmitter<Uri>();
  readonly foldersChanged = new EventEmitter<{ added: Uri[]; removed: Uri[] }>();
  readonly settingsChanged = new EventEmitter<SettingsChange>();
  private gitEmail: string | undefined;

  constructor(
    readonly init: HostInit,
    readonly rpc: Rpc,
  ) {
    this.settings = new SettingsFiles(init.settingsDir, init.defaults);
    this.projects = [...init.projects];
    this.cloneFolder = init.cloneFolder ?? null;
  }

  ui(message: ZohoServerMessage) {
    this.rpc.notify('ui', message);
  }

  setProjects(next: string[]) {
    const before = new Set(this.projects.map((p) => path.resolve(p)));
    const after = new Set(next.map((p) => path.resolve(p)));
    this.projects = [...next];
    const added = [...after].filter((p) => !before.has(p)).map((p) => Uri.file(p));
    const removed = [...before].filter((p) => !after.has(p)).map((p) => Uri.file(p));
    if (added.length || removed.length) this.foldersChanged.fire({ added, removed });
    for (const uri of added) this.projectAdded.fire(uri);
    for (const uri of removed) this.projectRemoved.fire(uri);
  }

  /** The open project that contains `file`, if any. */
  projectOf(file: string): string | undefined {
    const resolved = path.resolve(file);
    return this.projects
      .map((p) => path.resolve(p))
      .filter((p) => resolved === p || resolved.startsWith(p + path.sep))
      .sort((a, b) => b.length - a.length)[0];
  }

  writeSetting(scope: SettingsScope, key: string, value: unknown, project?: string) {
    this.settings.set(scope, key, value, project);
    const change: SettingsChange = { key, scope, ...(project ? { project } : {}) };
    this.rpc.notify('settings.changed', change);
    this.settingsChanged.fire(change);
  }

  userEmail(): string {
    const configured = String(this.settings.get('zohoservices.user.email') ?? '').trim();
    if (configured) return configured;
    if (this.gitEmail === undefined) {
      try {
        this.gitEmail = execFileSync('git', ['config', '--get', 'user.email'], {
          encoding: 'utf8',
          timeout: 3000,
        }).trim();
      } catch {
        this.gitEmail = '';
      }
    }
    return this.gitEmail;
  }
}
