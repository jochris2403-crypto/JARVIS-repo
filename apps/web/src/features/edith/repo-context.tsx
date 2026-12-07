import type { GitRefs } from '@jarvis/shared';
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  Download,
  FolderGit2,
  FolderPlus,
  FolderTree,
  GitBranch,
  GitBranchPlus,
  GitPullRequestArrow,
  Plus,
  RefreshCw,
  ScanEye,
} from 'lucide-react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { edithViewPath } from '@/app/modules';
import {
  checkout,
  createBranch,
  fetchRefs,
  fetchWorktrees,
  startFetch,
  startPull,
  startPush,
} from '@/api/git';
import { Button } from '@/components/ui/button';
import { ComboboxList, type ComboboxItem } from '@/components/ui/combobox-list';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Spinner } from '@/components/ui/spinner';
import { Tooltip } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import { selectActiveRepo, useActiveStatus, useEdithStore } from './edith-store';
import { groupStatus, shortSha } from './model';
import { RebaseOntoDialog } from './rebase-onto-dialog';
import { openRebaseOnto } from './rebase-onto-store';
import { useGitQuery } from './use-git-query';

const triggerClass =
  'flex h-7 max-w-56 items-center gap-2 rounded-md border border-border px-2.5 text-xs transition-colors hover:border-border-strong hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none data-[state=open]:bg-surface-hover disabled:opacity-50';

/** E.D.I.T.H.'s top-bar context: repository, branch, worktree, status and sync. */
export function RepoContext() {
  const repo = useEdithStore(selectActiveRepo);
  const hasStatus = !!useActiveStatus();
  // Outside the workspaces (e.g. on Settings) nothing polls; read the status once.
  useEffect(() => {
    if (repo?.available && !hasStatus) void useEdithStore.getState().refreshStatus({ quiet: true });
  }, [repo?.id, repo?.available, hasStatus]);
  return (
    <div className="flex min-w-0 shrink items-center gap-1.5">
      <RepoSwitcher />
      {repo?.available && !repo.git && (
        <Tooltip content="A plain folder: open it in F.R.I.D.A.Y. to edit. E.D.I.T.H. needs a Git repository.">
          <span className="rounded-md border border-border px-2 py-1 text-2xs text-fg-subtle">
            No Git
          </span>
        </Tooltip>
      )}
      {repo?.available && repo.git && (
        <>
          <BranchSwitcher />
          <RebaseButton />
          <WorktreeSwitcher />
          <StatusButton />
          <SyncButtons />
          <RebaseOntoDialog />
        </>
      )}
    </div>
  );
}

function RepoSwitcher() {
  const repos = useEdithStore((s) => s.repos);
  const active = useEdithStore(selectActiveRepo);
  const select = useEdithStore((s) => s.select);
  const openDialog = useEdithStore((s) => s.openRepoDialog);
  const [open, setOpen] = useState(false);
  const items = useMemo<ComboboxItem[]>(
    () =>
      repos.map((r) => ({
        value: r.id,
        label: r.name,
        keywords: r.path,
        group: 'Repositories',
        render: (
          <span className="flex min-w-0 flex-col">
            <span className="truncate">{r.name}</span>
            <span className="truncate font-mono text-2xs font-normal text-fg-subtle">
              {r.path}
              {r.git ? '' : ' · folder, no Git'}
            </span>
          </span>
        ),
      })),
    [repos],
  );
  const act = (fn: () => void) => () => {
    setOpen(false);
    fn();
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        className={triggerClass}
        aria-label={active ? `Repository: ${active.name}` : 'No repository'}
      >
        <FolderGit2 className="size-3.5 shrink-0 text-accent" />
        <span className={cn('truncate', active ? 'font-medium text-fg' : 'text-fg-muted')}>
          {active?.name ?? 'No repository'}
        </span>
        <ChevronDown className="size-3 shrink-0 text-fg-subtle" />
      </PopoverTrigger>
      <PopoverContent align="start" sideOffset={6} className="w-80 overflow-hidden">
        {repos.length > 0 && (
          <ComboboxList
            items={items}
            value={active?.id}
            label="Repositories"
            searchPlaceholder="Search repositories…"
            onSelect={(id) => {
              setOpen(false);
              select(id);
            }}
          />
        )}
        <div className={cn('flex flex-col p-1', repos.length > 0 && 'border-t border-border')}>
          <MenuAction onClick={act(() => openDialog({ mode: 'add' }))}>
            <FolderGit2 /> Open existing repository…
          </MenuAction>
          <MenuAction onClick={act(() => openDialog({ mode: 'clone' }))}>
            <Download /> Clone a repository…
          </MenuAction>
          <MenuAction onClick={act(() => openDialog({ mode: 'init' }))}>
            <FolderPlus /> New repository…
          </MenuAction>
        </div>
      </PopoverContent>
    </Popover>
  );
}

function BranchSwitcher() {
  const status = useActiveStatus();
  const run = useEdithStore((s) => s.run);
  const [open, setOpen] = useState(false);
  const [newName, setNewName] = useState('');
  const refs = useGitQuery<GitRefs>((t, signal) => fetchRefs(t, signal), [], open);

  const navigate = useNavigate();
  // Local branches only; remote branches are checked out from the Branches view.
  const items = useMemo<ComboboxItem[]>(() => {
    if (!refs.data) return [];
    return [
      ...refs.data.branches.map((b) => ({
        value: `local:${b.name}`,
        label: b.name,
        group: 'Branches',
        disabled: b.worktreePath !== null,
        render: (
          <span className="flex min-w-0 flex-1 items-center gap-2">
            <GitBranch className="size-3 shrink-0 text-fg-subtle" />
            <span className="truncate font-mono">{b.name}</span>
            {b.worktreePath && (
              <span className="ml-auto truncate text-2xs text-fg-subtle">in another worktree</span>
            )}
            {!b.worktreePath && (b.ahead > 0 || b.behind > 0) && (
              <span className="ml-auto font-mono text-2xs text-fg-subtle">
                {b.ahead > 0 && `↑${b.ahead}`} {b.behind > 0 && `↓${b.behind}`}
              </span>
            )}
          </span>
        ),
      })),
    ];
  }, [refs.data]);

  const label = status ? (status.branch ?? `detached at ${shortSha(status.head)}`) : '…';

  const switchTo = (value: string) => {
    setOpen(false);
    const [, ref] = /^local:(.*)$/.exec(value) ?? [];
    if (!ref || ref === status?.branch) return;
    void run((t) => checkout(t, { ref }), { success: `Switched to ${ref}` });
  };

  const create = () => {
    const name = newName.trim();
    if (!name) return;
    setOpen(false);
    setNewName('');
    void run((t) => createBranch(t, { name, checkout: true }), {
      success: `Created and switched to ${name}`,
    });
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip content="Switch branch">
        <PopoverTrigger className={triggerClass} aria-label={`Current branch: ${label}`}>
          <GitBranch className="size-3.5 shrink-0 text-fg-muted" />
          <span className="truncate font-mono text-fg">{label}</span>
          <ChevronDown className="size-3 shrink-0 text-fg-subtle" />
        </PopoverTrigger>
      </Tooltip>
      <PopoverContent align="start" sideOffset={6} className="w-80 overflow-hidden">
        {refs.loading && !refs.data ? (
          <div className="flex items-center gap-2 p-3 text-xs text-fg-muted">
            <Spinner className="size-3.5" /> Reading branches…
          </div>
        ) : (
          <ComboboxList
            items={items}
            value={status?.branch ? `local:${status.branch}` : undefined}
            label="Branches"
            searchPlaceholder="Switch to branch…"
            emptyText="No matching branch"
            onSelect={switchTo}
          />
        )}
        <form
          className="flex items-center gap-1.5 border-t border-border p-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            create();
          }}
        >
          <GitBranchPlus className="ml-1 size-3.5 shrink-0 text-fg-subtle" />
          <Input
            aria-label="New branch name"
            placeholder={`New branch from ${label}`}
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            className="h-7 font-mono text-xs"
            spellCheck={false}
          />
          <Button type="submit" size="xs" variant="primary" disabled={!newName.trim()}>
            Create
          </Button>
        </form>
        <button
          type="button"
          onClick={() => {
            setOpen(false);
            navigate(edithViewPath('branches'));
          }}
          className="flex w-full items-center gap-2 border-t border-border px-2.5 py-2 text-left text-xs text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg focus-visible:bg-surface-hover focus-visible:outline-none"
        >
          <GitBranch className="size-3.5 shrink-0 text-fg-subtle" />
          Remote branches and tags…
        </button>
        {status?.branch && (
          <button
            type="button"
            onClick={() => {
              setOpen(false);
              openRebaseOnto();
            }}
            className="flex w-full items-center gap-2 border-t border-border px-2.5 py-2 text-left text-xs text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg focus-visible:bg-surface-hover focus-visible:outline-none"
          >
            <GitPullRequestArrow className="size-3.5 shrink-0 text-fg-subtle" />
            Rebase <span className="font-mono text-fg">{status.branch}</span> onto another branch…
          </button>
        )}
      </PopoverContent>
    </Popover>
  );
}

/** `git rebase <branch>` into the current branch: opens the Rebase onto… dialog. */
function RebaseButton() {
  const status = useActiveStatus();
  const blocked = !status?.branch
    ? 'HEAD is detached: switch to a branch to rebase it'
    : status.operation
      ? `Finish or abort the ${status.operation} first`
      : null;
  return (
    <Tooltip
      content={
        blocked ?? `Rebase ${status?.branch} onto main, master or any other branch (git rebase)`
      }
    >
      {/* A disabled button gets no pointer events: the span keeps the tooltip working. */}
      <span className="inline-flex">
        <Button size="sm" variant="outline" disabled={!!blocked} onClick={() => openRebaseOnto()}>
          <GitPullRequestArrow /> Rebase
        </Button>
      </span>
    </Tooltip>
  );
}

function WorktreeSwitcher() {
  const repo = useEdithStore(selectActiveRepo);
  const selected = useEdithStore((s) =>
    s.activeRepoId ? (s.worktreeByRepo[s.activeRepoId] ?? null) : null,
  );
  const selectWorktree = useEdithStore((s) => s.selectWorktree);
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const worktrees = useGitQuery((t) => fetchWorktrees(t));
  const list = useMemo(() => worktrees.data ?? [], [worktrees.data]);
  const current = repo
    ? (list.find((w) => w.path === (selected ?? repo.path)) ?? list[0])
    : undefined;

  const items = useMemo<ComboboxItem[]>(
    () =>
      list.map((w) => {
        const name = w.main ? 'main worktree' : (w.path.split('/').pop() ?? w.path);
        const ref = w.bare ? 'bare' : (w.branch ?? `detached at ${shortSha(w.head)}`);
        return {
          value: w.path,
          label: name,
          keywords: `${w.path} ${w.branch ?? ''}`,
          group: 'Worktrees',
          disabled: w.bare || w.prunable,
          render: (
            <span className="flex min-w-0 flex-1 items-start gap-2 py-0.5">
              <FolderTree className="mt-0.5 size-3.5 shrink-0 text-fg-subtle" />
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="flex min-w-0 items-center gap-1.5">
                  <span className="truncate font-medium text-fg">{name}</span>
                  {w.locked && (
                    <span
                      className="shrink-0 rounded-sm bg-warning-muted px-1 text-2xs text-warning"
                      title={w.lockReason ?? 'Locked'}
                    >
                      locked
                    </span>
                  )}
                  {w.prunable && (
                    <span className="shrink-0 rounded-sm bg-danger-muted px-1 text-2xs text-danger">
                      missing
                    </span>
                  )}
                </span>
                <span className="flex min-w-0 items-center gap-1 text-2xs text-fg-muted">
                  <GitBranch className="size-3 shrink-0" />
                  <span className="truncate font-mono">{ref}</span>
                </span>
                <span className="truncate font-mono text-2xs text-fg-subtle" title={w.path}>
                  {w.path}
                </span>
              </span>
            </span>
          ),
        };
      }),
    [list],
  );

  if (list.length < 2 || !repo || !current) return null;
  const label = current.main ? 'main worktree' : (current.path.split('/').pop() ?? current.path);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip content="Worktree: the checkout that commands act on">
        <PopoverTrigger className={triggerClass} aria-label={`Worktree: ${current.path}`}>
          <FolderTree className="size-3.5 shrink-0 text-fg-muted" />
          <span className="truncate text-fg">{label}</span>
          <span className="shrink-0 rounded-sm bg-surface-active px-1 font-mono text-2xs text-fg-subtle">
            {list.length}
          </span>
          <ChevronDown className="size-3 shrink-0 text-fg-subtle" />
        </PopoverTrigger>
      </Tooltip>
      <PopoverContent align="start" sideOffset={6} className="w-96 overflow-hidden">
        <ComboboxList
          items={items}
          value={current.path}
          label="Worktrees"
          searchPlaceholder="Switch worktree…"
          emptyText="No matching worktree"
          onSelect={(path) => {
            setOpen(false);
            const target = list.find((w) => w.path === path);
            if (target) selectWorktree(target.main ? null : target.path);
          }}
        />
        <button
          type="button"
          onClick={() => {
            setOpen(false);
            void navigate(edithViewPath('worktrees'));
          }}
          className="flex w-full items-center gap-2 border-t border-border px-2.5 py-2 text-left text-xs text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg focus-visible:bg-surface-hover focus-visible:outline-none"
        >
          <Plus className="size-3.5 shrink-0 text-fg-subtle" />
          Add or manage worktrees…
        </button>
      </PopoverContent>
    </Popover>
  );
}

function StatusButton() {
  const status = useActiveStatus();
  const setOpen = useEdithStore((s) => s.setStatusBoardOpen);
  const groups = groupStatus(status);
  const count =
    groups.conflicts.length +
    new Set([...groups.staged, ...groups.unstaged, ...groups.untracked].map((e) => e.path)).size;
  return (
    <Tooltip content="Show git status, visualised">
      <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
        <ScanEye /> Status
        {count > 0 && (
          <span
            className={cn(
              'rounded-sm px-1 font-mono text-2xs',
              groups.conflicts.length
                ? 'bg-danger-muted text-danger'
                : 'bg-accent-muted text-accent',
            )}
          >
            {count}
          </span>
        )}
      </Button>
    </Tooltip>
  );
}

function SyncButtons() {
  const status = useActiveStatus();
  const startJob = useEdithStore((s) => s.startJob);
  const running = useEdithStore((s) =>
    s.jobs.some((j) => j.status === 'running' && j.repoId === s.activeRepoId),
  );
  const [forcePush, setForcePush] = useState(false);
  const noUpstream = !!status?.branch && !status.upstream;

  const push = (force = false) =>
    void startJob((t) => startPush(t, { setUpstream: noUpstream, forceWithLease: force }));

  return (
    <div className="flex items-center">
      <Tooltip content="Fetch from all remotes">
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label="Fetch"
          disabled={running}
          onClick={() => void startJob((t) => startFetch(t, {}))}
        >
          {running ? <Spinner className="size-3.5" /> : <RefreshCw />}
        </Button>
      </Tooltip>
      <DropdownMenu>
        <Tooltip content={status?.behind ? `Pull ${status.behind} commit(s)` : 'Pull'}>
          <DropdownMenuTrigger asChild>
            <Button
              size="sm"
              variant="ghost"
              disabled={running || !status?.upstream}
              aria-label="Pull"
            >
              <ArrowDown />{' '}
              {status?.behind ? <span className="font-mono">{status.behind}</span> : null}
            </Button>
          </DropdownMenuTrigger>
        </Tooltip>
        <DropdownMenuContent align="end" className="w-64">
          <DropdownMenuLabel>Pull from {status?.upstream}</DropdownMenuLabel>
          <DropdownMenuItem
            onSelect={() => void startJob((t) => startPull(t, { mode: 'ff-only' }))}
          >
            Fast-forward only <Hint>safe: fails if histories diverged</Hint>
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => void startJob((t) => startPull(t, { mode: 'merge' }))}>
            Merge <Hint>creates a merge commit when needed</Hint>
          </DropdownMenuItem>
          <DropdownMenuItem
            onSelect={() => void startJob((t) => startPull(t, { mode: 'rebase', autostash: true }))}
          >
            Rebase <Hint>replays your commits on top</Hint>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <DropdownMenu>
        <Tooltip
          content={
            noUpstream
              ? `Publish ${status?.branch}`
              : status?.ahead
                ? `Push ${status.ahead} commit(s)`
                : 'Push'
          }
        >
          <DropdownMenuTrigger asChild>
            <Button
              size="sm"
              variant="ghost"
              disabled={running || !status?.branch}
              aria-label="Push"
            >
              <ArrowUp />{' '}
              {noUpstream ? (
                'Publish'
              ) : status?.ahead ? (
                <span className="font-mono">{status.ahead}</span>
              ) : null}
            </Button>
          </DropdownMenuTrigger>
        </Tooltip>
        <DropdownMenuContent align="end" className="w-64">
          <DropdownMenuLabel>
            {noUpstream ? 'Publish branch' : `Push to ${status?.upstream}`}
          </DropdownMenuLabel>
          <DropdownMenuItem onSelect={() => push(false)}>
            <ArrowUp /> {noUpstream ? 'Publish and track' : 'Push'}
          </DropdownMenuItem>
          <DropdownMenuItem
            onSelect={() =>
              void startJob((t) => startPush(t, { setUpstream: noUpstream, tags: true }))
            }
          >
            <Plus /> Push with tags
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem className="text-danger" onSelect={() => setForcePush(true)}>
            <ArrowUp /> Force push (with lease)…
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <ConfirmDialog
        open={forcePush}
        onOpenChange={setForcePush}
        destructive
        title={`Force push ${status?.branch ?? ''}?`}
        description="The remote branch is replaced by yours. With lease, git refuses if someone else pushed since you last fetched — but commits that only exist on the remote can still be lost."
        confirmLabel="Force push"
        onConfirm={() => push(true)}
      />
    </div>
  );
}

function Hint({ children }: { children: ReactNode }) {
  return <span className="ml-auto pl-3 text-2xs text-fg-subtle">{children}</span>;
}

function MenuAction({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex h-7 items-center gap-2 rounded-md px-2 text-left text-xs outline-none hover:bg-surface-hover focus-visible:bg-surface-hover [&_svg]:size-3.5 [&_svg]:shrink-0 [&_svg]:text-fg-muted"
    >
      {children}
    </button>
  );
}
