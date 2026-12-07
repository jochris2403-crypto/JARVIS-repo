import fs from 'node:fs';
import path from 'node:path';

/**
 * VS Code-style settings for Zoho Services and the Java tooling, in three scopes:
 * user and workspace (F.R.I.D.A.Y.'s own files) and project (`<project>/.vscode/settings.json`,
 * the same file VS Code reads, so a project behaves alike in both editors).
 */

export type SettingsScope = 'user' | 'workspace' | 'project';

export interface SettingsInspection {
  defaultValue?: unknown;
  globalValue?: unknown;
  workspaceValue?: unknown;
  workspaceFolderValue?: unknown;
}

/** Removes comments and trailing commas, so VS Code's JSONC settings files parse. */
export function stripJsonc(text: string): string {
  let out = '';
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];
    if (inString) {
      out += ch;
      if (ch === '\\') {
        out += next ?? '';
        i++;
      } else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
    } else if (ch === '/' && next === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      out += '\n';
    } else if (ch === '/' && next === '*') {
      i += 2;
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++;
      i++;
    } else out += ch;
  }
  return out.replace(/,(\s*[}\]])/g, '$1');
}

export function readJsonc(file: string): Record<string, unknown> {
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return {};
  }
  if (!text.trim()) return {};
  try {
    const parsed = JSON.parse(stripJsonc(text.replace(/^\uFEFF/, ''))) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

/** A key's value in one settings object: the flat key (`java.home`) or the nested path. */
export function lookup(settings: Record<string, unknown>, key: string): unknown {
  if (Object.prototype.hasOwnProperty.call(settings, key)) return settings[key];
  const parts = key.split('.');
  // Longest flat prefix first, e.g. { "java.debug": { "settings.console": … } }.
  for (let split = parts.length - 1; split >= 1; split--) {
    const head = parts.slice(0, split).join('.');
    const value = settings[head];
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const found = lookup(value as Record<string, unknown>, parts.slice(split).join('.'));
      if (found !== undefined) return found;
    }
  }
  return undefined;
}

export class SettingsFiles {
  constructor(
    private readonly dir: string,
    /** Defaults contributed by the extension (and the Java tooling). */
    private defaults: Record<string, unknown> = {},
  ) {}

  setDefaults(defaults: Record<string, unknown>) {
    this.defaults = defaults;
  }

  file(scope: SettingsScope, project?: string): string | null {
    if (scope === 'user') return path.join(this.dir, 'user-settings.json');
    if (scope === 'workspace') return path.join(this.dir, 'workspace-settings.json');
    return project ? path.join(project, '.vscode', 'settings.json') : null;
  }

  read(scope: SettingsScope, project?: string): Record<string, unknown> {
    const file = this.file(scope, project);
    return file ? readJsonc(file) : {};
  }

  inspect(key: string, project?: string): SettingsInspection {
    const result: SettingsInspection = {};
    const fromDefaults = lookup(this.defaults, key);
    if (fromDefaults !== undefined) result.defaultValue = fromDefaults;
    const user = lookup(this.read('user'), key);
    if (user !== undefined) result.globalValue = user;
    const workspace = lookup(this.read('workspace'), key);
    if (workspace !== undefined) result.workspaceValue = workspace;
    if (project) {
      const folder = lookup(this.read('project', project), key);
      if (folder !== undefined) result.workspaceFolderValue = folder;
    }
    return result;
  }

  /** The value in effect: project over workspace over user over the default. */
  get(key: string, project?: string): unknown {
    const i = this.inspect(key, project);
    return i.workspaceFolderValue ?? i.workspaceValue ?? i.globalValue ?? i.defaultValue;
  }

  /** Every key under `section` in effect (for the language server's `java` settings). */
  section(section: string, projects: string[] = []): Record<string, unknown> {
    const merged: Record<string, unknown> = {};
    const take = (settings: Record<string, unknown>) => {
      for (const [key, value] of Object.entries(settings)) {
        if (key === section && value && typeof value === 'object') {
          for (const [k, v] of Object.entries(value as Record<string, unknown>))
            merged[`${section}.${k}`] = v;
        } else if (key.startsWith(`${section}.`)) merged[key] = value;
      }
    };
    take(this.defaults);
    take(this.read('user'));
    take(this.read('workspace'));
    for (const project of projects) take(this.read('project', project));
    return merged;
  }

  /** Writes (or, with `undefined`, removes) a key. */
  set(scope: SettingsScope, key: string, value: unknown, project?: string): void {
    const file = this.file(scope, project);
    if (!file) throw new Error(`No ${scope} settings file to write ${key} to`);
    const settings = readJsonc(file);
    if (value === undefined) delete settings[key];
    else settings[key] = value;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(settings, null, 4)}\n`);
    fs.renameSync(tmp, file);
  }
}

/** Turns `{ "a.b": 1, "a.c": 2 }` into `{ a: { b: 1, c: 2 } }` (what language servers expect). */
export function nest(flat: Record<string, unknown>): Record<string, unknown> {
  const root: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(flat)) {
    const parts = key.split('.');
    let node = root;
    for (const part of parts.slice(0, -1)) {
      const child = node[part];
      if (!child || typeof child !== 'object' || Array.isArray(child)) node[part] = {};
      node = node[part] as Record<string, unknown>;
    }
    node[parts[parts.length - 1] ?? key] = value;
  }
  return root;
}
