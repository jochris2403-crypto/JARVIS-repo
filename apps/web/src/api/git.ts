import {
  API_PREFIX,
  gitActionResultSchema,
  gitCommitDetailSchema,
  gitConfigIdentitySchema,
  gitConflictVersionsSchema,
  gitDiffSchema,
  gitFileContentSchema,
  gitBrowseResultSchema,
  gitInfoSchema,
  gitJobSchema,
  gitLogSchema,
  gitRefsSchema,
  gitRemoteSchema,
  gitRepoSchema,
  gitStashSchema,
  gitStatusSchema,
  gitWorktreeSchema,
  type GitActionResult,
  type GitBranchCreateInput,
  type GitBranchDeleteInput,
  type GitBranchRenameInput,
  type GitCheckoutInput,
  type GitCherryPickInput,
  type GitCloneInput,
  type GitCommitDetail,
  type GitCommitInput,
  type GitConfigIdentity,
  type GitConflictVersions,
  type GitDiff,
  type GitFetchInput,
  type GitFileContent,
  type GitFileDeleteInput,
  type GitFileList,
  type GitFileRenameInput,
  type GitFileSaveResult,
  type GitFileWriteInput,
  type GitSearchResult,
  gitFileListSchema,
  gitFileSaveResultSchema,
  gitSearchResultSchema,
  type GitIdentityInput,
  type GitBrowseResult,
  type GitInfo,
  type GitJob,
  type GitLog,
  type GitMergeInput,
  type GitOperationControlInput,
  type GitPatchInput,
  type GitPathsInput,
  type GitPullInput,
  type GitPushInput,
  type GitRebaseInput,
  type GitRefs,
  type GitRemote,
  type GitRemoteInput,
  type GitRemoteUpdateInput,
  type GitRepo,
  type GitRepoAddInput,
  type GitResetInput,
  type GitResolveInput,
  type GitRevertInput,
  type GitSimpleRebaseInput,
  type GitStash,
  type GitStashApplyInput,
  type GitStashBranchInput,
  type GitStashPushInput,
  type GitStatus,
  type GitTagCreateInput,
  type GitUpstreamInput,
  type GitWorktree,
  type GitWorktreeAddInput,
  type GitWorktreeLockInput,
  type GitWorktreeRemoveInput,
} from '@jarvis/shared';
import { z } from 'zod';
import { apiRequest } from './client';

/** A repository and, optionally, which of its worktrees to act on. */
export interface RepoTarget {
  repoId: string;
  worktree?: string | null;
}

/** Local git commands can be slow on big repositories; network ones run as jobs. */
const GIT_TIMEOUT_MS = 120_000;

/**
 * The target of files opened outside the repositories (Zoho Services' deployments):
 * their path is absolute, and they are read and saved through `/zoho/files`.
 */
export const EXTERNAL_FILES_REPO = 'external-files';
export const isExternalTarget = (target: RepoTarget) => target.repoId === EXTERNAL_FILES_REPO;

function url(
  target: RepoTarget,
  sub: string,
  query: Record<string, string | number | undefined> = {},
) {
  if (isExternalTarget(target)) {
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(query))
      if (v !== undefined && v !== '') params.set(k, String(v));
    const qs = params.toString();
    return `/zoho/files${sub}${qs ? `?${qs}` : ''}`;
  }
  const params = new URLSearchParams();
  if (target.worktree) params.set('worktree', target.worktree);
  for (const [k, v] of Object.entries(query))
    if (v !== undefined && v !== '') params.set(k, String(v));
  const qs = params.toString();
  return `/git/repos/${target.repoId}${sub}${qs ? `?${qs}` : ''}`;
}

/** Address of a working-tree file's bytes (images, PDFs, media), for `src` attributes and fetch. */
export function rawFileUrl(target: RepoTarget, path: string): string {
  return `${API_PREFIX}${url(target, '/raw', { path })}`;
}

const action = (target: RepoTarget, sub: string, body: unknown = {}): Promise<GitActionResult> =>
  apiRequest(url(target, sub), {
    method: 'POST',
    body,
    schema: gitActionResultSchema,
    timeoutMs: GIT_TIMEOUT_MS,
  });

const job = (target: RepoTarget, sub: string, body: unknown): Promise<GitJob> =>
  apiRequest(url(target, sub), { method: 'POST', body, schema: gitJobSchema });

// Environment and repositories
export const fetchGitInfo = (): Promise<GitInfo> =>
  apiRequest('/git/info', { schema: gitInfoSchema });
export const fetchRepos = (): Promise<GitRepo[]> =>
  apiRequest('/git/repos', { schema: z.array(gitRepoSchema) });
/** The folders inside a folder on the server (its home when left out), to pick a path. */
export const browseFolders = (path?: string, signal?: AbortSignal): Promise<GitBrowseResult> =>
  apiRequest(`/git/browse${path ? `?path=${encodeURIComponent(path)}` : ''}`, {
    schema: gitBrowseResultSchema,
    signal,
  });
/** Git repositories inside a folder, with the id of those already in the list. */
export const fetchNestedRepos = (repoId: string) =>
  apiRequest(`/git/repos/${encodeURIComponent(repoId)}/nested`, {
    schema: z.array(
      z.object({ path: z.string(), name: z.string(), repoId: z.string().nullable() }),
    ),
  });
export const addRepo = (input: GitRepoAddInput): Promise<GitRepo> =>
  apiRequest('/git/repos', {
    method: 'POST',
    body: input,
    schema: gitRepoSchema,
    timeoutMs: GIT_TIMEOUT_MS,
  });
export const cloneRepo = (input: GitCloneInput): Promise<GitJob> =>
  apiRequest('/git/repos/clone', { method: 'POST', body: input, schema: gitJobSchema });
export const renameRepo = (id: string, name: string): Promise<GitRepo> =>
  apiRequest(`/git/repos/${id}`, { method: 'PATCH', body: { name }, schema: gitRepoSchema });
export async function removeRepo(id: string): Promise<void> {
  await apiRequest(`/git/repos/${id}`, {
    method: 'DELETE',
    schema: z.object({ deleted: z.literal(true) }),
  });
}

// Jobs
export const fetchJob = (id: string): Promise<GitJob> =>
  apiRequest(`/git/jobs/${id}`, { schema: gitJobSchema });
export const cancelJob = (id: string): Promise<GitJob> =>
  apiRequest(`/git/jobs/${id}/cancel`, { method: 'POST', schema: gitJobSchema });

// Status, index, files
export const fetchStatus = (t: RepoTarget, signal?: AbortSignal): Promise<GitStatus> =>
  apiRequest(url(t, '/status'), { schema: gitStatusSchema, signal, timeoutMs: GIT_TIMEOUT_MS });
export const stagePaths = (t: RepoTarget, input: GitPathsInput) => action(t, '/stage', input);
export const unstagePaths = (t: RepoTarget, input: GitPathsInput) => action(t, '/unstage', input);
export const discardPaths = (t: RepoTarget, input: GitPathsInput) => action(t, '/discard', input);
export const applyPatch = (t: RepoTarget, input: GitPatchInput) => action(t, '/apply-patch', input);

export interface DiffRequest {
  source: 'unstaged' | 'staged' | 'worktree' | 'commit' | 'range';
  path?: string;
  commit?: string;
  from?: string;
  to?: string;
  ignoreWhitespace?: boolean;
  context?: number;
  mergeBase?: boolean;
}

export const fetchDiff = (
  t: RepoTarget,
  req: DiffRequest,
  signal?: AbortSignal,
): Promise<GitDiff> =>
  apiRequest(
    url(t, '/diff', {
      source: req.source,
      path: req.path,
      commit: req.commit,
      from: req.from,
      to: req.to,
      ignoreWhitespace: req.ignoreWhitespace ? '1' : undefined,
      context: req.context,
      mergeBase: req.mergeBase ? '1' : undefined,
    }),
    { schema: gitDiffSchema, signal, timeoutMs: GIT_TIMEOUT_MS },
  );
const externalSaveSchema = z.object({ hash: z.string(), size: z.number().int() });
export const fetchFile = (t: RepoTarget, path: string): Promise<GitFileContent> =>
  apiRequest(url(t, '/file', { path }), { schema: gitFileContentSchema });
/** Saves a file. With `expectedHash`, refuses (409) if the file changed on disk since it was read. */
export const saveFile = (t: RepoTarget, input: GitFileWriteInput): Promise<GitFileSaveResult> =>
  isExternalTarget(t)
    ? apiRequest(url(t, '/file'), {
        method: 'PUT',
        body: input,
        schema: externalSaveSchema,
        timeoutMs: GIT_TIMEOUT_MS,
      }).then((r) => ({ ...r, status: null as unknown as GitFileSaveResult['status'] }))
    : apiRequest(url(t, '/file'), {
        method: 'PUT',
        body: input,
        schema: gitFileSaveResultSchema,
        timeoutMs: GIT_TIMEOUT_MS,
      });
export const listFiles = (t: RepoTarget, signal?: AbortSignal): Promise<GitFileList> =>
  apiRequest(url(t, '/files'), { schema: gitFileListSchema, signal, timeoutMs: GIT_TIMEOUT_MS });
export const renameFile = (t: RepoTarget, input: GitFileRenameInput) =>
  action(t, '/files/rename', input);
export const deleteFile = (t: RepoTarget, input: GitFileDeleteInput) =>
  action(t, '/files/delete', input);

export interface SearchRequest {
  q: string;
  regex?: boolean;
  matchCase?: boolean;
  word?: boolean;
  include?: string;
  /** Lines of context around each match (0–3). */
  context?: number;
}
export const searchFiles = (
  t: RepoTarget,
  req: SearchRequest,
  signal?: AbortSignal,
): Promise<GitSearchResult> =>
  apiRequest(
    url(t, '/search', {
      q: req.q,
      regex: req.regex ? '1' : undefined,
      case: req.matchCase ? '1' : undefined,
      word: req.word ? '1' : undefined,
      include: req.include || undefined,
      context: req.context ? String(Math.min(3, req.context)) : undefined,
    }),
    { schema: gitSearchResultSchema, signal, timeoutMs: GIT_TIMEOUT_MS },
  );

// Commits
export const commit = (t: RepoTarget, input: GitCommitInput) => action(t, '/commit', input);

export interface LogRequest {
  rev?: string;
  all?: boolean;
  limit?: number;
  skip?: number;
  path?: string;
  grep?: string;
  author?: string;
  firstParent?: boolean;
  noMerges?: boolean;
}

export const fetchLog = (
  t: RepoTarget,
  req: LogRequest = {},
  signal?: AbortSignal,
): Promise<GitLog> =>
  apiRequest(
    url(t, '/log', {
      rev: req.rev,
      all: req.all ? '1' : undefined,
      limit: req.limit,
      skip: req.skip,
      path: req.path,
      grep: req.grep,
      author: req.author,
      firstParent: req.firstParent ? '1' : undefined,
      noMerges: req.noMerges ? '1' : undefined,
    }),
    { schema: gitLogSchema, signal, timeoutMs: GIT_TIMEOUT_MS },
  );
export const fetchCommit = (
  t: RepoTarget,
  rev: string,
  signal?: AbortSignal,
): Promise<GitCommitDetail> =>
  apiRequest(url(t, `/commits/${encodeURIComponent(rev)}`), {
    schema: gitCommitDetailSchema,
    signal,
  });
export const fetchIdentity = (t: RepoTarget): Promise<GitConfigIdentity> =>
  apiRequest(url(t, '/identity'), { schema: gitConfigIdentitySchema });
export const saveIdentity = (t: RepoTarget, input: GitIdentityInput): Promise<GitConfigIdentity> =>
  apiRequest(url(t, '/identity'), { method: 'PUT', body: input, schema: gitConfigIdentitySchema });

// Branches and tags
export const fetchRefs = (t: RepoTarget, signal?: AbortSignal): Promise<GitRefs> =>
  apiRequest(url(t, '/refs'), { schema: gitRefsSchema, signal });
export const createBranch = (t: RepoTarget, input: GitBranchCreateInput) =>
  action(t, '/branches', input);
export const renameBranch = (t: RepoTarget, input: GitBranchRenameInput) =>
  action(t, '/branches/rename', input);
export const deleteBranch = (t: RepoTarget, input: GitBranchDeleteInput) =>
  action(t, '/branches/delete', input);
export const setUpstream = (t: RepoTarget, input: GitUpstreamInput) =>
  action(t, '/branches/upstream', input);
export const checkout = (t: RepoTarget, input: GitCheckoutInput) => action(t, '/checkout', input);
export const merge = (t: RepoTarget, input: GitMergeInput) => action(t, '/merge', input);
export const createTag = (t: RepoTarget, input: GitTagCreateInput) => action(t, '/tags', input);
export const deleteTag = (t: RepoTarget, name: string) => action(t, '/tags/delete', { name });
export const pushTag = (t: RepoTarget, remote: string, tag: string, remove = false) =>
  job(t, '/tags/push', { remote, tag, delete: remove });

// Remotes and network
export const fetchRemotes = (t: RepoTarget): Promise<GitRemote[]> =>
  apiRequest(url(t, '/remotes'), { schema: z.array(gitRemoteSchema) });
export const addRemote = (t: RepoTarget, input: GitRemoteInput): Promise<GitRemote[]> =>
  apiRequest(url(t, '/remotes'), { method: 'POST', body: input, schema: z.array(gitRemoteSchema) });
export const updateRemote = (t: RepoTarget, input: GitRemoteUpdateInput): Promise<GitRemote[]> =>
  apiRequest(url(t, '/remotes'), {
    method: 'PATCH',
    body: input,
    schema: z.array(gitRemoteSchema),
  });
export const removeRemote = (t: RepoTarget, name: string): Promise<GitRemote[]> =>
  apiRequest(url(t, '/remotes/delete'), {
    method: 'POST',
    body: { name },
    schema: z.array(gitRemoteSchema),
  });
export const startFetch = (t: RepoTarget, input: GitFetchInput) => job(t, '/fetch', input);
export const startPull = (t: RepoTarget, input: GitPullInput) => job(t, '/pull', input);
export const startPush = (t: RepoTarget, input: GitPushInput) => job(t, '/push', input);

// Worktrees
const worktreesSchema = z.array(gitWorktreeSchema);
export const fetchWorktrees = (t: RepoTarget): Promise<GitWorktree[]> =>
  apiRequest(url({ repoId: t.repoId }, '/worktrees'), { schema: worktreesSchema });
export const addWorktree = (t: RepoTarget, input: GitWorktreeAddInput): Promise<GitWorktree[]> =>
  apiRequest(url({ repoId: t.repoId }, '/worktrees'), {
    method: 'POST',
    body: input,
    schema: worktreesSchema,
    timeoutMs: GIT_TIMEOUT_MS,
  });
export const removeWorktree = (
  t: RepoTarget,
  input: GitWorktreeRemoveInput,
): Promise<GitWorktree[]> =>
  apiRequest(url({ repoId: t.repoId }, '/worktrees/remove'), {
    method: 'POST',
    body: input,
    schema: worktreesSchema,
  });
export const lockWorktree = (t: RepoTarget, input: GitWorktreeLockInput): Promise<GitWorktree[]> =>
  apiRequest(url({ repoId: t.repoId }, '/worktrees/lock'), {
    method: 'POST',
    body: input,
    schema: worktreesSchema,
  });
export const pruneWorktrees = (t: RepoTarget): Promise<GitWorktree[]> =>
  apiRequest(url({ repoId: t.repoId }, '/worktrees/prune'), {
    method: 'POST',
    body: {},
    schema: worktreesSchema,
  });

// Stash
export const fetchStashes = (t: RepoTarget): Promise<GitStash[]> =>
  apiRequest(url(t, '/stashes'), { schema: z.array(gitStashSchema) });
export const stashPush = (t: RepoTarget, input: GitStashPushInput) => action(t, '/stashes', input);
export const stashApply = (t: RepoTarget, input: GitStashApplyInput) =>
  action(t, '/stashes/apply', input);
export const stashDrop = (t: RepoTarget, index: number) => action(t, '/stashes/drop', { index });
export const stashClear = (t: RepoTarget) => action(t, '/stashes/clear');
export const stashBranch = (t: RepoTarget, input: GitStashBranchInput) =>
  action(t, '/stashes/branch', input);

// History rewriting
export const cherryPick = (t: RepoTarget, input: GitCherryPickInput) =>
  action(t, '/cherry-pick', input);
export const revert = (t: RepoTarget, input: GitRevertInput) => action(t, '/revert', input);
export const reset = (t: RepoTarget, input: GitResetInput) => action(t, '/reset', input);
export const rebase = (t: RepoTarget, input: GitSimpleRebaseInput) => action(t, '/rebase', input);
export const interactiveRebase = (t: RepoTarget, input: GitRebaseInput) =>
  action(t, '/rebase/interactive', input);
export const controlOperation = (t: RepoTarget, input: GitOperationControlInput) =>
  action(t, '/operation', input);
export const fetchConflict = (t: RepoTarget, path: string): Promise<GitConflictVersions> =>
  apiRequest(url(t, '/conflict', { path }), { schema: gitConflictVersionsSchema });
export const resolveConflict = (t: RepoTarget, input: GitResolveInput) =>
  action(t, '/resolve', input);
