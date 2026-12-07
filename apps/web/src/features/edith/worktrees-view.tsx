import type { GitRefs, GitWorktree } from '@jarvis/shared';
import { Eye, FolderTree, Lock, LockOpen, Plus, Scissors, Trash2 } from 'lucide-react';
import { useState } from 'react';
import {
  addWorktree,
  fetchRefs,
  fetchWorktrees,
  lockWorktree,
  pruneWorktrees,
  removeWorktree,
} from '@/api/git';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Spinner } from '@/components/ui/spinner';
import { selectActiveRepo, useEdithStore } from './edith-store';
import { shortSha } from './model';
import { PromptDialog } from './prompt-dialog';
import { ItemRow, Section } from './section';
import { useGitQuery } from './use-git-query';
import { ModuleName } from '@/components/names';

/** Linked worktrees: several branches checked out side by side, each in its own folder. */
export function WorktreesView() {
  const repo = useEdithStore(selectActiveRepo);
  const selected = useEdithStore((s) =>
    s.activeRepoId ? (s.worktreeByRepo[s.activeRepoId] ?? null) : null,
  );
  const selectWorktree = useEdithStore((s) => s.selectWorktree);
  const mutate = useEdithStore((s) => s.mutate);
  const list = useGitQuery<GitWorktree[]>((t) => fetchWorktrees(t));
  const refs = useGitQuery<GitRefs>((t, signal) => fetchRefs(t, signal));
  const [adding, setAdding] = useState(false);
  const [newBranch, setNewBranch] = useState(true);
  const [removing, setRemoving] = useState<GitWorktree | null>(null);
  const [force, setForce] = useState(false);
  const active = selected ?? repo?.path;
  const parent = repo ? repo.path.replace(/\/[^/]+$/, '') : '';
  const free = (refs.data?.branches ?? [])
    .filter((b) => !b.head && !b.worktreePath)
    .map((b) => b.name);

  return (
    <div className="h-full overflow-auto p-4">
      <div className="mx-auto flex max-w-5xl flex-col gap-4">
        <p className="text-xs text-fg-muted">
          A worktree is another folder with a different branch checked out from the same repository
          — review a PR or hot-fix production without stashing what you are doing. Choose one to
          make every <ModuleName id="edith" /> view act on it.
        </p>
        <Section
          title="Worktrees"
          icon={FolderTree}
          count={list.data?.length}
          actions={
            <>
              <Button
                size="xs"
                variant="ghost"
                onClick={() => void mutate((t) => pruneWorktrees(t), 'Pruned stale worktrees')}
              >
                <Scissors /> Prune stale
              </Button>
              <Button size="xs" variant="primary" onClick={() => setAdding(true)}>
                <Plus /> Add worktree
              </Button>
            </>
          }
        >
          {!list.data ? (
            <div className="flex items-center gap-2 p-3 text-xs text-fg-muted">
              <Spinner className="size-3.5" /> Reading worktrees…
            </div>
          ) : (
            <ul>
              {list.data.map((w) => (
                <ItemRow
                  key={w.path}
                  highlight={w.path === active}
                  actions={
                    <>
                      {w.path !== active && (
                        <Button
                          size="xs"
                          variant="ghost"
                          onClick={() => selectWorktree(w.main ? null : w.path)}
                        >
                          <Eye /> Work here
                        </Button>
                      )}
                      {!w.main && (
                        <>
                          <Button
                            size="icon-xs"
                            variant="ghost"
                            aria-label={w.locked ? 'Unlock' : 'Lock'}
                            onClick={() =>
                              void mutate((t) =>
                                lockWorktree(t, { path: w.path, locked: !w.locked }),
                              )
                            }
                          >
                            {w.locked ? <LockOpen /> : <Lock />}
                          </Button>
                          <Button
                            size="icon-xs"
                            variant="ghost"
                            aria-label={`Remove ${w.path}`}
                            className="text-danger"
                            onClick={() => {
                              setForce(false);
                              setRemoving(w);
                            }}
                          >
                            <Trash2 />
                          </Button>
                        </>
                      )}
                    </>
                  }
                >
                  <FolderTree className="size-3.5 shrink-0 text-accent" />
                  <span className="flex min-w-0 flex-col">
                    <span className="flex items-center gap-2">
                      <span className="font-mono font-medium text-fg">
                        {w.branch ?? `detached at ${shortSha(w.head)}`}
                      </span>
                      {w.main && (
                        <span className="rounded-sm bg-surface-raised px-1 text-2xs text-fg-muted">
                          main
                        </span>
                      )}
                      {w.locked && (
                        <span className="text-2xs text-warning">
                          locked{w.lockReason ? `: ${w.lockReason}` : ''}
                        </span>
                      )}
                      {w.prunable && <span className="text-2xs text-danger">folder missing</span>}
                      {w.path === active && <span className="text-2xs text-accent">active</span>}
                    </span>
                    <span className="truncate font-mono text-2xs text-fg-subtle">{w.path}</span>
                  </span>
                </ItemRow>
              ))}
            </ul>
          )}
        </Section>
      </div>

      <PromptDialog
        open={adding}
        onOpenChange={setAdding}
        title="Add a worktree"
        description="A new folder with its own checkout of this repository."
        fields={[
          {
            id: 'branch',
            label: newBranch ? 'New branch name' : 'Existing branch',
            mono: true,
            placeholder: newBranch ? 'hotfix/arc-reactor' : (free[0] ?? 'branch'),
            hint: newBranch
              ? undefined
              : free.length
                ? `Free branches: ${free.slice(0, 6).join(', ')}`
                : 'Every branch is already checked out somewhere.',
          },
          {
            id: 'path',
            label: 'Folder',
            mono: true,
            placeholder: `${parent}/${repo?.name ?? 'repo'}-worktree`,
          },
          ...(newBranch
            ? [
                {
                  id: 'start',
                  label: 'Start from',
                  optional: true,
                  mono: true,
                  placeholder: 'HEAD',
                },
              ]
            : []),
        ]}
        confirmLabel="Add worktree"
        onSubmit={({ branch, path, start }) =>
          mutate(
            (t) =>
              addWorktree(t, {
                path: path!.trim(),
                branch: branch!.trim(),
                newBranch,
                startPoint: start?.trim() || undefined,
              }),
            'Worktree added',
          )
        }
      >
        <label className="flex items-center gap-1.5 text-xs text-fg-muted">
          <Checkbox checked={newBranch} onChange={(e) => setNewBranch(e.target.checked)} /> Create a
          new branch for it
        </label>
      </PromptDialog>
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(o) => !o && setRemoving(null)}
        destructive
        title={`Remove the worktree at ${removing?.path ?? ''}?`}
        description={
          <span className="flex flex-col gap-2">
            <span>The folder is deleted. Its branch stays in the repository.</span>
            <label className="flex items-center gap-1.5">
              <Checkbox checked={force} onChange={(e) => setForce(e.target.checked)} /> Even if it
              has uncommitted changes (force)
            </label>
          </span>
        }
        confirmLabel="Remove worktree"
        onConfirm={() => {
          if (!removing) return;
          if (selected === removing.path) selectWorktree(null);
          return mutate(
            (t) => removeWorktree(t, { path: removing.path, force }),
            'Worktree removed',
          );
        }}
      />
    </div>
  );
}
