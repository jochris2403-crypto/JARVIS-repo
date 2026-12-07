import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mentions, moveToTrash, within, ZohoUninstaller, type UninstallDeps } from './uninstall.js';

let home: string;
let trash: string;
let repos: { id: string; name: string; path: string; available: boolean }[];
let breakpoints: Set<string>;
let procs: { pid: number; command: string }[];
let killed: number[];
let forgotten: string[];

function project(dir: string, conf: Record<string, unknown>) {
  fs.mkdirSync(path.join(dir, '.zcode'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.zcode', 'zohoprojectconf.json'), JSON.stringify(conf));
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'src', 'A.java'), 'class A {}');
}

function deployment(dir: string) {
  fs.mkdirSync(path.join(dir, 'AdventNet', 'Sas'), { recursive: true });
}

function uninstaller(extra: Partial<UninstallDeps> = {}) {
  return new ZohoUninstaller({
    home,
    roots: () => [path.join(home, 'ws')],
    repos: () => repos,
    removeRepo: (id) => {
      repos = repos.filter((r) => r.id !== id);
    },
    forgetProject: (p) => forgotten.push(p),
    breakpointFiles: () => [...breakpoints],
    removeBreakpoints: (files) => files.forEach((f) => breakpoints.delete(f)),
    protectedPaths: () => [path.join(home, '.jarvis')],
    javaDir: path.join(home, '.jarvis', 'jdtls'),
    processes: async () => procs,
    kill: (pid) => {
      killed.push(pid);
      procs = procs.filter((p) => p.pid !== pid);
    },
    alive: (pid) => procs.some((p) => p.pid === pid),
    trash: (target) => moveToTrash(target, trash),
    sourceWarning: async () => null,
    changed: () => {},
    ...extra,
  });
}

beforeEach(() => {
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'stark-uninstall-')));
  trash = path.join(home, '.Trash');
  const ws = path.join(home, 'ws');
  project(path.join(ws, 'Contacts'), {
    'ZIDE.DEPLOY_PATH': path.join(ws, 'deployment', 'Contacts'),
    'ZIDE.REPO_NAME': 'Contacts',
    'ZIDE.SCHEMA_NAME': 'jbossdb',
  });
  project(path.join(ws, 'Mail'), {
    'ZIDE.DEPLOY_PATH': path.join(ws, 'deployment', 'Mail'),
    'ZIDE.REPO_NAME': 'Mail',
    'ZIDE.SCHEMA_NAME': 'jbossdb',
  });
  deployment(path.join(ws, 'deployment', 'Contacts'));
  deployment(path.join(ws, 'deployment', 'Mail'));
  deployment(path.join(ws, 'deployment', 'Old'));
  fs.mkdirSync(path.join(ws, 'deployment', 'notes'), { recursive: true });
  const meta = path.join(home, '.extensions', 'zoho-services');
  for (const d of ['Contacts', 'Mail', 'ROOT'])
    fs.mkdirSync(path.join(meta, d), { recursive: true });
  fs.writeFileSync(path.join(meta, 'zoho-services-global-config.properties'), 'X=1');
  fs.mkdirSync(path.join(home, '.jarvis', 'jdtls'), { recursive: true });
  fs.writeFileSync(path.join(home, '.jarvis', 'jdtls', 'java_pid1.hprof'), 'x');
  repos = [
    { id: 'r1', name: 'Contacts', path: path.join(ws, 'Contacts'), available: true },
    { id: 'r2', name: 'Mail', path: path.join(ws, 'Mail'), available: true },
    { id: 'r3', name: 'Gone', path: path.join(home, 'gone'), available: false },
  ];
  breakpoints = new Set([
    path.join(ws, 'Contacts', 'src', 'A.java'),
    path.join(ws, 'Mail', 'src', 'A.java'),
    path.join(ws, 'Mail', 'src', 'Deleted.java'),
  ]);
  procs = [
    {
      pid: 4242,
      command: `java -Dcatalina.base=${path.join(ws, 'deployment', 'Contacts', 'AdventNet', 'Sas')} Bootstrap`,
    },
    // A longer name that only starts like the deployment: not its process.
    { pid: 5151, command: `java -Dhome=${path.join(ws, 'deployment', 'Contacts2')} X` },
    { pid: 3306, command: '/usr/local/mysql/bin/mysqld --port=3306' },
  ];
  killed = [];
  forgotten = [];
});

afterEach(() => {
  fs.rmSync(home, { recursive: true, force: true });
});

describe('helpers', () => {
  it('within and mentions compare whole path segments', () => {
    expect(within('/a/b/c', '/a/b')).toBe(true);
    expect(within('/a/bc', '/a/b')).toBe(false);
    expect(mentions('x -D=/a/b/c y', '/a/b')).toBe(true);
    expect(mentions('x /a/b2 y', '/a/b')).toBe(false);
    expect(mentions('x "/a/b" y', '/a/b')).toBe(true);
  });

  it('moveToTrash never overwrites what is already in the Trash', () => {
    const a = path.join(home, 'a');
    fs.mkdirSync(a);
    const first = moveToTrash(a, trash);
    fs.mkdirSync(a);
    const second = moveToTrash(a, trash);
    expect(first).not.toBe(second);
    expect(fs.existsSync(first) && fs.existsSync(second)).toBe(true);
  });
});

describe('uninstall plan', () => {
  it('lists the deployment, its process, extension data and STARK records; source unchecked', async () => {
    const plan = await uninstaller().plan(path.join(home, 'ws', 'Contacts'));
    const ids = plan.items.map((i) => i.id);
    expect(ids).toContain('process:4242');
    expect(ids).not.toContain('process:5151');
    expect(ids).not.toContain('process:3306');
    expect(ids).toContain(`path:deployment:${path.join(home, 'ws', 'deployment', 'Contacts')}`);
    expect(ids).toContain(
      `path:extensionData:${path.join(home, '.extensions', 'zoho-services', 'Contacts')}`,
    );
    expect(ids).toContain(`registry:${path.join(home, 'ws', 'Contacts')}`);
    expect(ids).toContain(`breakpoints:${path.join(home, 'ws', 'Contacts')}`);
    const source = plan.items.find((i) => i.kind === 'source');
    expect(source?.checked).toBe(false);
    expect(plan.kept.join(' ')).toMatch(/jbossdb.*other projects use the same name/);
  });

  it('keeps a deployment another project also uses', async () => {
    fs.writeFileSync(
      path.join(home, 'ws', 'Mail', '.zcode', 'zohoprojectconf.json'),
      JSON.stringify({ 'ZIDE.DEPLOY_PATH': path.join(home, 'ws', 'deployment', 'Contacts') }),
    );
    const plan = await uninstaller().plan(path.join(home, 'ws', 'Contacts'));
    expect(plan.items.some((i) => i.kind === 'deployment')).toBe(false);
    expect(plan.kept.join(' ')).toMatch(/also used by Mail/);
  });

  it('refuses a deployment path that holds the home folder or STARK data', async () => {
    fs.writeFileSync(
      path.join(home, 'ws', 'Contacts', '.zcode', 'zohoprojectconf.json'),
      JSON.stringify({ 'ZIDE.DEPLOY_PATH': home }),
    );
    const plan = await uninstaller().plan(path.join(home, 'ws', 'Contacts'));
    expect(plan.items.some((i) => i.kind === 'deployment')).toBe(false);
  });

  it('ignores a repository name that is not a plain folder name', async () => {
    fs.writeFileSync(
      path.join(home, 'ws', 'Contacts', '.zcode', 'zohoprojectconf.json'),
      JSON.stringify({ 'ZIDE.REPO_NAME': '../..' }),
    );
    const plan = await uninstaller().plan(path.join(home, 'ws', 'Contacts'));
    expect(plan.items.some((i) => i.kind === 'extensionData')).toBe(false);
  });

  it('rejects folders that are not Zoho projects', async () => {
    await expect(uninstaller().plan(path.join(home, 'ws'))).rejects.toThrow(/not a Zoho project/);
  });
});

describe('uninstall', () => {
  it('stops the process, trashes what was chosen, forgets the project; others stay', async () => {
    const u = uninstaller();
    const dir = path.join(home, 'ws', 'Contacts');
    const plan = await u.plan(dir);
    const chosen = plan.items.filter((i) => i.checked).map((i) => i.id);
    // Ids the plan does not contain are ignored.
    const result = await u.uninstall(dir, [...chosen, `path:source:${home}`]);
    expect(result.failed).toEqual([]);
    expect(killed).toEqual([4242]);
    expect(fs.existsSync(path.join(home, 'ws', 'deployment', 'Contacts'))).toBe(false);
    expect(fs.existsSync(path.join(trash, 'Contacts'))).toBe(true);
    expect(fs.existsSync(path.join(home, '.extensions', 'zoho-services', 'Contacts'))).toBe(false);
    expect(repos.map((r) => r.id)).toEqual(['r2', 'r3']);
    expect(forgotten).toEqual([dir]);
    expect([...breakpoints].some((b) => b.startsWith(dir))).toBe(false);
    // Unchosen: the source stays; so does everything of the other project.
    expect(fs.existsSync(dir)).toBe(true);
    expect(fs.existsSync(path.join(home, 'ws', 'deployment', 'Mail'))).toBe(true);
    expect(fs.existsSync(home)).toBe(true);
  });

  it('moves the source folder too when chosen', async () => {
    const u = uninstaller();
    const dir = path.join(home, 'ws', 'Contacts');
    await u.uninstall(dir, [`path:source:${dir}`]);
    expect(fs.existsSync(dir)).toBe(false);
  });
});

describe('leftovers', () => {
  it('finds what no project uses, all unchecked, and cleans only what was chosen', async () => {
    const u = uninstaller();
    const items = await u.leftovers();
    const labels = items.map((i) => i.label);
    expect(labels).toContain('Zoho Services data for ROOT');
    expect(labels).toContain('Deployment Old');
    expect(labels).not.toContain('Deployment notes');
    expect(labels).not.toContain('Deployment Mail');
    expect(labels).toContain('Repository entry Gone');
    expect(labels).toContain('Breakpoints in 1 deleted file');
    expect(labels.some((l) => l.startsWith('Java heap dump'))).toBe(true);
    expect(items.every((i) => !i.checked)).toBe(true);

    const pick = items.filter((i) => i.label === 'Deployment Old' || i.kind === 'breakpoints');
    const result = await u.clean(pick.map((i) => i.id));
    expect(result.failed).toEqual([]);
    expect(fs.existsSync(path.join(home, 'ws', 'deployment', 'Old'))).toBe(false);
    expect(fs.existsSync(path.join(home, '.extensions', 'zoho-services', 'ROOT'))).toBe(true);
    expect(breakpoints.has(path.join(home, 'ws', 'Mail', 'src', 'Deleted.java'))).toBe(false);
    expect(breakpoints.has(path.join(home, 'ws', 'Mail', 'src', 'A.java'))).toBe(true);
  });
});
