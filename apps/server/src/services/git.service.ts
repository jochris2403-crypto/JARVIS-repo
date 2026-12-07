import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  GitActionResult,
  GitBranchCreateInput,
  GitBranchDeleteInput,
  GitBranchRenameInput,
  GitCheckoutInput,
  GitCherryPickInput,
  GitCloneInput,
  GitCommitDetail,
  GitCommitInput,
  GitConfigIdentity,
  GitConflictVersions,
  GitDiff,
  GitDiffQuery,
  GitFetchInput,
  GitFileContent,
  GitFileDeleteInput,
  GitFileList,
  GitFileRenameInput,
  GitFileSaveResult,
  GitFileWriteInput,
  GitIdentityInput,
  GitBrowseResult,
  GitInfo,
  GitJob,
  GitLog,
  GitLogQuery,
  GitMergeInput,
  GitOperation,
  GitOperationControlInput,
  GitPatchInput,
  GitPathsInput,
  GitPullInput,
  GitPushInput,
  GitRebaseInput,
  GitRefs,
  GitRemote,
  GitRemoteInput,
  GitRemoteUpdateInput,
  GitRepo,
  GitRepoAddInput,
  GitResetInput,
  GitResolveInput,
  GitRevertInput,
  GitSearchQuery,
  GitSearchResult,
  GitSimpleRebaseInput,
  GitStash,
  GitStashApplyInput,
  GitStashBranchInput,
  GitStashPushInput,
  GitStatus,
  GitTagCreateInput,
  GitUpstreamInput,
  GitWorktree,
  GitWorktreeAddInput,
  GitWorktreeLockInput,
  GitWorktreeRemoveInput,
} from '@jarvis/shared';
import { AppError } from '../errors/app-error.js';
import { GitJobs } from '../git/jobs.js';
import {
  LOG_FORMAT,
  parseChangedFiles,
  parseDiff,
  parseLog,
  parseRefs,
  parseRemotes,
  parseStashes,
  parseStatus,
  parseWorktrees,
  REF_FORMAT,
  STASH_FORMAT,
} from '../git/parse.js';
import { gitFailure, RepoLocks, runGit, type GitRunOptions } from '../git/runner.js';
import type { RepoStore, StoredRepo } from '../storage/repo-store.js';

const NETWORK_TIMEOUT_MS = 15 * 60_000;
const MAX_DIFF_BYTES = 8 * 1024 * 1024;
const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_RAW_BYTES = 50 * 1024 * 1024;
/** Quick-open lists at most this many files. */
const MAX_LIST_FILES = 50_000;
/** Search stops after this many matching lines, and this many per file. */
const MAX_SEARCH_MATCHES = 2_000;
const MAX_SEARCH_PER_FILE = 200;
const MAX_SEARCH_LINE = 400;
const REBASE_DIR = 'stark-rebase';

/** Where a request runs: the repository's main working tree or one of its worktrees. */
export interface GitContext {
  repo: StoredRepo;
  cwd: string;
  /** False for a plain folder: git commands are refused, files still work. */
  git: boolean;
}

/** Whether `dir` is the top of a Git working tree (`.git` is a folder, or a file in a worktree). */
export function isGitFolder(dir: string): boolean {
  return fs.existsSync(path.join(dir, '.git'));
}

/** Folders listed at most by one browse. */
const BROWSE_MAX = 2000;

/** Folders never listed when walking a plain folder. */
const WALK_SKIP = new Set(['.git', 'node_modules']);

/** Quotes a value for the POSIX shell git uses to run editors. */
function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function sha1(bytes: Buffer): string {
  return createHash('sha1').update(bytes).digest('hex');
}

function fileHash(full: string): string | null {
  try {
    return sha1(fs.readFileSync(full));
  } catch {
    return null;
  }
}

function isBinary(buffer: Buffer): boolean {
  return buffer.subarray(0, 8000).includes(0);
}

export class GitService {
  readonly jobs = new GitJobs();
  private readonly locks = new RepoLocks();
  private readonly repoListeners = new Set<() => void>();

  /** Calls `listener` whenever a repository is added, renamed or removed. */
  onReposChanged(listener: () => void): () => void {
    this.repoListeners.add(listener);
    return () => this.repoListeners.delete(listener);
  }

  private reposChanged() {
    for (const listener of this.repoListeners) {
      try {
        listener();
      } catch {
        // A listener's failure is its own.
      }
    }
  }

  constructor(
    private readonly store: RepoStore,
    private readonly now: () => Date = () => new Date(),
  ) {}

  // ── Environment ───────────────────────────────────────────────────────────

  async info(): Promise<GitInfo> {
    const home = os.homedir();
    try {
      const { stdout } = await runGit(['--version'], { cwd: home });
      const version = /git version (\S+)/.exec(stdout)?.[1] ?? stdout.trim();
      const read = async (key: string) => {
        const r = await runGit(['config', '--global', '--get', key], {
          cwd: home,
          okCodes: [0, 1],
        });
        return r.stdout.trim() || null;
      };
      const [userName, userEmail] = await Promise.all([read('user.name'), read('user.email')]);
      return { available: true, version, userName, userEmail, homeDir: home };
    } catch (error) {
      if (error instanceof AppError && error.code === 'GIT_UNAVAILABLE') {
        return { available: false, version: null, userName: null, userEmail: null, homeDir: home };
      }
      throw error;
    }
  }

  // ── Repositories ──────────────────────────────────────────────────────────

  listRepos(): GitRepo[] {
    return this.store
      .list()
      .map((r) => this.toRepo(r))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  /**
   * Git repositories inside a folder (two levels down, not into node_modules or other
   * repositories), with the id of each one already in the list. E.D.I.T.H. offers them
   * when the folder itself has no Git, such as a workspace holding cloned projects.
   */
  nestedRepos(repoId: string): { path: string; name: string; repoId: string | null }[] {
    const root = this.store.get(repoId).path;
    const found: { path: string; name: string; repoId: string | null }[] = [];
    const visit = (dir: string, depth: number) => {
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        if (!e.isDirectory() || WALK_SKIP.has(e.name) || e.name.startsWith('.')) continue;
        const sub = path.join(dir, e.name);
        if (isGitFolder(sub)) {
          found.push({ path: sub, name: e.name, repoId: this.store.findByPath(sub)?.id ?? null });
        } else if (depth < 2) visit(sub, depth + 1);
      }
    };
    if (isDirectory(root)) visit(root, 1);
    return found.sort((a, b) => a.path.localeCompare(b.path));
  }

  /**
   * The folders inside one folder (never files or their contents), to pick a project
   * from instead of typing its path. Starts at the home folder.
   */
  browse(dir: string | undefined, hidden = false): GitBrowseResult {
    const home = os.homedir();
    const raw = dir?.trim() ? dir.trim() : home;
    if (!path.isAbsolute(raw)) throw new AppError('BAD_REQUEST', 'Enter an absolute folder path');
    const target = path.resolve(raw);
    if (!isDirectory(target)) throw new AppError('NOT_FOUND', `${target} is not a folder`);
    const parent = path.dirname(target);
    const base = {
      path: target,
      parent: parent === target ? null : parent,
      home,
      git: isGitFolder(target),
    };
    let names: fs.Dirent[];
    try {
      names = fs.readdirSync(target, { withFileTypes: true });
    } catch {
      // macOS keeps Desktop, Documents, Downloads and others from apps it has not allowed.
      return { ...base, unreadable: true, truncated: false, entries: [] };
    }
    const entries: GitBrowseResult['entries'] = [];
    for (const e of names) {
      if (!hidden && e.name.startsWith('.')) continue;
      const sub = path.join(target, e.name);
      // A link counts when it leads to a folder.
      if (!(e.isDirectory() || (e.isSymbolicLink() && isDirectory(sub)))) continue;
      entries.push({ name: e.name, path: sub, git: isGitFolder(sub) });
    }
    entries.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
    return {
      ...base,
      unreadable: false,
      truncated: entries.length > BROWSE_MAX,
      entries: entries.slice(0, BROWSE_MAX),
    };
  }

  private toRepo(repo: StoredRepo): GitRepo {
    return { ...repo, available: isDirectory(repo.path), git: isGitFolder(repo.path) };
  }

  async addRepo(input: GitRepoAddInput): Promise<GitRepo> {
    const target = path.resolve(input.path);
    if (!path.isAbsolute(input.path.trim())) {
      throw new AppError('BAD_REQUEST', 'Enter an absolute folder path');
    }
    if (!isDirectory(target)) {
      if (!input.init && !input.create) throw new AppError('NOT_FOUND', `No folder at ${target}`);
      fs.mkdirSync(target, { recursive: true });
    }
    let top: string;
    if (input.init) {
      // E.D.I.T.H.'s "New repository": the folder itself becomes a repository.
      if (!isGitFolder(target)) await runGit(['init'], { cwd: target });
      const found = await this.topLevel(target);
      if (!found) throw new AppError('GIT_FAILED', 'git init did not create a repository');
      top = found;
    } else if (isGitFolder(target)) {
      top = (await this.topLevel(target)) ?? fs.realpathSync(target);
    } else {
      // A folder inside a repository opens that repository; anything else opens as a plain
      // folder. Never `git init` here: a workspace of projects is not itself a repository.
      const found = await this.topLevel(target).catch(() => null);
      // A repository at or above the home folder (dotfiles) does not swallow its folders.
      const home = safeRealpath(os.homedir()) ?? os.homedir();
      const inside = found && !(home === found || home.startsWith(found + path.sep)) ? found : null;
      top = inside && !input.create ? inside : fs.realpathSync(target);
    }
    const existing = this.store.findByPath(top);
    if (existing) {
      throw new AppError('CONFLICT', `${existing.name} is already in the list`, {
        details: { id: existing.id },
      });
    }
    const added = this.toRepo(this.store.add(input.name ?? path.basename(top), top));
    this.reposChanged();
    return added;
  }

  /** The working tree's top level, or null when `dir` is not inside a repository. */
  private async topLevel(dir: string): Promise<string | null> {
    try {
      const { stdout } = await runGit(['rev-parse', '--show-toplevel'], { cwd: dir });
      const top = stdout.trim();
      return top ? fs.realpathSync(top) : null;
    } catch (error) {
      if (error instanceof AppError && error.code === 'GIT_FAILED') {
        if (/dubious ownership/i.test(error.message)) throw error;
        return null;
      }
      throw error;
    }
  }

  renameRepo(id: string, name: string): GitRepo {
    const renamed = this.toRepo(this.store.update(id, { name }));
    this.reposChanged();
    return renamed;
  }

  removeRepo(id: string): void {
    this.store.remove(id);
    this.reposChanged();
  }

  clone(input: GitCloneInput): GitJob {
    const target = path.resolve(input.path);
    if (!path.isAbsolute(input.path.trim())) {
      throw new AppError('BAD_REQUEST', 'Enter an absolute folder path');
    }
    if (fs.existsSync(target) && fs.readdirSync(target).length > 0) {
      throw new AppError('CONFLICT', `${target} already exists and is not empty`);
    }
    const parent = path.dirname(target);
    const args = ['clone', '--progress'];
    if (input.branch) args.push('--branch', input.branch);
    if (input.depth) args.push('--depth', String(input.depth));
    args.push('--', input.url, target);
    return this.jobs.start(
      { kind: 'clone', title: `git clone ${input.url}`, repoId: null },
      async ({ signal, write }) => {
        fs.mkdirSync(parent, { recursive: true });
        write(`Cloning into ${target}…\n`);
        await runGit(args, {
          cwd: parent,
          signal,
          timeoutMs: NETWORK_TIMEOUT_MS,
          onStderr: write,
        });
        const repo = await this.addRepo({ path: target, name: input.name, init: false });
        return { repo };
      },
    );
  }

  /** Resolves a request's repository and working tree. */
  async context(repoId: string, worktree?: string): Promise<GitContext> {
    const repo = this.store.get(repoId);
    if (!fs.existsSync(repo.path)) {
      throw new AppError('NOT_FOUND', `The folder ${repo.path} no longer exists`);
    }
    const git = isGitFolder(repo.path);
    if (!worktree || path.resolve(worktree) === repo.path) return { repo, cwd: repo.path, git };
    const worktrees = await this.worktrees({ repo, cwd: repo.path, git });
    const wanted = path.resolve(worktree);
    const match = worktrees.find(
      (w) => w.path === wanted || safeRealpath(w.path) === safeRealpath(wanted),
    );
    if (!match) throw new AppError('NOT_FOUND', 'That worktree does not belong to this repository');
    return { repo, cwd: match.path, git };
  }

  private git(ctx: GitContext, args: string[], options: Partial<GitRunOptions> = {}) {
    requireGit(ctx);
    return runGit(args, { cwd: ctx.cwd, ...options });
  }

  /** Runs a command that changes the repository, one at a time per repository. */
  private write<T>(ctx: GitContext, task: () => Promise<T>): Promise<T> {
    return this.locks.run(ctx.repo.path, task);
  }

  // ── Status ────────────────────────────────────────────────────────────────

  async status(ctx: GitContext): Promise<GitStatus> {
    if (!ctx.git) return plainStatus(ctx.cwd);
    const [st, dirs] = await Promise.all([
      this.git(
        ctx,
        ['status', '--porcelain=v2', '-z', '--branch', '--show-stash', '--untracked-files=all'],
        {
          env: { GIT_OPTIONAL_LOCKS: '0' },
        },
      ),
      this.git(ctx, ['rev-parse', '--show-toplevel', '--absolute-git-dir', '--git-common-dir']),
    ]);
    const parsed = parseStatus(st.stdout);
    const [top = ctx.cwd, gitDir = '', commonRaw = ''] = dirs.stdout
      .split('\n')
      .map((l) => l.trim());
    const commonDir = path.resolve(ctx.cwd, commonRaw);
    const has = (name: string) => fs.existsSync(path.join(gitDir, name));
    const read = (name: string) => {
      try {
        return fs.readFileSync(path.join(gitDir, name), 'utf8').trim();
      } catch {
        return null;
      }
    };

    let operation: GitOperation | null = null;
    let rebase: GitStatus['rebase'] = null;
    if (has('rebase-merge') || has('rebase-apply')) {
      operation = 'rebase';
      const dir = has('rebase-merge') ? 'rebase-merge' : 'rebase-apply';
      const step = Number(read(`${dir}/${dir === 'rebase-merge' ? 'msgnum' : 'next'}`) ?? 0);
      const total = Number(read(`${dir}/${dir === 'rebase-merge' ? 'end' : 'last'}`) ?? 0);
      const stoppedAt = read(`${dir}/stopped-sha`);
      let stoppedSubject: string | null = null;
      if (stoppedAt) {
        const r = await this.git(ctx, ['log', '-1', '--format=%s', stoppedAt], {
          okCodes: [0, 128],
        });
        stoppedSubject = r.code === 0 ? r.stdout.trim() : null;
      }
      rebase = {
        step,
        total,
        headName: read(`${dir}/head-name`)?.replace(/^refs\/heads\//, '') ?? null,
        onto: read(`${dir}/onto`),
        stoppedAt,
        stoppedSubject,
      };
    } else if (has('MERGE_HEAD')) operation = 'merge';
    else if (has('CHERRY_PICK_HEAD')) operation = 'cherry-pick';
    else if (has('REVERT_HEAD')) operation = 'revert';
    else if (has('BISECT_LOG')) operation = 'bisect';

    if (operation !== 'rebase') this.cleanRebaseFiles(gitDir);
    this.touch(ctx.repo);

    return {
      root: top,
      branch: parsed.branch,
      head: parsed.head,
      upstream: parsed.upstream,
      ahead: parsed.ahead,
      behind: parsed.behind,
      entries: parsed.entries,
      operation,
      rebase,
      pickHead: read('CHERRY_PICK_HEAD') ?? read('REVERT_HEAD'),
      mergeHead: read('MERGE_HEAD'),
      pendingMessage: operation && operation !== 'bisect' ? read('MERGE_MSG') : null,
      stashCount: parsed.stashCount,
      isLinkedWorktree: path.resolve(gitDir) !== commonDir,
    };
  }

  private touch(repo: StoredRepo): void {
    const last = repo.lastOpenedAt ? Date.parse(repo.lastOpenedAt) : 0;
    if (this.now().getTime() - last > 60_000) {
      this.store.update(repo.id, { lastOpenedAt: this.now().toISOString() });
    }
  }

  private cleanRebaseFiles(gitDir: string): void {
    if (!gitDir) return;
    fs.rmSync(path.join(gitDir, REBASE_DIR), { recursive: true, force: true });
  }

  /**
   * Runs a command that may stop for the user (merge, cherry-pick, rebase,
   * stash apply). A stop is a result, not an error.
   */
  private async mayStop(
    ctx: GitContext,
    args: string[],
    options: Partial<GitRunOptions> = {},
  ): Promise<GitActionResult> {
    const result = await this.git(ctx, args, { ...options, okCodes: [0, 1] });
    const status = await this.status(ctx);
    // A rebase that pauses at an `edit` step exits 0, so the state decides, not the exit code.
    const stopped =
      (status.operation !== null && status.operation !== 'bisect') ||
      status.entries.some((e) => e.kind === 'conflict');
    const output = result.stdout + result.stderr;
    if (result.code === 0 || stopped) return { output, stopped, status };
    throw gitFailure(args, result.stderr || result.stdout, result.code);
  }

  private async done(ctx: GitContext, output = ''): Promise<GitActionResult> {
    return { output, stopped: false, status: await this.status(ctx) };
  }

  // ── Index ─────────────────────────────────────────────────────────────────

  stage(ctx: GitContext, input: GitPathsInput): Promise<GitActionResult> {
    return this.write(ctx, async () => {
      const paths = input.paths ?? [];
      if (input.all) await this.git(ctx, ['add', '-A']);
      else if (paths.length) await this.git(ctx, ['add', '-A', '--', ...paths]);
      return this.done(ctx);
    });
  }

  unstage(ctx: GitContext, input: GitPathsInput): Promise<GitActionResult> {
    return this.write(ctx, async () => {
      const paths = input.paths ?? [];
      const hasHead =
        (await this.git(ctx, ['rev-parse', '--verify', '-q', 'HEAD'], { okCodes: [0, 1] })).code ===
        0;
      if (!input.all && !paths.length) return this.done(ctx);
      if (hasHead) {
        await this.git(ctx, input.all ? ['reset', '-q'] : ['reset', '-q', 'HEAD', '--', ...paths]);
      } else {
        await this.git(ctx, ['rm', '--cached', '-r', '-q', '--', ...(input.all ? ['.'] : paths)]);
      }
      return this.done(ctx);
    });
  }

  /** Throws away unstaged changes; untracked files are deleted. */
  discard(ctx: GitContext, input: GitPathsInput): Promise<GitActionResult> {
    return this.write(ctx, async () => {
      const status = await this.status(ctx);
      const wanted = new Set(input.paths ?? []);
      const pick = (e: GitStatus['entries'][number]) => input.all || wanted.has(e.path);
      const untracked = status.entries
        .filter((e) => e.kind === 'untracked' && pick(e))
        .map((e) => e.path);
      const tracked = status.entries
        .filter((e) => e.kind === 'tracked' && e.worktree !== '.' && pick(e))
        .map((e) => e.path);
      if (tracked.length) await this.git(ctx, ['checkout', '--', ...tracked]);
      if (untracked.length) await this.git(ctx, ['clean', '-f', '-d', '-q', '--', ...untracked]);
      return this.done(ctx);
    });
  }

  applyPatch(ctx: GitContext, input: GitPatchInput): Promise<GitActionResult> {
    return this.write(ctx, async () => {
      const args = ['apply', '--recount', '--whitespace=nowarn', '--unidiff-zero'];
      if (input.cached) args.push('--cached');
      if (input.reverse) args.push('-R');
      args.push('-');
      await this.git(ctx, args, {
        input: input.patch.endsWith('\n') ? input.patch : `${input.patch}\n`,
      });
      return this.done(ctx);
    });
  }

  // ── Diffs and files ───────────────────────────────────────────────────────

  async diff(ctx: GitContext, query: GitDiffQuery): Promise<GitDiff> {
    const opts = ['--no-color', '--no-ext-diff', '-M'];
    if (query.ignoreWhitespace === '1') opts.push('--ignore-all-space');
    if (query.context !== undefined) opts.push(`-U${query.context}`);
    const tail = query.path ? ['--', query.path] : [];
    let args: string[];
    let okCodes = [0];
    switch (query.source) {
      case 'unstaged': {
        if (query.path && (await this.isUntracked(ctx, query.path))) {
          args = ['diff', '--no-index', ...opts, '--', '/dev/null', query.path];
          okCodes = [0, 1];
        } else args = ['diff', ...opts, ...tail];
        break;
      }
      case 'staged':
        args = ['diff', '--cached', ...opts, ...tail];
        break;
      case 'worktree':
        args = ['diff', ...opts, 'HEAD', ...tail];
        break;
      case 'commit':
        if (!query.commit) throw new AppError('BAD_REQUEST', 'Choose a commit');
        args = ['show', '--format=', '--diff-merges=first-parent', ...opts, query.commit, ...tail];
        break;
      case 'range':
        if (!query.from || !query.to) throw new AppError('BAD_REQUEST', 'Choose both revisions');
        args =
          query.mergeBase === '1'
            ? ['diff', ...opts, `${query.from}...${query.to}`, ...tail]
            : ['diff', ...opts, query.from, query.to, ...tail];
        break;
    }
    const r = await this.git(ctx, args, { okCodes, maxOutputBytes: MAX_DIFF_BYTES });
    return { files: parseDiff(r.stdout), truncated: r.truncated };
  }

  private async isUntracked(ctx: GitContext, file: string): Promise<boolean> {
    const r = await this.git(ctx, ['ls-files', '--error-unmatch', '--', file], { okCodes: [0, 1] });
    return r.code !== 0 && fs.existsSync(this.resolveInside(ctx, file));
  }

  /** Absolute path of a repository-relative path; refuses anything outside the working tree. */
  private resolveInside(ctx: GitContext, file: string): string {
    const full = path.resolve(ctx.cwd, file);
    const rel = path.relative(ctx.cwd, full);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || rel.split(path.sep)[0] === '.git') {
      throw new AppError('BAD_REQUEST', 'That path is outside the working tree');
    }
    // A symlinked parent could still lead outside; compare real paths of the parent.
    const parent = safeRealpath(path.dirname(full));
    const root = safeRealpath(ctx.cwd);
    if (parent && root && parent !== root && !parent.startsWith(root + path.sep)) {
      throw new AppError('BAD_REQUEST', 'That path is outside the working tree');
    }
    return full;
  }

  readFile(ctx: GitContext, file: string): GitFileContent {
    const full = this.resolveInside(ctx, file);
    this.assertNoEscapingLink(ctx, full);
    let stat: fs.Stats;
    try {
      stat = fs.statSync(full);
    } catch {
      return { path: file, content: null, binary: false, size: 0, hash: null, utf8: true };
    }
    if (!stat.isFile()) throw new AppError('BAD_REQUEST', 'Not a file');
    if (stat.size > MAX_FILE_BYTES) {
      // A large image, video or archive can still be previewed from its bytes (`rawFile`).
      const head = Buffer.alloc(8000);
      const fd = fs.openSync(full, 'r');
      try {
        fs.readSync(fd, head, 0, head.length, 0);
      } finally {
        fs.closeSync(fd);
      }
      if (isBinary(head)) {
        return { path: file, content: null, binary: true, size: stat.size, hash: null, utf8: true };
      }
      throw new AppError('BAD_REQUEST', 'The file is too large to open here (over 5 MB)');
    }
    const buffer = fs.readFileSync(full);
    const binary = isBinary(buffer);
    const text = binary ? null : buffer.toString('utf8');
    return {
      path: file,
      content: text,
      binary,
      size: stat.size,
      hash: sha1(buffer),
      // Invalid UTF-8 decodes lossily; saving that text would change bytes the user never touched.
      utf8: text === null || Buffer.from(text, 'utf8').equals(buffer),
    };
  }

  /**
   * A working-tree file's bytes, for viewers of images, PDFs, audio and video.
   * Up to 50 MB; the route sets the content type from the extension.
   */
  rawFile(ctx: GitContext, file: string): { full: string; size: number } {
    const full = this.resolveInside(ctx, file);
    this.assertNoEscapingLink(ctx, full);
    let stat: fs.Stats;
    try {
      stat = fs.statSync(full);
    } catch {
      throw new AppError('NOT_FOUND', `${file} does not exist`);
    }
    if (!stat.isFile()) throw new AppError('BAD_REQUEST', 'Not a file');
    if (stat.size > MAX_RAW_BYTES) {
      throw new AppError('BAD_REQUEST', 'The file is too large to preview here (over 50 MB)');
    }
    return { full, size: stat.size };
  }

  writeFile(ctx: GitContext, input: GitFileWriteInput): Promise<GitFileSaveResult> {
    return this.write(ctx, async () => {
      const full = this.resolveInside(ctx, input.path);
      this.assertNoEscapingLink(ctx, full);
      if (input.expectedHash !== undefined) {
        const current = fileHash(full);
        if (current !== input.expectedHash) {
          throw new AppError(
            'CONFLICT',
            current === null
              ? `${input.path} was deleted on disk since you opened it`
              : input.expectedHash === null
                ? `${input.path} already exists`
                : `${input.path} changed on disk since you opened it`,
          );
        }
      }
      fs.mkdirSync(path.dirname(full), { recursive: true });
      const bytes = Buffer.from(input.content, 'utf8');
      fs.writeFileSync(full, bytes);
      return { hash: sha1(bytes), size: bytes.length, status: await this.status(ctx) };
    });
  }

  /** A symlink inside the tree may point anywhere; never read or write through one that leaves it. */
  private assertNoEscapingLink(ctx: GitContext, full: string): void {
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(full);
    } catch {
      return;
    }
    if (!stat.isSymbolicLink()) return;
    const target = safeRealpath(full);
    const root = safeRealpath(ctx.cwd);
    if (!target || !root || !(target === root || target.startsWith(root + path.sep))) {
      throw new AppError(
        'BAD_REQUEST',
        'That file is a link to somewhere outside the working tree',
      );
    }
  }

  // ── Files (F.R.I.D.A.Y.) ──────────────────────────────────────────────────

  /** Every non-ignored file: tracked ones still on disk, plus untracked ones. */
  async listFiles(ctx: GitContext): Promise<GitFileList> {
    if (!ctx.git) return this.walkFiles(ctx.cwd);
    const [all, deleted] = await Promise.all([
      this.git(
        ctx,
        ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--deduplicate'],
        {
          env: { GIT_OPTIONAL_LOCKS: '0' },
          maxOutputBytes: 64 * 1024 * 1024,
        },
      ),
      this.git(ctx, ['ls-files', '-z', '--deleted'], { env: { GIT_OPTIONAL_LOCKS: '0' } }),
    ]);
    const gone = new Set(deleted.stdout.split('\0').filter(Boolean));
    const files = [...new Set(all.stdout.split('\0'))].filter((f) => f && !gone.has(f)).sort();
    return {
      files: files.slice(0, MAX_LIST_FILES),
      truncated: all.truncated || files.length > MAX_LIST_FILES,
    };
  }

  /**
   * A plain folder's files: walked on disk (no links followed, `.git` and `node_modules`
   * skipped). A Git repository inside it lists its own files with `git ls-files`, so its
   * `.gitignore` is honoured.
   */
  private async walkFiles(root: string): Promise<GitFileList> {
    const files: string[] = [];
    let truncated = false;
    const nested = async (dir: string, prefix: string) => {
      try {
        const r = await runGit(
          ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--deduplicate'],
          { cwd: dir, env: { GIT_OPTIONAL_LOCKS: '0' }, maxOutputBytes: 64 * 1024 * 1024 },
        );
        for (const f of r.stdout.split('\0')) {
          if (!f) continue;
          if (files.length >= MAX_LIST_FILES) {
            truncated = true;
            return;
          }
          if (fs.existsSync(path.join(dir, f))) files.push(prefix + f);
        }
      } catch {
        await walk(dir, prefix, true);
      }
    };
    const walk = async (dir: string, prefix: string, skipNestedCheck = false): Promise<void> => {
      if (truncated) return;
      if (!skipNestedCheck && prefix && isGitFolder(dir)) return nested(dir, prefix);
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      entries.sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        if (truncated) return;
        if (WALK_SKIP.has(entry.name)) continue;
        const rel = prefix + entry.name;
        // Dirent reports links as links: neither followed nor listed as folders.
        if (entry.isDirectory()) await walk(path.join(dir, entry.name), `${rel}/`);
        else if (entry.isFile() || entry.isSymbolicLink()) {
          if (files.length >= MAX_LIST_FILES) {
            truncated = true;
            return;
          }
          files.push(rel);
        }
      }
    };
    await walk(root, '');
    return { files: files.sort(), truncated };
  }

  /** `git grep` across tracked and untracked files (ignored ones excluded). */
  async search(ctx: GitContext, query: GitSearchQuery): Promise<GitSearchResult> {
    // A plain folder: `--no-index` searches the files on disk, nested repositories
    // included, honouring every `.gitignore` on the way.
    const args = ctx.git
      ? ['grep', '--untracked', '--null', '-n', '--column', '-I', '--no-color']
      : [
          'grep',
          '--no-index',
          '--exclude-standard',
          '--null',
          '-n',
          '--column',
          '-I',
          '--no-color',
        ];
    args.push(query.regex === '1' ? '-E' : '-F');
    if (query.case !== '1') args.push('-i');
    if (query.word === '1') args.push('-w');
    const context = Number(query.context ?? 0);
    if (context > 0) args.push(`--context=${context}`);
    args.push(`--max-count=${MAX_SEARCH_PER_FILE}`, '-e', query.q, '--');
    const globs = (query.include ?? '')
      .split(',')
      .map((g) => g.trim())
      .filter(Boolean);
    for (const glob of globs) args.push(`:(glob)${glob.includes('/') ? glob : `**/${glob}`}`);
    // Like the file list, a plain folder's search leaves out node_modules.
    if (!ctx.git) args.push(':(exclude,glob)**/node_modules/**');
    const r = await runGit(args, {
      cwd: ctx.cwd,
      okCodes: [0, 1],
      env: { GIT_OPTIONAL_LOCKS: '0' },
      maxOutputBytes: 16 * 1024 * 1024,
    });
    if (r.code === 1 && r.stderr.trim()) throw new AppError('GIT_FAILED', r.stderr.trim());
    const matches: GitSearchResult['matches'] = [];
    const files = new Set<string>();
    let truncated = r.truncated;
    const cut = (text: string) =>
      text.length > MAX_SEARCH_LINE ? text.slice(0, MAX_SEARCH_LINE) : text;
    // With context, git prints `path\0line\0text` for surrounding lines and
    // `path\0line\0column\0text` for matches; `--` separates groups.
    const lines: { file: string; line: number; text: string; match: boolean }[] = [];
    for (const record of r.stdout.split('\n')) {
      if (!record || record === '--') continue;
      const parts = record.split('\0');
      if (parts.length === 3 && context > 0) {
        lines.push({ file: parts[0]!, line: Number(parts[1]), text: parts[2]!, match: false });
        continue;
      }
      const [file, line, column, ...rest] = parts;
      if (!file || !line || !column) continue;
      if (matches.length >= MAX_SEARCH_MATCHES) {
        truncated = true;
        break;
      }
      const raw = rest.join('\0');
      // git counts the column in bytes; the editor wants characters.
      const byteCol = Math.max(0, Number(column) - 1);
      const charCol = Buffer.from(raw, 'utf8').subarray(0, byteCol).toString('utf8').length;
      files.add(file);
      lines.push({ file, line: Number(line), text: raw, match: true });
      matches.push({
        path: file,
        line: Number(line),
        column: charCol + 1,
        text: cut(raw),
        before: [],
        after: [],
      });
    }
    if (context > 0) {
      // Each match gets the lines within `context` of it, matches next to it included.
      const byFile = new Map<string, Map<number, string>>();
      for (const l of lines) {
        const m = byFile.get(l.file) ?? new Map<number, string>();
        m.set(l.line, l.text);
        byFile.set(l.file, m);
      }
      for (const match of matches) {
        const around = byFile.get(match.path);
        if (!around) continue;
        for (let n = match.line - context; n < match.line; n++) {
          const t = around.get(n);
          if (t !== undefined) match.before.push(cut(t));
        }
        for (let n = match.line + 1; n <= match.line + context; n++) {
          const t = around.get(n);
          if (t === undefined) break;
          match.after.push(cut(t));
        }
      }
    }
    return { matches, fileCount: files.size, truncated };
  }

  renameFile(ctx: GitContext, input: GitFileRenameInput): Promise<GitActionResult> {
    return this.write(ctx, async () => {
      const from = this.resolveInside(ctx, input.from);
      const to = this.resolveInside(ctx, input.to);
      if (!fs.existsSync(from)) throw new AppError('NOT_FOUND', `${input.from} does not exist`);
      if (fs.existsSync(to)) throw new AppError('CONFLICT', `${input.to} already exists`);
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.renameSync(from, to);
      return this.done(ctx);
    });
  }

  deleteFile(ctx: GitContext, input: GitFileDeleteInput): Promise<GitActionResult> {
    return this.write(ctx, async () => {
      const full = this.resolveInside(ctx, input.path);
      const stat = fs.lstatSync(full, { throwIfNoEntry: false });
      if (!stat) throw new AppError('NOT_FOUND', `${input.path} does not exist`);
      // Only files (and links themselves) — a folder disappears with its last file.
      if (stat.isDirectory())
        throw new AppError('BAD_REQUEST', 'Delete the files inside a folder instead');
      fs.rmSync(full);
      return this.done(ctx);
    });
  }

  // ── Commits ───────────────────────────────────────────────────────────────

  commit(ctx: GitContext, input: GitCommitInput): Promise<GitActionResult> {
    return this.write(ctx, async () => {
      const message = (input.message ?? '').trim();
      if (!message && !input.amend) throw new AppError('BAD_REQUEST', 'Write a commit message');
      const args = ['commit', '-q'];
      if (input.amend) args.push('--amend');
      if (input.allowEmpty) args.push('--allow-empty');
      if (input.signoff) args.push('--signoff');
      if (input.noVerify) args.push('--no-verify');
      if (input.all) args.push('--all');
      if (input.author) args.push(`--author=${input.author.name} <${input.author.email}>`);
      if (message) args.push('-F', '-');
      else args.push('--no-edit');
      await this.git(ctx, args, { input: message ? `${input.message}\n` : undefined });
      return this.done(ctx);
    });
  }

  async log(ctx: GitContext, query: GitLogQuery): Promise<GitLog> {
    const limit = query.limit ?? 200;
    const hasHead =
      (await this.git(ctx, ['rev-parse', '--verify', '-q', 'HEAD'], { okCodes: [0, 1] })).code ===
      0;
    const args = [
      'log',
      `--format=${LOG_FORMAT}`,
      '--decorate=full',
      '--date-order',
      `-n${limit + 1}`,
    ];
    if (query.skip) args.push(`--skip=${query.skip}`);
    if (query.firstParent === '1') args.push('--first-parent');
    if (query.noMerges === '1') args.push('--no-merges');
    if (query.grep) args.push(`--grep=${query.grep}`, '-i');
    if (query.author) args.push(`--author=${query.author}`);
    if (query.all === '1') args.push('--exclude=refs/stash', '--all');
    if (query.rev) args.push(query.rev);
    else if (query.all !== '1') {
      if (!hasHead) return { commits: [], hasMore: false };
      args.push('HEAD');
    }
    args.push('--');
    if (query.path) args.push(query.path);
    const r = await this.git(ctx, args, { okCodes: [0, 128] });
    if (r.code !== 0) {
      if (!hasHead && query.all === '1') return { commits: [], hasMore: false };
      throw gitFailure(args, r.stderr, r.code);
    }
    const commits = parseLog(r.stdout);
    return { commits: commits.slice(0, limit), hasMore: commits.length > limit };
  }

  async commitDetail(ctx: GitContext, rev: string): Promise<GitCommitDetail> {
    const r = await this.git(ctx, [
      'log',
      '-1',
      `--format=${LOG_FORMAT}`,
      '--decorate=full',
      rev,
      '--',
    ]);
    const commit = parseLog(r.stdout)[0];
    if (!commit) throw AppError.notFound('Commit not found');
    const base = commit.parents[0];
    const range = base ? [base, commit.hash] : ['--root', commit.hash];
    const [ns, num] = await Promise.all([
      this.git(ctx, ['diff-tree', '-r', '-z', '-M', '--no-commit-id', '--name-status', ...range]),
      this.git(ctx, ['diff-tree', '-r', '-z', '-M', '--no-commit-id', '--numstat', ...range]),
    ]);
    return { commit, files: parseChangedFiles(ns.stdout, num.stdout) };
  }

  // ── Identity ──────────────────────────────────────────────────────────────

  async identity(ctx: GitContext): Promise<GitConfigIdentity> {
    const get = async (scope: string[], key: string) => {
      const r = await this.git(ctx, ['config', ...scope, '--get', key], { okCodes: [0, 1] });
      return r.stdout.trim() || null;
    };
    const [name, email, localName, localEmail] = await Promise.all([
      get([], 'user.name'),
      get([], 'user.email'),
      get(['--local'], 'user.name'),
      get(['--local'], 'user.email'),
    ]);
    return {
      name,
      email,
      scope: localName || localEmail ? 'repository' : name || email ? 'global' : 'none',
    };
  }

  setIdentity(ctx: GitContext, input: GitIdentityInput): Promise<GitConfigIdentity> {
    return this.write(ctx, async () => {
      const scope = input.scope === 'global' ? ['--global'] : ['--local'];
      await this.git(ctx, ['config', ...scope, 'user.name', input.name]);
      await this.git(ctx, ['config', ...scope, 'user.email', input.email]);
      return this.identity(ctx);
    });
  }

  // ── Branches and tags ─────────────────────────────────────────────────────

  async refs(ctx: GitContext): Promise<GitRefs> {
    const r = await this.git(ctx, [
      'for-each-ref',
      `--format=${REF_FORMAT}`,
      '--sort=refname',
      'refs/heads',
      'refs/remotes',
      'refs/tags',
    ]);
    return parseRefs(r.stdout, ctx.cwd);
  }

  createBranch(ctx: GitContext, input: GitBranchCreateInput): Promise<GitActionResult> {
    return this.write(ctx, async () => {
      const start = input.startPoint ? [input.startPoint] : [];
      if (input.checkout) await this.git(ctx, ['switch', '-c', input.name, ...start]);
      else await this.git(ctx, ['branch', input.name, ...start]);
      return this.done(ctx);
    });
  }

  checkout(ctx: GitContext, input: GitCheckoutInput): Promise<GitActionResult> {
    return this.write(ctx, async () => {
      const refs = await this.refs(ctx);
      const flags =
        input.changes === 'merge'
          ? ['--merge']
          : input.changes === 'discard'
            ? ['--discard-changes']
            : [];
      const local = refs.branches.find((b) => b.name === input.ref);
      const remote = refs.remoteBranches.find((b) => b.name === input.ref);
      let args: string[];
      if (local) args = ['switch', ...flags, local.name];
      else if (remote) {
        const name = input.createLocal ?? remote.branch;
        const existing = refs.branches.find((b) => b.name === name);
        args = existing
          ? ['switch', ...flags, name]
          : ['switch', ...flags, '-c', name, '--track', remote.name];
      } else args = ['switch', ...flags, '--detach', input.ref];
      const r = await this.git(ctx, args);
      return this.done(ctx, r.stderr);
    });
  }

  renameBranch(ctx: GitContext, input: GitBranchRenameInput): Promise<GitActionResult> {
    return this.write(ctx, async () => {
      await this.git(ctx, ['branch', '-m', input.from, input.to]);
      return this.done(ctx);
    });
  }

  deleteBranch(ctx: GitContext, input: GitBranchDeleteInput): Promise<GitActionResult> {
    return this.write(ctx, async () => {
      await this.git(ctx, ['branch', input.force ? '-D' : '-d', input.name]);
      return this.done(ctx);
    });
  }

  setUpstream(ctx: GitContext, input: GitUpstreamInput): Promise<GitActionResult> {
    return this.write(ctx, async () => {
      if (input.upstream)
        await this.git(ctx, ['branch', `--set-upstream-to=${input.upstream}`, input.branch]);
      else await this.git(ctx, ['branch', '--unset-upstream', input.branch]);
      return this.done(ctx);
    });
  }

  merge(ctx: GitContext, input: GitMergeInput): Promise<GitActionResult> {
    return this.write(ctx, () => {
      const args = ['merge', '--no-edit', `--${input.mode ?? 'ff'}`];
      if (input.message) args.push('-m', input.message);
      args.push(input.ref);
      return this.mayStop(ctx, args);
    });
  }

  createTag(ctx: GitContext, input: GitTagCreateInput): Promise<GitActionResult> {
    return this.write(ctx, async () => {
      const args = ['tag'];
      if (input.force) args.push('-f');
      if (input.message !== undefined) args.push('-a', '-F', '-');
      args.push(input.name);
      if (input.ref) args.push(input.ref);
      await this.git(ctx, args, {
        input: input.message !== undefined ? `${input.message}\n` : undefined,
      });
      return this.done(ctx);
    });
  }

  deleteTag(ctx: GitContext, name: string): Promise<GitActionResult> {
    return this.write(ctx, async () => {
      await this.git(ctx, ['tag', '-d', name]);
      return this.done(ctx);
    });
  }

  // ── Remotes ───────────────────────────────────────────────────────────────

  async remotes(ctx: GitContext): Promise<GitRemote[]> {
    const r = await this.git(ctx, ['remote', '-v']);
    return parseRemotes(r.stdout);
  }

  addRemote(ctx: GitContext, input: GitRemoteInput): Promise<GitRemote[]> {
    return this.write(ctx, async () => {
      await this.git(ctx, ['remote', 'add', input.name, input.url]);
      return this.remotes(ctx);
    });
  }

  updateRemote(ctx: GitContext, input: GitRemoteUpdateInput): Promise<GitRemote[]> {
    return this.write(ctx, async () => {
      let name = input.name;
      if (input.newName && input.newName !== name) {
        await this.git(ctx, ['remote', 'rename', name, input.newName]);
        name = input.newName;
      }
      if (input.url) await this.git(ctx, ['remote', 'set-url', name, input.url]);
      return this.remotes(ctx);
    });
  }

  removeRemote(ctx: GitContext, name: string): Promise<GitRemote[]> {
    return this.write(ctx, async () => {
      await this.git(ctx, ['remote', 'remove', name]);
      return this.remotes(ctx);
    });
  }

  fetch(ctx: GitContext, input: GitFetchInput): GitJob {
    const args = ['fetch', '--progress'];
    if (input.prune !== false) args.push('--prune');
    if (input.tags) args.push('--tags');
    args.push(...(input.remote ? [input.remote] : ['--all']));
    return this.networkJob(ctx, 'fetch', args);
  }

  pull(ctx: GitContext, input: GitPullInput): GitJob {
    const mode = input.mode ?? 'ff-only';
    const args = [
      'pull',
      '--progress',
      mode === 'ff-only' ? '--ff-only' : mode === 'merge' ? '--no-rebase' : '--rebase',
    ];
    if (mode === 'merge') args.push('--no-edit');
    if (input.autostash) args.push('--autostash');
    if (input.remote) args.push(input.remote);
    if (input.remote && input.branch) args.push(input.branch);
    return this.networkJob(ctx, 'pull', args, true);
  }

  push(ctx: GitContext, input: GitPushInput): Promise<GitJob> {
    return (async () => {
      const status = await this.status(ctx);
      const branch = input.branch ?? status.branch;
      if (!branch) throw new AppError('BAD_REQUEST', 'HEAD is detached: choose a branch to push');
      const remotes = await this.remotes(ctx);
      if (remotes.length === 0)
        throw new AppError('BAD_REQUEST', 'This repository has no remotes. Add one under Remotes.');
      const upstreamRemote =
        branch === status.branch && status.upstream ? status.upstream.split('/')[0] : undefined;
      const remote =
        input.remote ??
        upstreamRemote ??
        (remotes.some((r) => r.name === 'origin') ? 'origin' : remotes[0]!.name);
      const args = ['push', '--progress'];
      if (input.deleteRemote) {
        args.push(remote, '--delete', input.remoteBranch ?? branch);
      } else {
        if (input.setUpstream) args.push('--set-upstream');
        if (input.forceWithLease) args.push('--force-with-lease');
        if (input.tags) args.push('--follow-tags');
        args.push(remote, `refs/heads/${branch}:refs/heads/${input.remoteBranch ?? branch}`);
      }
      return this.networkJob(ctx, 'push', args);
    })();
  }

  /** Pushes one tag (or deletes it on the remote). */
  pushTag(ctx: GitContext, remote: string, tag: string, remove: boolean): GitJob {
    const args = remove
      ? ['push', '--progress', remote, '--delete', `refs/tags/${tag}`]
      : ['push', '--progress', remote, `refs/tags/${tag}`];
    return this.networkJob(ctx, 'push', args);
  }

  private networkJob(
    ctx: GitContext,
    kind: 'fetch' | 'pull' | 'push',
    args: string[],
    mayStop = false,
  ): GitJob {
    return this.jobs.start(
      {
        kind,
        title: `git ${args.filter((a) => a !== '--progress').join(' ')}`,
        repoId: ctx.repo.id,
      },
      ({ signal, write }) =>
        this.write(ctx, async () => {
          const r = await this.git(ctx, args, {
            signal,
            timeoutMs: NETWORK_TIMEOUT_MS,
            onStderr: write,
            okCodes: mayStop ? [0, 1] : [0],
          });
          write(r.stdout);
          if (r.code !== 0) {
            const status = await this.status(ctx);
            if (status.operation || status.entries.some((e) => e.kind === 'conflict')) {
              throw new AppError(
                'GIT_FAILED',
                'Stopped with conflicts — resolve them in Changes, then continue.',
              );
            }
            throw gitFailure(args, r.stderr || r.stdout, r.code);
          }
        }),
    );
  }

  // ── Worktrees ─────────────────────────────────────────────────────────────

  async worktrees(ctx: GitContext): Promise<GitWorktree[]> {
    const r = await this.git(ctx, ['worktree', 'list', '--porcelain', '-z']);
    return parseWorktrees(r.stdout);
  }

  addWorktree(ctx: GitContext, input: GitWorktreeAddInput): Promise<GitWorktree[]> {
    return this.write(ctx, async () => {
      const target = path.resolve(input.path);
      const args = ['worktree', 'add'];
      if (input.detach)
        args.push('--detach', target, ...(input.startPoint ? [input.startPoint] : []));
      else if (input.newBranch) {
        if (!input.branch) throw new AppError('BAD_REQUEST', 'Name the new branch');
        args.push('-b', input.branch, target, ...(input.startPoint ? [input.startPoint] : []));
      } else {
        if (!input.branch) throw new AppError('BAD_REQUEST', 'Choose a branch to check out');
        args.push(target, input.branch);
      }
      await this.git(ctx, args);
      return this.worktrees(ctx);
    });
  }

  removeWorktree(ctx: GitContext, input: GitWorktreeRemoveInput): Promise<GitWorktree[]> {
    return this.write(ctx, async () => {
      const list = await this.worktrees(ctx);
      const wt = list.find((w) => w.path === path.resolve(input.path));
      if (!wt) throw AppError.notFound('Worktree not found');
      if (wt.main) throw new AppError('BAD_REQUEST', 'The main working tree cannot be removed');
      await this.git(ctx, ['worktree', 'remove', ...(input.force ? ['--force'] : []), wt.path]);
      return this.worktrees(ctx);
    });
  }

  lockWorktree(ctx: GitContext, input: GitWorktreeLockInput): Promise<GitWorktree[]> {
    return this.write(ctx, async () => {
      const target = path.resolve(input.path);
      if (input.locked) {
        await this.git(ctx, [
          'worktree',
          'lock',
          ...(input.reason ? ['--reason', input.reason] : []),
          target,
        ]);
      } else await this.git(ctx, ['worktree', 'unlock', target]);
      return this.worktrees(ctx);
    });
  }

  pruneWorktrees(ctx: GitContext): Promise<GitWorktree[]> {
    return this.write(ctx, async () => {
      await this.git(ctx, ['worktree', 'prune']);
      return this.worktrees(ctx);
    });
  }

  // ── Stash ─────────────────────────────────────────────────────────────────

  async stashes(ctx: GitContext): Promise<GitStash[]> {
    const r = await this.git(ctx, ['stash', 'list', `--format=${STASH_FORMAT}`]);
    return parseStashes(r.stdout);
  }

  stashPush(ctx: GitContext, input: GitStashPushInput): Promise<GitActionResult> {
    return this.write(ctx, async () => {
      const args = ['stash', 'push'];
      if (input.includeUntracked) args.push('--include-untracked');
      if (input.keepIndex) args.push('--keep-index');
      if (input.staged) args.push('--staged');
      if (input.message) args.push('-m', input.message);
      const paths = input.paths ?? [];
      if (paths.length) args.push('--', ...paths);
      const r = await this.git(ctx, args);
      if (/No local changes to save/.test(r.stdout + r.stderr)) {
        throw new AppError('BAD_REQUEST', 'There are no changes to stash');
      }
      return this.done(ctx, r.stdout);
    });
  }

  stashApply(ctx: GitContext, input: GitStashApplyInput): Promise<GitActionResult> {
    return this.write(ctx, () => {
      const args = ['stash', input.pop ? 'pop' : 'apply'];
      if (input.restoreIndex) args.push('--index');
      args.push(`stash@{${input.index}}`);
      return this.mayStop(ctx, args);
    });
  }

  stashDrop(ctx: GitContext, index: number): Promise<GitActionResult> {
    return this.write(ctx, async () => {
      await this.git(ctx, ['stash', 'drop', `stash@{${index}}`]);
      return this.done(ctx);
    });
  }

  stashClear(ctx: GitContext): Promise<GitActionResult> {
    return this.write(ctx, async () => {
      await this.git(ctx, ['stash', 'clear']);
      return this.done(ctx);
    });
  }

  stashBranch(ctx: GitContext, input: GitStashBranchInput): Promise<GitActionResult> {
    return this.write(ctx, () =>
      this.mayStop(ctx, ['stash', 'branch', input.name, `stash@{${input.index}}`]),
    );
  }

  // ── History rewriting ─────────────────────────────────────────────────────

  cherryPick(ctx: GitContext, input: GitCherryPickInput): Promise<GitActionResult> {
    return this.write(ctx, () => {
      const args = ['cherry-pick'];
      if (input.noCommit) args.push('--no-commit');
      if (input.recordOrigin) args.push('-x');
      if (input.mainline) args.push('-m', String(input.mainline));
      args.push(...input.commits);
      return this.mayStop(ctx, args);
    });
  }

  revert(ctx: GitContext, input: GitRevertInput): Promise<GitActionResult> {
    return this.write(ctx, () => {
      const args = ['revert', '--no-edit'];
      if (input.noCommit) args.push('--no-commit');
      if (input.mainline) args.push('-m', String(input.mainline));
      args.push(...input.commits);
      return this.mayStop(ctx, args);
    });
  }

  reset(ctx: GitContext, input: GitResetInput): Promise<GitActionResult> {
    return this.write(ctx, async () => {
      await this.git(ctx, ['reset', '-q', `--${input.mode}`, input.ref]);
      return this.done(ctx);
    });
  }

  rebase(ctx: GitContext, input: GitSimpleRebaseInput): Promise<GitActionResult> {
    return this.write(ctx, () =>
      this.mayStop(ctx, ['rebase', ...(input.autostash ? ['--autostash'] : []), input.upstream]),
    );
  }

  /**
   * Interactive rebase without an editor: the todo list the user arranged is
   * copied over git's own (GIT_SEQUENCE_EDITOR), and rewording is done by
   * `exec git commit --amend -F <file>` lines, so git never waits for input.
   */
  interactiveRebase(ctx: GitContext, input: GitRebaseInput): Promise<GitActionResult> {
    return this.write(ctx, async () => {
      const status = await this.status(ctx);
      if (status.operation) {
        throw new AppError(
          'CONFLICT',
          `A ${status.operation} is in progress; finish or abort it first`,
        );
      }
      const dirty = status.entries.some((e) => e.kind !== 'untracked');
      if (dirty && !input.autostash) {
        throw new AppError(
          'BAD_REQUEST',
          'You have uncommitted changes. Commit or stash them, or turn on autostash.',
        );
      }
      const range = `${input.base}..HEAD`;
      const [all, merges] = await Promise.all([
        this.git(ctx, ['rev-list', '--reverse', range]),
        this.git(ctx, ['rev-list', '--merges', range]),
      ]);
      if (merges.stdout.trim()) {
        throw new AppError(
          'BAD_REQUEST',
          'The range contains merge commits; interactive rebase here supports linear history only',
        );
      }
      const commits = all.stdout.split('\n').filter(Boolean);
      if (commits.length === 0)
        throw new AppError('BAD_REQUEST', 'There are no commits after that base');
      const resolved = input.steps.map((step) => {
        const matches = commits.filter((c) => c.startsWith(step.hash));
        if (matches.length !== 1) {
          throw new AppError('BAD_REQUEST', `Commit ${step.hash} is not in ${range}`);
        }
        return { ...step, hash: matches[0]! };
      });
      const seen = new Set(resolved.map((s) => s.hash));
      if (seen.size !== resolved.length || seen.size !== commits.length) {
        throw new AppError(
          'BAD_REQUEST',
          'List every commit of the range exactly once (use drop to remove one)',
        );
      }
      const firstKept = resolved.find((s) => s.action !== 'drop');
      if (firstKept && (firstKept.action === 'squash' || firstKept.action === 'fixup')) {
        throw new AppError(
          'BAD_REQUEST',
          'The first commit cannot be squashed or fixed up: there is nothing before it to fold into',
        );
      }

      const gitDir = (await this.git(ctx, ['rev-parse', '--absolute-git-dir'])).stdout.trim();
      const dir = path.join(gitDir, REBASE_DIR);
      fs.rmSync(dir, { recursive: true, force: true });
      fs.mkdirSync(dir, { recursive: true });
      const lines: string[] = [];
      resolved.forEach((step, i) => {
        const action = step.action === 'reword' ? 'pick' : step.action;
        lines.push(`${action} ${step.hash}`);
        const needsMessage =
          step.message !== undefined &&
          (step.action === 'reword' || step.action === 'squash' || step.action === 'fixup');
        if (needsMessage) {
          const file = path.join(dir, `message-${i}.txt`);
          fs.writeFileSync(file, `${step.message}\n`);
          lines.push(`exec git commit --amend --allow-empty --no-verify -q -F ${shellQuote(file)}`);
        }
      });
      const todo = path.join(dir, 'todo');
      fs.writeFileSync(todo, `${lines.join('\n')}\n`);
      const args = ['rebase', '-i'];
      if (input.autostash) args.push('--autostash');
      if (input.onto) args.push('--onto', input.onto);
      args.push(input.base);
      return this.mayStop(ctx, args, {
        env: { GIT_SEQUENCE_EDITOR: `cp ${shellQuote(todo)}`, GIT_EDITOR: 'true' },
      });
    });
  }

  /** Continue, skip or abort whatever operation is waiting. */
  controlOperation(ctx: GitContext, input: GitOperationControlInput): Promise<GitActionResult> {
    return this.write(ctx, async () => {
      const status = await this.status(ctx);
      const op = status.operation;
      if (!op || op === 'bisect') throw new AppError('BAD_REQUEST', 'Nothing is in progress');
      if (input.action === 'skip' && op === 'merge') {
        throw new AppError('BAD_REQUEST', 'A merge cannot be skipped; abort it instead');
      }
      if (input.action === 'continue' && status.entries.some((e) => e.kind === 'conflict')) {
        throw new AppError('BAD_REQUEST', 'Resolve every conflicted file before continuing');
      }
      const env: Record<string, string> = { GIT_EDITOR: 'true' };
      if (input.action === 'continue' && input.message !== undefined) {
        const gitDir = (await this.git(ctx, ['rev-parse', '--absolute-git-dir'])).stdout.trim();
        const file = path.join(gitDir, 'STARK_CONTINUE_MSG');
        fs.writeFileSync(file, `${input.message}\n`);
        env.GIT_EDITOR = `cp ${shellQuote(file)}`;
      }
      const args = [op, `--${input.action}`];
      if (input.action === 'abort') {
        await this.git(ctx, args, { env });
        return this.done(ctx);
      }
      return this.mayStop(ctx, args, { env });
    });
  }

  // ── Conflicts ─────────────────────────────────────────────────────────────

  async conflictVersions(ctx: GitContext, file: string): Promise<GitConflictVersions> {
    const stage = async (n: number) => {
      const r = await this.git(ctx, ['show', `:${n}:${file}`], {
        okCodes: [0, 128],
        maxOutputBytes: MAX_FILE_BYTES,
      });
      return r.code === 0 ? r.stdout : null;
    };
    const [base, ours, theirs] = await Promise.all([stage(1), stage(2), stage(3)]);
    const working = this.readFile(ctx, file);
    const binary =
      working.binary || [base, ours, theirs].some((v) => v !== null && v.includes('\0'));
    return { path: file, base, ours, theirs, working: working.content, binary };
  }

  resolve(ctx: GitContext, input: GitResolveInput): Promise<GitActionResult> {
    return this.write(ctx, async () => {
      switch (input.strategy) {
        case 'ours':
        case 'theirs':
          await this.git(ctx, ['checkout', `--${input.strategy}`, '--', input.path]);
          await this.git(ctx, ['add', '--', input.path]);
          break;
        case 'content': {
          if (input.content === undefined)
            throw new AppError('BAD_REQUEST', 'Provide the merged content');
          const full = this.resolveInside(ctx, input.path);
          fs.writeFileSync(full, input.content);
          await this.git(ctx, ['add', '--', input.path]);
          break;
        }
        case 'mark-resolved':
          await this.git(ctx, ['add', '--', input.path]);
          break;
        case 'delete':
          await this.git(ctx, ['rm', '-q', '--', input.path]);
          break;
      }
      return this.done(ctx);
    });
  }
}

function isDirectory(p: string): boolean {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function safeRealpath(p: string): string | null {
  try {
    return fs.realpathSync(p);
  } catch {
    return null;
  }
}

/** Refuses a git command in a plain folder with a message the UI can show as is. */
export function requireGit(ctx: Pick<GitContext, 'git' | 'cwd'>): void {
  if (!ctx.git) {
    throw new AppError('BAD_REQUEST', `Git is not initialised in ${ctx.cwd}`, {
      details: { reason: 'not-a-repo' },
    });
  }
}

/** The status of a plain folder: nothing to stage, no branch. */
function plainStatus(root: string): GitStatus {
  return {
    root,
    branch: null,
    head: null,
    upstream: null,
    ahead: 0,
    behind: 0,
    entries: [],
    operation: null,
    rebase: null,
    pickHead: null,
    mergeHead: null,
    pendingMessage: null,
    stashCount: 0,
    isLinkedWorktree: false,
  };
}
