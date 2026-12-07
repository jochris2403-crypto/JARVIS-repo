import { z } from 'zod';

/*
 * E.D.I.T.H. — the Git module's contract. Repositories live on the machine that
 * runs the server; the browser addresses them by opaque id, never by running
 * commands of its own.
 */

// ── Shared field rules ──────────────────────────────────────────────────────

/** A ref, branch, tag or remote name as typed by the user. Never starts with `-`. */
export const gitRefNameSchema = z
  .string()
  .trim()
  .min(1, 'Enter a name')
  .max(250, 'Use at most 250 characters')
  .refine((v) => !v.startsWith('-'), 'A name cannot start with "-"')
  .refine(
    (v) => !/[\s~^:?*[\\\0]|\.\.|@\{|\/\/|\.lock$|^\/|\/$|\.$/.test(v),
    'Not a valid Git name',
  );

/** Any revision expression git accepts (sha, branch, `HEAD~2`, `origin/main`). */
export const gitRevSchema = z
  .string()
  .trim()
  .min(1, 'Enter a revision')
  .max(250)
  .refine((v) => !v.startsWith('-') && !/[\s\0]/.test(v), 'Not a valid revision');

/** A path inside the repository, relative to its root. */
export const gitPathSchema = z
  .string()
  .min(1)
  .max(4096)
  .refine((v) => !v.includes('\0'), 'Invalid path');

export const gitShaSchema = z.string().regex(/^[0-9a-f]{4,64}$/, 'Not a commit id');

// ── Environment ─────────────────────────────────────────────────────────────

export const gitInfoSchema = z.object({
  available: z.boolean(),
  /** e.g. `2.53.0`; null when git is not installed on the server. */
  version: z.string().nullable(),
  /** Global identity; commits fail without one unless the repo sets its own. */
  userName: z.string().nullable(),
  userEmail: z.string().nullable(),
  /** The server process's home directory, suggested as a starting point for paths. */
  homeDir: z.string(),
});
export type GitInfo = z.infer<typeof gitInfoSchema>;

/** Folders inside one folder on the server, for picking a path without typing it. */
export const gitBrowseQuerySchema = z.object({
  /** An absolute folder; the server's home when left out. */
  path: z
    .string()
    .max(4096)
    .refine((v) => !v.includes('\0'), 'Invalid path')
    .optional(),
  /** Also list folders whose name starts with a dot. */
  hidden: z.enum(['0', '1']).optional(),
});
export const gitBrowseResultSchema = z.object({
  path: z.string(),
  /** null at the root. */
  parent: z.string().nullable(),
  home: z.string(),
  /** Whether this folder is a Git repository itself. */
  git: z.boolean(),
  /** The folder could not be read (permissions, e.g. macOS privacy): no entries. */
  unreadable: z.boolean(),
  /** More folders than listed. */
  truncated: z.boolean(),
  entries: z.array(z.object({ name: z.string(), path: z.string(), git: z.boolean() })),
});
export type GitBrowseResult = z.infer<typeof gitBrowseResultSchema>;

// ── Repositories ────────────────────────────────────────────────────────────

export const gitRepoSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  /** Absolute path of the working tree's top level (or of a plain folder). */
  path: z.string(),
  addedAt: z.string(),
  lastOpenedAt: z.string().nullable(),
  /** False when the folder is gone. */
  available: z.boolean(),
  /**
   * Whether the folder is a Git repository. A plain folder (no `.git`) still opens in
   * F.R.I.D.A.Y. for editing; E.D.I.T.H. says Git is not initialised there.
   */
  git: z.boolean(),
});
export type GitRepo = z.infer<typeof gitRepoSchema>;

const repoNameSchema = z.string().trim().min(1, 'Enter a name').max(120);
const absolutePathSchema = z
  .string()
  .trim()
  .min(1, 'Enter a folder path')
  .max(4096)
  .refine((v) => !v.includes('\0'), 'Invalid path');

export const gitRepoAddInputSchema = z.strictObject({
  path: absolutePathSchema,
  name: repoNameSchema.optional(),
  /** Create the folder and run `git init` when it is not a repository yet (E.D.I.T.H. only). */
  init: z.boolean().default(false),
  /** Create the folder when it does not exist, without `git init` (F.R.I.D.A.Y.'s "New folder"). */
  create: z.boolean().default(false),
});
export type GitRepoAddInput = z.input<typeof gitRepoAddInputSchema>;

export const gitRepoUpdateInputSchema = z.strictObject({ name: repoNameSchema });
export type GitRepoUpdateInput = z.input<typeof gitRepoUpdateInputSchema>;

export const gitCloneInputSchema = z.strictObject({
  url: z
    .string()
    .trim()
    .min(1, 'Enter the repository URL')
    .max(2048)
    .refine((v) => !v.startsWith('-') && !/[\s\0]/.test(v), 'Not a valid URL')
    .refine((v) => !/^ext::/i.test(v), 'ext:: URLs are not allowed'),
  /** Folder to clone into; it must not exist yet or be empty. */
  path: absolutePathSchema,
  name: repoNameSchema.optional(),
  branch: gitRefNameSchema.optional(),
  /** Shallow clone depth; omitted for full history. */
  depth: z.number().int().min(1).max(100_000).optional(),
});
export type GitCloneInput = z.input<typeof gitCloneInputSchema>;

// ── Status ──────────────────────────────────────────────────────────────────

/**
 * Status codes as in `git status --porcelain=v2`: `.` unchanged, `M` modified,
 * `T` type changed, `A` added, `D` deleted, `R` renamed, `C` copied, `U` unmerged.
 */
export const gitStatusCodeSchema = z.enum(['.', 'M', 'T', 'A', 'D', 'R', 'C', 'U', '?', '!']);
export type GitStatusCode = z.infer<typeof gitStatusCodeSchema>;

export const gitStatusEntrySchema = z.object({
  path: z.string(),
  /** Source of a rename or copy. */
  origPath: z.string().nullable(),
  kind: z.enum(['tracked', 'untracked', 'conflict']),
  /** Staged change (index vs HEAD). */
  index: gitStatusCodeSchema,
  /** Unstaged change (working tree vs index). */
  worktree: gitStatusCodeSchema,
  /** For conflicts: who changed it, e.g. `UU` both modified, `AU` added by us. */
  conflict: z.string().nullable(),
  submodule: z.boolean(),
});
export type GitStatusEntry = z.infer<typeof gitStatusEntrySchema>;

export const gitOperationSchema = z.enum(['merge', 'rebase', 'cherry-pick', 'revert', 'bisect']);
export type GitOperation = z.infer<typeof gitOperationSchema>;

export const gitStatusSchema = z.object({
  /** The working tree this status is for (the repository or one of its worktrees). */
  root: z.string(),
  /** Current branch, or null when HEAD is detached. */
  branch: z.string().nullable(),
  /** Commit HEAD points at; null in a repository without commits. */
  head: z.string().nullable(),
  upstream: z.string().nullable(),
  ahead: z.number().int(),
  behind: z.number().int(),
  entries: z.array(gitStatusEntrySchema),
  /** An operation that stopped part-way (conflicts, an `edit` step) and waits for the user. */
  operation: gitOperationSchema.nullable(),
  /** Progress of a rebase, when one is in progress. */
  rebase: z
    .object({
      step: z.number().int(),
      total: z.number().int(),
      /** Branch being rebased. */
      headName: z.string().nullable(),
      onto: z.string().nullable(),
      /** The commit the rebase stopped at, with its subject. */
      stoppedAt: z.string().nullable(),
      stoppedSubject: z.string().nullable(),
    })
    .nullable(),
  /** Commits being cherry-picked or reverted, when stopped. */
  pickHead: z.string().nullable(),
  mergeHead: z.string().nullable(),
  /** The message git prepared for the commit that concludes the operation. */
  pendingMessage: z.string().nullable(),
  stashCount: z.number().int(),
  /** Whether this working tree is a linked worktree rather than the main one. */
  isLinkedWorktree: z.boolean(),
});
export type GitStatus = z.infer<typeof gitStatusSchema>;

// ── Diffs ───────────────────────────────────────────────────────────────────

export const gitDiffLineSchema = z.object({
  type: z.enum(['context', 'add', 'del', 'note']),
  content: z.string(),
  oldNumber: z.number().int().nullable(),
  newNumber: z.number().int().nullable(),
});
export type GitDiffLine = z.infer<typeof gitDiffLineSchema>;

export const gitDiffHunkSchema = z.object({
  header: z.string(),
  oldStart: z.number().int(),
  oldLines: z.number().int(),
  newStart: z.number().int(),
  newLines: z.number().int(),
  lines: z.array(gitDiffLineSchema),
});
export type GitDiffHunk = z.infer<typeof gitDiffHunkSchema>;

export const gitDiffFileSchema = z.object({
  oldPath: z.string().nullable(),
  newPath: z.string().nullable(),
  status: z.enum(['added', 'deleted', 'modified', 'renamed', 'copied', 'type-changed']),
  binary: z.boolean(),
  /** The file header lines (`diff --git`, `index`, `---`, `+++`), needed to rebuild a patch. */
  headerLines: z.array(z.string()),
  hunks: z.array(gitDiffHunkSchema),
  additions: z.number().int(),
  deletions: z.number().int(),
});
export type GitDiffFile = z.infer<typeof gitDiffFileSchema>;

export const gitDiffSchema = z.object({
  files: z.array(gitDiffFileSchema),
  /** True when the diff was cut at the size limit. */
  truncated: z.boolean(),
});
export type GitDiff = z.infer<typeof gitDiffSchema>;

export const gitDiffQuerySchema = z.object({
  /**
   * `unstaged` (worktree vs index), `staged` (index vs HEAD), `worktree` (all uncommitted
   * changes: worktree vs HEAD), `commit` (a commit vs its parent) or `range` (`from` vs `to`).
   */
  source: z.enum(['unstaged', 'staged', 'worktree', 'commit', 'range']),
  path: gitPathSchema.optional(),
  commit: gitRevSchema.optional(),
  from: gitRevSchema.optional(),
  to: gitRevSchema.optional(),
  /** Ignore whitespace changes. */
  ignoreWhitespace: z.enum(['0', '1']).optional(),
  /** Lines of context around each change; a large number shows whole files. */
  context: z.coerce.number().int().min(0).max(1_000_000).optional(),
  /** For `range`: compare `to` with where it split from `from` (`from...to`), as a pull request does. */
  mergeBase: z.enum(['0', '1']).optional(),
});
export type GitDiffQuery = z.infer<typeof gitDiffQuerySchema>;

// ── Commits ─────────────────────────────────────────────────────────────────

export const gitRefDecorationSchema = z.object({
  name: z.string(),
  kind: z.enum(['head', 'branch', 'remote', 'tag', 'stash', 'other']),
});
export type GitRefDecoration = z.infer<typeof gitRefDecorationSchema>;

export const gitCommitSchema = z.object({
  hash: z.string(),
  parents: z.array(z.string()),
  authorName: z.string(),
  authorEmail: z.string(),
  authorDate: z.string(),
  committerName: z.string(),
  committerDate: z.string(),
  subject: z.string(),
  body: z.string(),
  refs: z.array(gitRefDecorationSchema),
});
export type GitCommit = z.infer<typeof gitCommitSchema>;

export const gitLogSchema = z.object({
  commits: z.array(gitCommitSchema),
  /** More commits exist past this page. */
  hasMore: z.boolean(),
});
export type GitLog = z.infer<typeof gitLogSchema>;

export const gitLogQuerySchema = z.object({
  /** A revision or range (`main`, `HEAD~5..HEAD`); default: HEAD, or every ref with `all`. */
  rev: gitRevSchema.optional(),
  all: z.enum(['0', '1']).optional(),
  limit: z.coerce.number().int().min(1).max(2000).optional(),
  skip: z.coerce.number().int().min(0).optional(),
  /** Only commits that touch this path. */
  path: gitPathSchema.optional(),
  /** Text in the message. */
  grep: z.string().max(200).optional(),
  author: z.string().max(200).optional(),
  firstParent: z.enum(['0', '1']).optional(),
  noMerges: z.enum(['0', '1']).optional(),
});
export type GitLogQuery = z.infer<typeof gitLogQuerySchema>;

export const gitCommitFileSchema = z.object({
  path: z.string(),
  origPath: z.string().nullable(),
  status: z.string(),
  additions: z.number().int().nullable(),
  deletions: z.number().int().nullable(),
});
export type GitCommitFile = z.infer<typeof gitCommitFileSchema>;

export const gitCommitDetailSchema = z.object({
  commit: gitCommitSchema,
  files: z.array(gitCommitFileSchema),
});
export type GitCommitDetail = z.infer<typeof gitCommitDetailSchema>;

export const gitCommitInputSchema = z.strictObject({
  message: z.string().max(100_000),
  amend: z.boolean().default(false),
  allowEmpty: z.boolean().default(false),
  signoff: z.boolean().default(false),
  /** Skip pre-commit and commit-msg hooks. */
  noVerify: z.boolean().default(false),
  /** Stage every tracked change first (`commit -a`). */
  all: z.boolean().default(false),
  author: z
    .object({ name: z.string().trim().min(1).max(200), email: z.string().trim().min(1).max(320) })
    .optional(),
});
export type GitCommitInput = z.input<typeof gitCommitInputSchema>;

// ── Index operations ────────────────────────────────────────────────────────

export const gitPathsInputSchema = z.strictObject({
  /** Omitted or empty with `all: true` acts on every path. */
  paths: z.array(gitPathSchema).max(10_000).default([]),
  all: z.boolean().default(false),
});
export type GitPathsInput = z.input<typeof gitPathsInputSchema>;

export const gitPatchInputSchema = z.strictObject({
  /** A unified diff of one file, as rebuilt by the client from hunks or lines. */
  patch: z.string().min(1).max(5_000_000),
  /** Apply to the index (stage) rather than the working tree. */
  cached: z.boolean(),
  /** Apply in reverse (unstage or discard). */
  reverse: z.boolean(),
});
export type GitPatchInput = z.input<typeof gitPatchInputSchema>;

// ── Branches, tags, remotes ─────────────────────────────────────────────────

export const gitBranchSchema = z.object({
  name: z.string(),
  head: z.boolean(),
  hash: z.string(),
  upstream: z.string().nullable(),
  /** `gone` when the upstream branch was deleted on the remote. */
  upstreamGone: z.boolean(),
  ahead: z.number().int(),
  behind: z.number().int(),
  subject: z.string(),
  date: z.string(),
  /** Checked out in another worktree at this path. */
  worktreePath: z.string().nullable(),
});
export type GitBranch = z.infer<typeof gitBranchSchema>;

export const gitRemoteBranchSchema = z.object({
  /** e.g. `origin/main`. */
  name: z.string(),
  remote: z.string(),
  branch: z.string(),
  hash: z.string(),
  subject: z.string(),
  date: z.string(),
});
export type GitRemoteBranch = z.infer<typeof gitRemoteBranchSchema>;

export const gitTagSchema = z.object({
  name: z.string(),
  /** The commit the tag points to. */
  hash: z.string(),
  annotated: z.boolean(),
  subject: z.string(),
  date: z.string(),
});
export type GitTag = z.infer<typeof gitTagSchema>;

export const gitRefsSchema = z.object({
  branches: z.array(gitBranchSchema),
  remoteBranches: z.array(gitRemoteBranchSchema),
  tags: z.array(gitTagSchema),
});
export type GitRefs = z.infer<typeof gitRefsSchema>;

export const gitBranchCreateInputSchema = z.strictObject({
  name: gitRefNameSchema,
  startPoint: gitRevSchema.optional(),
  checkout: z.boolean().default(false),
});
export type GitBranchCreateInput = z.input<typeof gitBranchCreateInputSchema>;

export const gitCheckoutInputSchema = z.strictObject({
  /** A local branch, a remote branch (creates a tracking branch), a tag or a commit. */
  ref: gitRevSchema,
  /** For a remote branch: the local branch to create; defaults to its short name. */
  createLocal: gitRefNameSchema.optional(),
  /** Carry local changes across the switch (`--merge`) or throw them away (`--discard-changes`). */
  changes: z.enum(['keep', 'merge', 'discard']).default('keep'),
});
export type GitCheckoutInput = z.input<typeof gitCheckoutInputSchema>;

export const gitBranchRenameInputSchema = z.strictObject({
  from: gitRefNameSchema,
  to: gitRefNameSchema,
});
export type GitBranchRenameInput = z.input<typeof gitBranchRenameInputSchema>;

export const gitBranchDeleteInputSchema = z.strictObject({
  name: gitRefNameSchema,
  /** Delete even if not merged (`-D`). */
  force: z.boolean().default(false),
});
export type GitBranchDeleteInput = z.input<typeof gitBranchDeleteInputSchema>;

export const gitUpstreamInputSchema = z.strictObject({
  branch: gitRefNameSchema,
  /** e.g. `origin/main`; null removes the upstream. */
  upstream: gitRevSchema.nullable(),
});
export type GitUpstreamInput = z.input<typeof gitUpstreamInputSchema>;

export const gitMergeInputSchema = z.strictObject({
  ref: gitRevSchema,
  mode: z.enum(['ff', 'no-ff', 'ff-only', 'squash']).default('ff'),
  message: z.string().max(100_000).optional(),
});
export type GitMergeInput = z.input<typeof gitMergeInputSchema>;

export const gitTagCreateInputSchema = z.strictObject({
  name: gitRefNameSchema,
  ref: gitRevSchema.optional(),
  /** Present: annotated tag with this message. */
  message: z.string().max(100_000).optional(),
  force: z.boolean().default(false),
});
export type GitTagCreateInput = z.input<typeof gitTagCreateInputSchema>;

export const gitNameInputSchema = z.strictObject({ name: gitRefNameSchema });
export type GitNameInput = z.input<typeof gitNameInputSchema>;

export const gitRemoteSchema = z.object({
  name: z.string(),
  fetchUrl: z.string(),
  pushUrl: z.string(),
});
export type GitRemote = z.infer<typeof gitRemoteSchema>;

const remoteUrlSchema = gitCloneInputSchema.shape.url;

export const gitRemoteInputSchema = z.strictObject({
  name: gitRefNameSchema,
  url: remoteUrlSchema,
});
export type GitRemoteInput = z.input<typeof gitRemoteInputSchema>;

export const gitRemoteUpdateInputSchema = z.strictObject({
  name: gitRefNameSchema,
  newName: gitRefNameSchema.optional(),
  url: remoteUrlSchema.optional(),
});
export type GitRemoteUpdateInput = z.input<typeof gitRemoteUpdateInputSchema>;

// ── Network operations (run as jobs) ────────────────────────────────────────

export const gitFetchInputSchema = z.strictObject({
  /** Omitted: every remote. */
  remote: gitRefNameSchema.optional(),
  prune: z.boolean().default(true),
  tags: z.boolean().default(false),
});
export type GitFetchInput = z.input<typeof gitFetchInputSchema>;

export const gitPullInputSchema = z.strictObject({
  remote: gitRefNameSchema.optional(),
  branch: gitRefNameSchema.optional(),
  /** How to combine diverged histories; always explicit so git never asks. */
  mode: z.enum(['ff-only', 'merge', 'rebase']).default('ff-only'),
  autostash: z.boolean().default(false),
});
export type GitPullInput = z.input<typeof gitPullInputSchema>;

export const gitPushInputSchema = z.strictObject({
  remote: gitRefNameSchema.optional(),
  /** Local branch to push; default the current one. */
  branch: gitRefNameSchema.optional(),
  /** Remote branch name, when different from the local one. */
  remoteBranch: gitRefNameSchema.optional(),
  setUpstream: z.boolean().default(false),
  /** Overwrite the remote branch only if it is where we last saw it. */
  forceWithLease: z.boolean().default(false),
  tags: z.boolean().default(false),
  /** Delete the remote branch instead of pushing. */
  deleteRemote: z.boolean().default(false),
});
export type GitPushInput = z.input<typeof gitPushInputSchema>;

export const gitJobSchema = z.object({
  id: z.string(),
  repoId: z.string().nullable(),
  kind: z.enum(['clone', 'fetch', 'pull', 'push']),
  /** e.g. `git push origin main`, for display. */
  title: z.string(),
  status: z.enum(['running', 'succeeded', 'failed', 'cancelled']),
  /** Combined progress output, newest last; carriage-return updates collapsed. */
  output: z.string(),
  error: z.string().nullable(),
  startedAt: z.string(),
  finishedAt: z.string().nullable(),
  /** For a finished clone: the repository it added. */
  repo: gitRepoSchema.nullable(),
});
export type GitJob = z.infer<typeof gitJobSchema>;

// ── Worktrees ───────────────────────────────────────────────────────────────

export const gitWorktreeSchema = z.object({
  path: z.string(),
  head: z.string().nullable(),
  branch: z.string().nullable(),
  main: z.boolean(),
  bare: z.boolean(),
  detached: z.boolean(),
  locked: z.boolean(),
  lockReason: z.string().nullable(),
  prunable: z.boolean(),
});
export type GitWorktree = z.infer<typeof gitWorktreeSchema>;

export const gitWorktreeAddInputSchema = z.strictObject({
  path: absolutePathSchema,
  /** Existing branch to check out, or the new branch to create with `newBranch`. */
  branch: gitRefNameSchema.optional(),
  newBranch: z.boolean().default(false),
  startPoint: gitRevSchema.optional(),
  detach: z.boolean().default(false),
});
export type GitWorktreeAddInput = z.input<typeof gitWorktreeAddInputSchema>;

export const gitWorktreeRemoveInputSchema = z.strictObject({
  path: absolutePathSchema,
  force: z.boolean().default(false),
});
export type GitWorktreeRemoveInput = z.input<typeof gitWorktreeRemoveInputSchema>;

export const gitWorktreeLockInputSchema = z.strictObject({
  path: absolutePathSchema,
  locked: z.boolean(),
  reason: z.string().max(500).optional(),
});
export type GitWorktreeLockInput = z.input<typeof gitWorktreeLockInputSchema>;

// ── Stash ───────────────────────────────────────────────────────────────────

export const gitStashSchema = z.object({
  index: z.number().int(),
  /** `stash@{0}`. */
  ref: z.string(),
  hash: z.string(),
  message: z.string(),
  date: z.string(),
  /** Branch the stash was made on, when it can be read from the message. */
  branch: z.string().nullable(),
});
export type GitStash = z.infer<typeof gitStashSchema>;

export const gitStashPushInputSchema = z.strictObject({
  message: z.string().max(10_000).optional(),
  includeUntracked: z.boolean().default(false),
  keepIndex: z.boolean().default(false),
  /** Only these paths; empty for everything. */
  paths: z.array(gitPathSchema).max(10_000).default([]),
  /** Stash only what is staged. */
  staged: z.boolean().default(false),
});
export type GitStashPushInput = z.input<typeof gitStashPushInputSchema>;

export const gitStashApplyInputSchema = z.strictObject({
  index: z.number().int().min(0),
  pop: z.boolean().default(false),
  /** Also restore which changes were staged. */
  restoreIndex: z.boolean().default(false),
});
export type GitStashApplyInput = z.input<typeof gitStashApplyInputSchema>;

export const gitStashIndexInputSchema = z.strictObject({ index: z.number().int().min(0) });
export type GitStashIndexInput = z.input<typeof gitStashIndexInputSchema>;

export const gitStashBranchInputSchema = z.strictObject({
  index: z.number().int().min(0),
  name: gitRefNameSchema,
});
export type GitStashBranchInput = z.input<typeof gitStashBranchInputSchema>;

// ── History rewriting ───────────────────────────────────────────────────────

export const gitCherryPickInputSchema = z.strictObject({
  /** Applied in this order. */
  commits: z.array(gitRevSchema).min(1).max(500),
  /** Apply the changes without committing. */
  noCommit: z.boolean().default(false),
  /** Append "(cherry picked from commit …)". */
  recordOrigin: z.boolean().default(false),
  /** For merge commits: which parent is the mainline (1-based). */
  mainline: z.number().int().min(1).max(16).optional(),
});
export type GitCherryPickInput = z.input<typeof gitCherryPickInputSchema>;

export const gitRevertInputSchema = z.strictObject({
  commits: z.array(gitRevSchema).min(1).max(500),
  noCommit: z.boolean().default(false),
  mainline: z.number().int().min(1).max(16).optional(),
});
export type GitRevertInput = z.input<typeof gitRevertInputSchema>;

export const gitResetInputSchema = z.strictObject({
  ref: gitRevSchema,
  mode: z.enum(['soft', 'mixed', 'hard', 'keep']),
});
export type GitResetInput = z.input<typeof gitResetInputSchema>;

export const GIT_REBASE_ACTIONS = ['pick', 'reword', 'edit', 'squash', 'fixup', 'drop'] as const;
export const gitRebaseActionSchema = z.enum(GIT_REBASE_ACTIONS);
export type GitRebaseAction = z.infer<typeof gitRebaseActionSchema>;

export const gitRebaseStepSchema = z.strictObject({
  action: gitRebaseActionSchema,
  hash: gitShaSchema,
  /** New message for `reword`, or for the commit a `squash` group produces. */
  message: z.string().max(100_000).optional(),
});
export type GitRebaseStep = z.infer<typeof gitRebaseStepSchema>;

export const gitRebaseInputSchema = z.strictObject({
  /** Commits after this one are rewritten (`git rebase -i <base>`). */
  base: gitRevSchema,
  /** Replay onto a different commit (`--onto`). */
  onto: gitRevSchema.optional(),
  /** Oldest first, as in git's todo list. */
  steps: z.array(gitRebaseStepSchema).min(1).max(2000),
  autostash: z.boolean().default(false),
});
export type GitRebaseInput = z.input<typeof gitRebaseInputSchema>;

export const gitSimpleRebaseInputSchema = z.strictObject({
  /** Rebase the current branch onto this. */
  upstream: gitRevSchema,
  autostash: z.boolean().default(false),
});
export type GitSimpleRebaseInput = z.input<typeof gitSimpleRebaseInputSchema>;

export const gitOperationControlInputSchema = z.strictObject({
  action: z.enum(['continue', 'skip', 'abort']),
  /** Message for the commit that `continue` creates, when one is needed. */
  message: z.string().max(100_000).optional(),
});
export type GitOperationControlInput = z.input<typeof gitOperationControlInputSchema>;

// ── Conflicts and files ─────────────────────────────────────────────────────

export const gitConflictVersionsSchema = z.object({
  path: z.string(),
  /** Common ancestor, ours (HEAD), theirs (incoming); null when the side has no file. */
  base: z.string().nullable(),
  ours: z.string().nullable(),
  theirs: z.string().nullable(),
  /** The working-tree file, with conflict markers. */
  working: z.string().nullable(),
  binary: z.boolean(),
});
export type GitConflictVersions = z.infer<typeof gitConflictVersionsSchema>;

export const gitResolveInputSchema = z.strictObject({
  path: gitPathSchema,
  /** Take one side, or write `content` (the user's merge) and mark it resolved. */
  strategy: z.enum(['ours', 'theirs', 'content', 'mark-resolved', 'delete']),
  content: z.string().max(10_000_000).optional(),
});
export type GitResolveInput = z.input<typeof gitResolveInputSchema>;

export const gitFileContentSchema = z.object({
  path: z.string(),
  /** Null when the file is binary or does not exist. */
  content: z.string().nullable(),
  binary: z.boolean(),
  size: z.number().int(),
  /** SHA-1 of the bytes on disk; null when the file does not exist. Sent back on save to detect outside changes. */
  hash: z.string().nullable().default(null),
  /** False when the bytes are not valid UTF-8 — the text is shown read-only so saving cannot corrupt it. */
  utf8: z.boolean().default(true),
});
export type GitFileContent = z.infer<typeof gitFileContentSchema>;

export const gitFileWriteInputSchema = z.strictObject({
  path: gitPathSchema,
  content: z.string().max(10_000_000),
  /**
   * The hash the editor loaded. When given and the file on disk no longer has
   * it (changed by a checkout, pull, another editor…) the save is refused with
   * 409 instead of overwriting. `null` means "the file must not exist yet".
   */
  expectedHash: z.string().max(64).nullable().optional(),
});
export type GitFileWriteInput = z.input<typeof gitFileWriteInputSchema>;

export const gitFileSaveResultSchema = z.object({
  hash: z.string(),
  size: z.number().int(),
  status: gitStatusSchema,
});
export type GitFileSaveResult = z.infer<typeof gitFileSaveResultSchema>;

/** Every file in the working tree that git does not ignore (tracked and untracked). */
export const gitFileListSchema = z.object({
  files: z.array(z.string()),
  truncated: z.boolean(),
});
export type GitFileList = z.infer<typeof gitFileListSchema>;

export const gitFileRenameInputSchema = z.strictObject({
  from: gitPathSchema,
  to: gitPathSchema,
});
export type GitFileRenameInput = z.input<typeof gitFileRenameInputSchema>;

export const gitFileDeleteInputSchema = z.strictObject({ path: gitPathSchema });
export type GitFileDeleteInput = z.input<typeof gitFileDeleteInputSchema>;

/** Text search across the working tree (`git grep`). */
export const gitSearchQuerySchema = z.object({
  q: z.string().min(1).max(500),
  /** Extended regular expression instead of a literal string. */
  regex: z.enum(['0', '1']).optional(),
  /** Match case exactly (default: ignore case). */
  case: z.enum(['0', '1']).optional(),
  /** Whole words only. */
  word: z.enum(['0', '1']).optional(),
  /** Only files matching these comma-separated globs, e.g. `*.ts, src/**`. */
  include: z.string().max(500).optional(),
  /** Lines of context to return around each match (0–3). */
  context: z.enum(['0', '1', '2', '3']).optional(),
});
export type GitSearchQuery = z.infer<typeof gitSearchQuerySchema>;

export const gitSearchMatchSchema = z.object({
  path: z.string(),
  /** 1-based line and column of the first match on the line. */
  line: z.number().int(),
  column: z.number().int(),
  /** The line's text, cut to a sensible length. */
  text: z.string(),
  /** Up to `context` lines just before and after it, nearest last / first. */
  before: z.array(z.string()).default([]),
  after: z.array(z.string()).default([]),
});
export type GitSearchMatch = z.infer<typeof gitSearchMatchSchema>;

export const gitSearchResultSchema = z.object({
  matches: z.array(gitSearchMatchSchema),
  fileCount: z.number().int(),
  /** More matches exist than were returned. */
  truncated: z.boolean(),
});
export type GitSearchResult = z.infer<typeof gitSearchResultSchema>;

// ── Results ─────────────────────────────────────────────────────────────────

/**
 * Result of a command that changes the repository. A command that stops for
 * the user (conflicts, an `edit` step) is not an error: `stopped` is set and the
 * status says which operation waits.
 */
export const gitActionResultSchema = z.object({
  output: z.string(),
  stopped: z.boolean(),
  status: gitStatusSchema,
});
export type GitActionResult = z.infer<typeof gitActionResultSchema>;

export const gitConfigIdentitySchema = z.object({
  name: z.string().nullable(),
  email: z.string().nullable(),
  /** Where the effective values come from. */
  scope: z.enum(['repository', 'global', 'none']),
});
export type GitConfigIdentity = z.infer<typeof gitConfigIdentitySchema>;

export const gitIdentityInputSchema = z.strictObject({
  name: z.string().trim().min(1).max(200),
  email: z.string().trim().min(1).max(320),
  scope: z.enum(['repository', 'global']),
});
export type GitIdentityInput = z.input<typeof gitIdentityInputSchema>;
