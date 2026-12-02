import type { GitActionResult, GitInfo, GitJob, GitRepo, GitStatus } from '@jarvis/shared';
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import * as api from '@/api/git';
import type { RepoTarget } from '@/api/git';
import { errorMessage } from '@/lib/errors';
import { notify } from '@/lib/notify';

type LoadStatus = 'idle' | 'loading' | 'ready' | 'error';

export type DiffLayout = 'vertical' | 'horizontal';
export type RepoDialog = { mode: 'add' } | { mode: 'clone' } | { mode: 'init' };

interface EdithState {
  info: GitInfo | null;
  repos: GitRepo[];
  reposStatus: LoadStatus;
  reposError: string | null;
  /** Persisted: the repository on screen, and the worktree chosen per repository. */
  activeRepoId: string | null;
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
  select: (repoId: string | null) => void;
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
  repoAdded: (repo: GitRepo) => void;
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
          const { activeRepoId } = get();
          const stillThere = repos.some((r) => r.id === activeRepoId);
          set({
            repos,
            reposStatus: 'ready',
            activeRepoId: stillThere ? activeRepoId : (repos[0]?.id ?? null),
          });
          if (!stillThere) set({ status: null, statusKey: null });
        } catch (error) {
          set({ reposStatus: 'error', reposError: errorMessage(error) });
        }
      },

      select: (repoId) => {
        if (repoId === get().activeRepoId) return;
        statusAbort?.abort();
        set({ activeRepoId: repoId, status: null, statusKey: null, statusError: null });
        void get().refreshStatus();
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

      repoAdded: (repo) => {
        set((s) => ({
          repos: [...s.repos.filter((r) => r.id !== repo.id), repo].sort((a, b) =>
            a.name.localeCompare(b.name),
          ),
          reposStatus: 'ready',
        }));
        get().select(repo.id);
      },

      repoRemoved: (id) => {
        const repos = get().repos.filter((r) => r.id !== id);
        set({ repos });
        if (get().activeRepoId === id) {
          set({ activeRepoId: null, status: null, statusKey: null });
          get().select(repos[0]?.id ?? null);
        }
      },
    }),
    {
      name: 'stark.edith',
      version: 1,
      storage: createJSONStorage(() => localStorage),
      partialize: ({ activeRepoId, worktreeByRepo, diffLayout }) => ({
        activeRepoId,
        worktreeByRepo,
        diffLayout,
      }),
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
