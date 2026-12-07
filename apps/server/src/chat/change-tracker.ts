import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ChatChange, ChatHunk } from '@jarvis/shared';
import { AppError } from '../errors/app-error.js';
import { parseDiff } from '../git/parse.js';
import { runGit } from '../git/runner.js';

/** Bigger than this, a file is kept or undone as a whole. */
const MAX_TEXT = 2 * 1024 * 1024;
/** Folders not searched for repositories inside the folder. */
const SKIP = new Set(['node_modules', '.git']);

/** One git working tree to snapshot: the folder itself, or a repository inside it. */
interface Unit {
  root: string;
  /** For a folder without Git: a git directory of our own, so nothing is written to it. */
  shadow: string | null;
  index: string;
  /** Repositories inside this one, snapshotted on their own. */
  exclude: string[];
}

const isGit = (dir: string) => fs.existsSync(path.join(dir, '.git'));

function nestedRepos(root: string, depth = 3): string[] {
  const found: string[] = [];
  const visit = (dir: string, level: number) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (!e.isDirectory() || SKIP.has(e.name) || e.name.startsWith('.')) continue;
      const sub = path.join(dir, e.name);
      if (isGit(sub)) found.push(sub);
      else if (level < depth) visit(sub, level + 1);
    }
  };
  visit(root, 1);
  return found;
}

function readBytes(file: string): Buffer | null {
  try {
    return fs.statSync(file).isFile() ? fs.readFileSync(file) : null;
  } catch {
    return null;
  }
}

const isBinary = (b: Buffer | null) => !!b && (b.length > MAX_TEXT || b.includes(0));

/** Lines with their own line ending, as git counts them. */
const linesOf = (text: string) => (text === '' ? [] : text.split(/(?<=\n)/));

/** Where a hunk's lines start in a line array (0 lines: insert after `start`). */
const at = (start: number, count: number) => (count === 0 ? start : start - 1);

function hunkId(h: Omit<ChatHunk, 'id'>): string {
  return createHash('sha1')
    .update(JSON.stringify([h.oldStart, h.oldLines, h.removed, h.added]))
    .digest('hex')
    .slice(0, 16);
}

/** The changes between two texts, one hunk per change (no context lines). */
export async function hunksOf(before: string, after: string): Promise<ChatHunk[]> {
  if (before === after) return [];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stark-chat-'));
  try {
    fs.writeFileSync(path.join(dir, 'a'), before);
    fs.writeFileSync(path.join(dir, 'b'), after);
    const r = await runGit(
      ['diff', '--no-index', '--no-color', '-U0', '--no-ext-diff', '--', 'a', 'b'],
      { cwd: dir, okCodes: [0, 1], maxOutputBytes: 16 * 1024 * 1024 },
    );
    const file = parseDiff(r.stdout)[0];
    return (file?.hunks ?? []).map((h) => {
      const base = {
        oldStart: h.oldStart,
        oldLines: h.oldLines,
        newStart: h.newStart,
        newLines: h.newLines,
        removed: h.lines.filter((l) => l.type === 'del').map((l) => l.content),
        added: h.lines.filter((l) => l.type === 'add').map((l) => l.content),
      };
      return { id: hunkId(base), ...base };
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** `before` with one change from `after` taken over (Keep). */
export function keepHunk(before: string, after: string, h: ChatHunk): string {
  const b = linesOf(before);
  const a = linesOf(after);
  b.splice(
    at(h.oldStart, h.oldLines),
    h.oldLines,
    ...a.slice(at(h.newStart, h.newLines), at(h.newStart, h.newLines) + h.newLines),
  );
  return b.join('');
}

/** `after` with one change put back as it was in `before` (Undo). */
export function undoHunk(before: string, after: string, h: ChatHunk): string {
  const b = linesOf(before);
  const a = linesOf(after);
  a.splice(
    at(h.newStart, h.newLines),
    h.newLines,
    ...b.slice(at(h.oldStart, h.oldLines), at(h.oldStart, h.oldLines) + h.oldLines),
  );
  return a.join('');
}

interface Tracked {
  abs: string;
  /** The file before the agent changed it; null when the agent created it. */
  baseline: Buffer | null;
}

export interface ChangeTrackerOptions {
  /** This conversation's own folder for the temporary indexes and shadow git directories. */
  dir: string;
  /** Moves a file to the Trash (undoing a file the agent created). */
  trash: (file: string) => void;
}

/**
 * What the agent changed, file by file and change by change, until each change is kept
 * or undone. A snapshot of the folder is taken before each turn and after the agent
 * writes, with `git add -A` into a temporary index (the repository's own index, branch
 * and history are never touched; a folder without Git gets a git directory of its own
 * in the data folder). Repositories inside the folder are snapshotted on their own.
 */
export class ChangeTracker {
  private units: Unit[] = [];
  private trees = new Map<string, string>();
  private readonly tracked = new Map<string, Tracked>();
  private chain: Promise<unknown> = Promise.resolve();

  constructor(
    readonly cwd: string,
    private readonly options: ChangeTrackerOptions,
  ) {}

  /** Runs one thing at a time: snapshots, keeps and undoes never overlap. */
  private serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.chain.then(work, work);
    this.chain = next.catch(() => undefined);
    return next;
  }

  private unitsNow(): Unit[] {
    const roots = [this.cwd, ...nestedRepos(this.cwd)];
    return roots.map((root, i) => {
      const id = createHash('sha1').update(root).digest('hex').slice(0, 12);
      const inside = roots.filter((r, j) => j > i && r.startsWith(`${root}${path.sep}`));
      const git = isGit(root);
      return {
        root,
        shadow: git ? null : path.join(this.options.dir, `${id}.git`),
        index: path.join(this.options.dir, `${id}.index`),
        exclude: inside.map((r) => path.relative(root, r).split(path.sep).join('/')),
      };
    });
  }

  private git(unit: Unit, args: string[], okCodes: number[] = [0]) {
    const prefix = unit.shadow ? ['--git-dir', unit.shadow, '--work-tree', unit.root] : [];
    return runGit([...prefix, ...args], {
      cwd: unit.root,
      env: { GIT_INDEX_FILE: unit.index, GIT_OPTIONAL_LOCKS: '0' },
      okCodes,
      timeoutMs: 120_000,
    });
  }

  private async treeOf(unit: Unit): Promise<string> {
    fs.mkdirSync(this.options.dir, { recursive: true });
    if (unit.shadow && !fs.existsSync(unit.shadow)) {
      await runGit(['init', '-q', '--bare', unit.shadow], { cwd: this.options.dir });
    }
    if (!unit.shadow && !fs.existsSync(unit.index)) {
      // Start from the repository's index: its stat data saves hashing every file again.
      const real = (
        await runGit(['rev-parse', '--path-format=absolute', '--git-path', 'index'], {
          cwd: unit.root,
        })
      ).stdout.trim();
      if (fs.existsSync(real)) fs.copyFileSync(real, unit.index);
    }
    const excludes = unit.exclude.map((e) => `:(exclude)${e}`);
    await this.git(unit, ['add', '-A', '--ignore-errors', '--', '.', ...excludes], [0, 1]);
    return (await this.git(unit, ['write-tree'])).stdout.trim();
  }

  private async snapshot(): Promise<Map<string, string>> {
    const trees = new Map<string, string>();
    for (const unit of this.units) trees.set(unit.root, await this.treeOf(unit));
    return trees;
  }

  private blobAt(unit: Unit, tree: string, rel: string): Promise<Buffer | null> {
    const prefix = unit.shadow ? ['--git-dir', unit.shadow] : [];
    return new Promise((resolve) => {
      execFile(
        'git',
        [...prefix, 'cat-file', 'blob', `${tree}:${rel}`],
        { cwd: unit.root, encoding: 'buffer', maxBuffer: 256 * 1024 * 1024 },
        (error, stdout) => resolve(error ? null : stdout),
      );
    });
  }

  /** Before a turn: what the folder looks like now. */
  begin(): Promise<void> {
    return this.serial(async () => {
      this.units = this.unitsNow();
      this.trees = await this.snapshot();
    });
  }

  /** After the agent wrote: notes each file it changed since the last snapshot. */
  capture(): Promise<void> {
    return this.serial(async () => {
      if (this.units.length === 0) return;
      const next = await this.snapshot();
      for (const unit of this.units) {
        const before = this.trees.get(unit.root);
        const after = next.get(unit.root);
        if (!before || !after || before === after) continue;
        const prefix = unit.shadow ? ['--git-dir', unit.shadow] : [];
        const r = await runGit(
          [...prefix, 'diff-tree', '-r', '-z', '--no-renames', '--name-status', before, after],
          { cwd: unit.root },
        );
        const parts = r.stdout.split('\0').filter(Boolean);
        for (let i = 0; i + 1 < parts.length; i += 2) {
          const status = parts[i]!;
          const rel = parts[i + 1]!;
          // A gitlink: a repository inside, followed on its own.
          if (status.startsWith('T')) continue;
          const abs = path.join(unit.root, rel);
          const key = path.relative(this.cwd, abs).split(path.sep).join('/');
          if (this.tracked.has(key)) continue;
          const baseline = status === 'A' ? null : await this.blobAt(unit, before, rel);
          this.tracked.set(key, { abs, baseline });
        }
      }
      this.trees = next;
    });
  }

  private async changeOf(key: string, t: Tracked): Promise<ChatChange | null> {
    const now = readBytes(t.abs);
    if ((now === null && t.baseline === null) || (now && t.baseline && now.equals(t.baseline))) {
      this.tracked.delete(key);
      return null;
    }
    const status = t.baseline === null ? 'added' : now === null ? 'deleted' : 'modified';
    const binary = isBinary(now) || isBinary(t.baseline);
    const hunks = binary
      ? []
      : await hunksOf(t.baseline?.toString('utf8') ?? '', now?.toString('utf8') ?? '');
    return { path: key, absPath: t.abs, status, binary, hunks };
  }

  /** Every change still waiting, file by file. */
  changes(): Promise<ChatChange[]> {
    return this.serial(async () => {
      const out: ChatChange[] = [];
      for (const [key, t] of [...this.tracked]) {
        const change = await this.changeOf(key, t);
        if (change) out.push(change);
      }
      return out.sort((a, b) => a.path.localeCompare(b.path));
    });
  }

  /** Keeps or undoes one change, one file (`hunk` null) or everything (`file` null). */
  resolve(action: 'keep' | 'undo', file: string | null, hunk: string | null): Promise<void> {
    return this.serial(async () => {
      const keys = file === null ? [...this.tracked.keys()] : [file];
      for (const key of keys) {
        const t = this.tracked.get(key);
        if (!t) throw new AppError('NOT_FOUND', `${key} has no change to review`);
        const now = readBytes(t.abs);
        if (hunk === null || isBinary(now) || isBinary(t.baseline)) {
          if (action === 'keep') this.tracked.delete(key);
          else this.restore(t);
          this.tracked.delete(key);
          continue;
        }
        const before = t.baseline?.toString('utf8') ?? '';
        const after = now?.toString('utf8') ?? '';
        const h = (await hunksOf(before, after)).find((x) => x.id === hunk);
        if (!h) {
          throw new AppError(
            'CONFLICT',
            `That change in ${key} is no longer there (the file changed since).`,
          );
        }
        if (action === 'keep') {
          t.baseline = Buffer.from(keepHunk(before, after, h), 'utf8');
        } else {
          const text = undoHunk(before, after, h);
          // Undoing the last change of a file the agent created takes the file away.
          if (t.baseline === null && text === '') this.restore(t);
          else fs.writeFileSync(t.abs, text);
        }
        const left = readBytes(t.abs);
        if ((left === null && t.baseline === null) || (left && t.baseline?.equals(left))) {
          this.tracked.delete(key);
        }
      }
    });
  }

  /** Puts a file back as it was before the agent: a created file goes to the Trash. */
  private restore(t: Tracked) {
    if (t.baseline === null) {
      if (fs.existsSync(t.abs)) this.options.trash(t.abs);
      return;
    }
    fs.mkdirSync(path.dirname(t.abs), { recursive: true });
    fs.writeFileSync(t.abs, t.baseline);
  }

  /** Forgets the temporary indexes and shadow git directories (never the folder's files). */
  dispose() {
    fs.rmSync(this.options.dir, { recursive: true, force: true });
  }
}
