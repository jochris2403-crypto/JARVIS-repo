import type { GitActionResult, GitInfo, GitJob, GitRepo, GitStatus } from '@jarvis/shared';
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import * as api from '@/api/git';
import type { RepoTarget } from '@/api/git';
import { errorMessage } from '@/lib/errors';
import { notify } from '@/lib/notify';

type LoadStatus = 'idle' | 'loading' | 'ready' | 'error';

/**
 * E.D.I.T.H. and F.R.I.D.A.Y. each keep their own folder: FRIDAY can have a plain
 * workspace folder open while EDITH works on a Git repository (for example one cloned
 * inside that folder). Other modules leave the choice as it is.
 */
export type RepoView = 'friday' | 'edith';

export function viewOfPath(pathname: string): RepoView | null {
  if (pathname === '/edith' || pathname.startsWith('/edith/')) return 'edith';
  if (pathname === '/friday' || pathname.startsWith('/friday/')) return 'friday';
  return null;
}

export type DiffLayout = 'vertical' | 'horizontal';
/** `create` is F.R.I.D.A.Y.'s "New folder": the folder only, no `git init`. */
export type RepoDialog =
  { mode: 'add' } | { mode: 'clone' } | { mode: 'init' } | { mode: 'create' };

interface EdithState {
  info: GitInfo | null;
  repos: GitRepo[];
  reposStatus: LoadStatus;
  reposError: string | null;
  /** The repository of the module on screen: `edithRepoId` in EDITH, else `fridayRepoId`. */
  activeRepoId: string | null;
  /** Persisted: each module's own folder, and the worktree chosen per repository. */
  fridayRepoId: string | null;
  edithRepoId: string | null;
  view: RepoView;
  worktreeByRepo: Record<string, string | null>;

  status: GitStatus | null;
  /** Which repository/worktree `status` belongs to. */
  statusKey: string | null;
  statusLoading: boolean;
  statusError: string | null;
  /** Bumped after every change, so views that show refs, logs or stashes reload. */
  version: number;
  /** Commands that change the repository and have not finished yet. */
  busy: number;

  jobs: GitJob[];
  repoDialog: RepoDialog | null;
  statusBoardOpen: boolean;
  /** Hand-off from History to Interactive Rebase: rewrite the commits after this one. */
  rebaseBase: string | null;
  /** How diffs are laid out: stacked (unified) or side by side. Remembered. */
  diffLayout: DiffLayout;

  loadInfo: () => Promise<void>;
  loadRepos: () => Promise<void>;
  /** Chooses the repository of the module on screen. */
  select: (repoId: string | null) => void;
  /** Chooses a module's repository, whether or not it is on screen. */
  selectFor: (view: RepoView, repoId: string | null) => void;
  /** Called on navigation: puts that module's repository on screen. */
  setView: (view: RepoView) => void;
  selectWorktree: (path: string | null) => void;
  refreshStatus: (options?: { quiet?: boolean }) => Promise<void>;
  /** Runs a command against the active target; the result's status replaces the current one. */
  run: (
    command: (target: RepoTarget) => Promise<GitActionResult>,
    messages?: { success?: string; stopped?: string },
  ) => Promise<GitActionResult | null>;
  /** Runs anything that changes the repo but returns something else (e.g. worktree list). */
  mutate: <T>(command: (target: RepoTarget) => Promise<T>, success?: string) => Promise<T | null>;
  startJob: (start: (target: RepoTarget) => Promise<GitJob>) => Promise<GitJob | null>;
  trackJob: (job: GitJob) => Promise<GitJob>;
  cancelJob: (id: string) => Promise<void>;
  dismissJob: (id: string) => void;
  openRepoDialog: (dialog: RepoDialog | null) => void;
  setStatusBoardOpen: (open: boolean) => void;
  setRebaseBase: (rev: string | null) => void;
  setDiffLayout: (layout: DiffLayout) => void;
  /** Adds a repository to the list and opens it, unless `select` is false. */
  repoAdded: (repo: GitRepo, options?: { select?: boolean }) => void;
  repoRemoved: (id: string) => void;
}

export const keyOf = (target: RepoTarget | null) =>
  target ? `${target.repoId}:${target.worktree ?? ''}` : null;

export function selectTarget(
  s: Pick<EdithState, 'activeRepoId' | 'worktreeByRepo'>,
): RepoTarget | null {
  return s.activeRepoId
    ? { repoId: s.activeRepoId, worktree: s.worktreeByRepo[s.activeRepoId] ?? null }
    : null;
}

export const selectActiveRepo = (s: EdithState): GitRepo | undefined =>
  s.repos.find((r) => r.id === s.activeRepoId);

/** F.R.I.D.A.Y.'s folder, even while E.D.I.T.H. is on screen (editor tabs, terminals, extensions). */
export function selectFridayTarget(
  s: Pick<EdithState, 'fridayRepoId' | 'worktreeByRepo'>,
): RepoTarget | null {
  return s.fridayRepoId
    ? { repoId: s.fridayRepoId, worktree: s.worktreeByRepo[s.fridayRepoId] ?? null }
    : null;
}

const slotOf = (view: RepoView) => (view === 'edith' ? 'edithRepoId' : 'fridayRepoId');

/**
 * EDITH's repository when none is chosen yet: FRIDAY's folder when it has Git, else a
 * Git repository inside that folder, else the first Git repository.
 */
function defaultEdithRepo(repos: GitRepo[], fridayRepoId: string | null): string | null {
  const usable = repos.filter((r) => r.available && r.git);
  const friday = repos.find((r) => r.id === fridayRepoId);
  if (friday && usable.includes(friday)) return friday.id;
  const inside = friday
    ? usable.find((r) => r.path.startsWith(friday.path.replace(/[\\/]+$/, '') + '/'))
    : undefined;
  return (inside ?? usable[0] ?? repos[0])?.id ?? null;
}

const initialView = (): RepoView =>
  (typeof window !== 'undefined' && viewOfPath(window.location.pathname)) || 'friday';

let statusAbort: AbortController | undefined;
const JOB_POLL_MS = 400;

export const useEdithStore = create<EdithState>()(
  persist(
    (set, get) => ({
      info: null,
      repos: [],
      reposStatus: 'idle',
      reposError: null,
      activeRepoId: null,
      fridayRepoId: null,
      edithRepoId: null,
      view: initialView(),
      worktreeByRepo: {},
      status: null,
      statusKey: null,
      statusLoading: false,
      statusError: null,
      version: 0,
      busy: 0,
      jobs: [],
      repoDialog: null,
      statusBoardOpen: false,
      rebaseBase: null,
      diffLayout: 'vertical',

      loadInfo: async () => {
        try {
          set({ info: await api.fetchGitInfo() });
        } catch {
          // The workspace shows the server's own offline state.
        }
      },

      loadRepos: async () => {
        set((s) => ({ reposStatus: s.repos.length ? s.reposStatus : 'loading', reposError: null }));
        try {
          const repos = await api.fetchRepos();
          const { activeRepoId, view } = get();
          const has = (id: string | null) => !!id && repos.some((r) => r.id === id);
          const fridayRepoId = has(get().fridayRepoId)
            ? get().fridayRepoId
            : (repos[0]?.id ?? null);
          const edithRepoId = has(get().edithRepoId)
            ? get().edithRepoId
            : defaultEdithRepo(repos, fridayRepoId);
          const next = view === 'edith' ? edithRepoId : fridayRepoId;
          set({ repos, reposStatus: 'ready', fridayRepoId, edithRepoId, activeRepoId: next });
          if (next !== activeRepoId) set({ status: null, statusKey: null });
        } catch (error) {
          set({ reposStatus: 'error', reposError: errorMessage(error) });
        }
      },

      select: (repoId) => get().selectFor(get().view, repoId),

      selectFor: (view, repoId) => {
        set({ [slotOf(view)]: repoId } as Partial<EdithState>);
        if (view !== get().view || repoId === get().activeRepoId) return;
        statusAbort?.abort();
        set({ activeRepoId: repoId, status: null, statusKey: null, statusError: null });
        void get().refreshStatus();
      },

      setView: (view) => {
        if (view === get().view) return;
        set({ view });
        const { repos, fridayRepoId } = get();
        let repoId = get()[slotOf(view)];
        if (view === 'edith' && !repoId && get().reposStatus === 'ready') {
          repoId = defaultEdithRepo(repos, fridayRepoId);
          set({ edithRepoId: repoId });
        }
        if (repoId === get().activeRepoId) return;
        statusAbort?.abort();
        set({ activeRepoId: repoId, status: null, statusKey: null, statusError: null });
        if (repoId) void get().refreshStatus();
      },

      selectWorktree: (path) => {
        const { activeRepoId, worktreeByRepo } = get();
        if (!activeRepoId) return;
        const repo = get().repos.find((r) => r.id === activeRepoId);
        const value = path && repo && path !== repo.path ? path : null;
        statusAbort?.abort();
        set({
          worktreeByRepo: { ...worktreeByRepo, [activeRepoId]: value },
          status: null,
          statusKey: null,
          version: get().version + 1,
        });
        void get().refreshStatus();
      },

      refreshStatus: async ({ quiet = false } = {}) => {
        const target = selectTarget(get());
        if (!target) return;
        const repo = get().repos.find((r) => r.id === target.repoId);
        if (repo && !repo.available) return;
        // A poll never interrupts a command, and never overlaps another read.
        if (quiet && (get().busy > 0 || get().statusLoading)) return;
        statusAbort?.abort();
        const controller = new AbortController();
        statusAbort = controller;
        if (!quiet) set({ statusLoading: true });
        try {
          const status = await api.fetchStatus(target, controller.signal);
          if (controller.signal.aborted || keyOf(selectTarget(get())) !== keyOf(target)) return;
          set({ status, statusKey: keyOf(target), statusError: null, statusLoading: false });
        } catch (error) {
          if (controller.signal.aborted) return;
          const message = errorMessage(error);
          set({ statusError: message, statusLoading: false });
          // The chosen worktree may have been removed elsewhere: fall back to the main one.
          if (target.worktree && /worktree/i.test(message)) get().selectWorktree(null);
        }
      },

      run: async (command, messages = {}) => {
        const target = selectTarget(get());
        if (!target) return null;
        set((s) => ({ busy: s.busy + 1 }));
        try {
          const result = await command(target);
          if (keyOf(selectTarget(get())) === keyOf(target)) {
            set({ status: result.status, statusKey: keyOf(target), statusError: null });
          }
          if (result.stopped) {
            notify('warning', messages.stopped ?? stoppedTitle(result.status), {
              description: 'Resolve what is needed in Changes, then continue — or abort.',
            });
          } else if (messages.success) notify('success', messages.success);
          return result;
        } catch (error) {
          notify('error', 'Git refused', { description: errorMessage(error) });
          void get().refreshStatus({ quiet: true });
          return null;
        } finally {
          set((s) => ({ busy: s.busy - 1, version: s.version + 1 }));
        }
      },

      mutate: async (command, success) => {
        const target = selectTarget(get());
        if (!target) return null;
        set((s) => ({ busy: s.busy + 1 }));
        try {
          const value = await command(target);
          if (success) notify('success', success);
          return value;
        } catch (error) {
          notify('error', 'Git refused', { description: errorMessage(error) });
          return null;
        } finally {
          set((s) => ({ busy: s.busy - 1, version: s.version + 1 }));
          void get().refreshStatus({ quiet: true });
        }
      },

      startJob: async (start) => {
        const target = selectTarget(get());
        if (!target) return null;
        try {
          const job = await start(target);
          return await get().trackJob(job);
        } catch (error) {
          notify('error', 'Git refused', { description: errorMessage(error) });
          return null;
        }
      },

      trackJob: async (job) => {
        set((s) => ({ jobs: [job, ...s.jobs.filter((j) => j.id !== job.id)].slice(0, 8) }));
        let current = job;
        while (current.status === 'running') {
          await new Promise((r) => setTimeout(r, JOB_POLL_MS));
          try {
            current = await api.fetchJob(job.id);
          } catch (error) {
            notify('error', 'Lost track of a Git command', { description: errorMessage(error) });
            break;
          }
          const snapshot = current;
          set((s) => ({ jobs: s.jobs.map((j) => (j.id === snapshot.id ? snapshot : j)) }));
        }
        if (current.status === 'succeeded') notify('success', `Done: ${current.title}`);
        else if (current.status === 'failed') {
          notify('error', `Failed: ${current.title}`, { description: current.error ?? undefined });
        }
        set((s) => ({ version: s.version + 1 }));
        void get().refreshStatus({ quiet: true });
        return current;
      },

      cancelJob: async (id) => {
        try {
          const job = await api.cancelJob(id);
          set((s) => ({ jobs: s.jobs.map((j) => (j.id === id ? job : j)) }));
        } catch (error) {
          notify('error', 'Could not cancel', { description: errorMessage(error) });
        }
      },

      dismissJob: (id) => set((s) => ({ jobs: s.jobs.filter((j) => j.id !== id) })),
      openRepoDialog: (repoDialog) => set({ repoDialog }),
      setStatusBoardOpen: (statusBoardOpen) => set({ statusBoardOpen }),
      setRebaseBase: (rebaseBase) => set({ rebaseBase }),
      setDiffLayout: (diffLayout) => set({ diffLayout }),

      repoAdded: (repo, { select = true } = {}) => {
        set((s) => ({
          repos: [...s.repos.filter((r) => r.id !== repo.id), repo].sort((a, b) =>
            a.name.localeCompare(b.name),
          ),
          reposStatus: 'ready',
        }));
        if (select) get().select(repo.id);
      },

      repoRemoved: (id) => {
        const repos = get().repos.filter((r) => r.id !== id);
        set({ repos });
        if (get().fridayRepoId === id) get().selectFor('friday', repos[0]?.id ?? null);
        if (get().edithRepoId === id) {
          get().selectFor('edith', defaultEdithRepo(repos, get().fridayRepoId));
        }
      },
    }),
    {
      name: 'stark.edith',
      version: 2,
      storage: createJSONStorage(() => localStorage),
      partialize: ({ fridayRepoId, edithRepoId, worktreeByRepo, diffLayout }) => ({
        fridayRepoId,
        edithRepoId,
        worktreeByRepo,
        diffLayout,
      }),
      // Version 1 had one repository for both modules: it becomes FRIDAY's folder.
      migrate: (persisted, version) => {
        const old = (persisted ?? {}) as Record<string, unknown>;
        if (version < 2) {
          const { activeRepoId, ...rest } = old;
          return { ...rest, fridayRepoId: activeRepoId ?? null, edithRepoId: null };
        }
        return old;
      },
      merge: (persisted, current) => {
        const state = { ...current, ...(persisted as Partial<EdithState>) };
        return {
          ...state,
          activeRepoId: state.view === 'edith' ? state.edithRepoId : state.fridayRepoId,
        };
      },
    },
  ),
);

function stoppedTitle(status: GitStatus): string {
  const conflicts = status.entries.filter((e) => e.kind === 'conflict').length;
  if (status.operation === 'rebase' && conflicts === 0) return 'Rebase paused for you';
  const op = status.operation ?? 'The command';
  return conflicts
    ? `${capitalize(op)} stopped: ${conflicts} conflicted file${conflicts === 1 ? '' : 's'}`
    : `${capitalize(op)} is waiting`;
}

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** The active repository/worktree status, only if it belongs to what is on screen. */
export function useActiveStatus(): GitStatus | null {
  return useEdithStore((s) => (s.statusKey === keyOf(selectTarget(s)) ? s.status : null));
}

/** Whether the repository behind a target has Git: a plain folder has no HEAD, history or blame. */
export function isGitTarget(target: { repoId: string } | null | undefined): boolean {
  if (!target) return false;
  return useEdithStore.getState().repos.find((r) => r.id === target.repoId)?.git ?? false;
}
