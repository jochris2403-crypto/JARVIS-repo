import type { GitRepo } from '@jarvis/shared';
import { Ellipsis, FolderGit2, FolderX, Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { renameRepo, removeRepo } from '@/api/git';
import { MODULE_HOME, moduleOfPath } from '@/app/modules';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { Tooltip } from '@/components/ui/tooltip';
import { errorMessage } from '@/lib/errors';
import { notify } from '@/lib/notify';
import { cn } from '@/lib/utils';
import { useEdithStore } from './edith-store';
import { ActorName } from '@/components/names';

/** Sidebar header action: add a repository. */
export function AddRepositoryButton() {
  const open = useEdithStore((s) => s.openRepoDialog);
  return (
    <Tooltip content="Add a repository" side="right">
      <Button
        variant="ghost"
        size="icon-xs"
        aria-label="Add a repository"
        onClick={() => open({ mode: 'add' })}
      >
        <Plus />
      </Button>
    </Tooltip>
  );
}

/** Sidebar list of the repositories E.D.I.T.H. knows. */
export function RepositoryList() {
  const repos = useEdithStore((s) => s.repos);
  const status = useEdithStore((s) => s.reposStatus);
  const error = useEdithStore((s) => s.reposError);
  const activeId = useEdithStore((s) => s.activeRepoId);
  const branch = useEdithStore((s) =>
    s.statusKey?.startsWith(`${s.activeRepoId}:`) ? s.status?.branch : null,
  );
  const load = useEdithStore((s) => s.loadRepos);
  const select = useEdithStore((s) => s.select);
  const openDialog = useEdithStore((s) => s.openRepoDialog);
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [renaming, setRenaming] = useState<string | null>(null);
  const [removing, setRemoving] = useState<GitRepo | null>(null);

  if (status === 'idle' || status === 'loading') {
    return (
      <div className="flex items-center gap-2 px-3 py-3 text-xs text-fg-subtle">
        <Spinner className="size-3.5" label="Loading repositories" /> Loading repositories…
      </div>
    );
  }
  if (status === 'error') {
    return (
      <div className="flex flex-col items-start gap-2 px-3 py-2.5">
        <p className="text-xs text-danger">Could not load repositories. {error}</p>
        <Button size="xs" onClick={() => void load()}>
          <RefreshCw /> Retry
        </Button>
      </div>
    );
  }
  if (repos.length === 0) {
    return (
      <EmptyState
        size="sm"
        icon={FolderGit2}
        title="No repositories"
        description="Open a folder, clone a URL or start a new repository."
        actions={
          <Button size="xs" variant="primary" onClick={() => openDialog({ mode: 'add' })}>
            <Plus /> Add repository
          </Button>
        }
      />
    );
  }

  const open = (repo: GitRepo) => {
    select(repo.id);
    if (moduleOfPath(pathname) !== 'edith') void navigate(MODULE_HOME.edith);
  };

  return (
    <>
      <ul className="flex flex-col gap-px px-0.5" aria-label="Repositories">
        {repos.map((repo) => {
          const active = repo.id === activeId;
          return (
            <li key={repo.id} className="group relative">
              {renaming === repo.id ? (
                <RenameField
                  repo={repo}
                  onDone={(name) => {
                    setRenaming(null);
                    if (!name || name === repo.name) return;
                    void renameRepo(repo.id, name).then(
                      () => void load(),
                      (err: unknown) =>
                        notify('error', 'Could not rename', { description: errorMessage(err) }),
                    );
                  }}
                />
              ) : (
                <button
                  type="button"
                  onClick={() => open(repo)}
                  aria-current={active ? 'true' : undefined}
                  title={repo.path}
                  className={cn(
                    'flex w-full items-center gap-2 rounded-md py-1 pr-7 pl-2 text-left text-xs transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
                    active
                      ? 'bg-surface-active text-fg'
                      : 'text-fg-muted hover:bg-surface-hover hover:text-fg',
                  )}
                >
                  {repo.available ? (
                    <FolderGit2 className={cn('size-3.5 shrink-0', active && 'text-accent')} />
                  ) : (
                    <FolderX
                      className="size-3.5 shrink-0 text-danger"
                      aria-label="Folder missing"
                    />
                  )}
                  <span className="flex min-w-0 flex-col">
                    <span className="truncate font-medium">{repo.name}</span>
                    <span className="truncate font-mono text-2xs text-fg-subtle">
                      {active && branch ? `⎇ ${branch}` : repo.path}
                    </span>
                  </span>
                </button>
              )}
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label={`Actions for ${repo.name}`}
                    className="absolute top-1/2 right-0.5 -translate-y-1/2 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100"
                  >
                    <Ellipsis />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start" side="right">
                  <DropdownMenuItem onSelect={() => setRenaming(repo.id)}>
                    <Pencil /> Rename
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onSelect={() =>
                      void navigator.clipboard?.writeText(repo.path).catch(() => undefined)
                    }
                  >
                    <FolderGit2 /> Copy path
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem className="text-danger" onSelect={() => setRemoving(repo)}>
                    <Trash2 /> Remove from list
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </li>
          );
        })}
      </ul>
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(o) => !o && setRemoving(null)}
        title={`Remove ${removing?.name ?? ''} from the list?`}
        description={
          <>
            <ActorName id="edith" /> forgets this repository. The folder{' '}
            <code className="font-mono text-fg">{removing?.path}</code> and everything in it stay
            exactly as they are.
          </>
        }
        confirmLabel="Remove from list"
        onConfirm={async () => {
          if (!removing) return;
          try {
            await removeRepo(removing.id);
            useEdithStore.getState().repoRemoved(removing.id);
          } catch (err) {
            notify('error', 'Could not remove', { description: errorMessage(err) });
          }
        }}
      />
    </>
  );
}

function RenameField({ repo, onDone }: { repo: GitRepo; onDone: (name: string | null) => void }) {
  const [value, setValue] = useState(repo.name);
  return (
    <Input
      autoFocus
      aria-label="Repository name"
      value={value}
      onChange={(e) => setValue(e.target.value)}
      onBlur={() => onDone(value.trim())}
      onKeyDown={(e) => {
        if (e.key === 'Enter') onDone(value.trim());
        if (e.key === 'Escape') onDone(null);
      }}
      className="h-7 text-xs"
    />
  );
}
