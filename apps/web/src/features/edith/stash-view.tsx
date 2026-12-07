import type { GitDiff, GitStash } from '@jarvis/shared';
import {
  Archive,
  ArchiveRestore,
  GitBranchPlus,
  GitCompareArrows,
  PackageOpen,
  Plus,
  Trash2,
} from 'lucide-react';
import { useState } from 'react';
import {
  fetchDiff,
  fetchStashes,
  stashApply,
  stashBranch,
  stashClear,
  stashDrop,
  stashPush,
} from '@/api/git';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { Spinner } from '@/components/ui/spinner';
import { cn, formatRelativeTime } from '@/lib/utils';
import { useNavigate } from 'react-router';
import { ChangeCounts, DiffLayoutToggle, DiffView } from './diff-view';
import { fullDiffHref } from './full-diff-model';
import { useActiveStatus, useEdithStore } from './edith-store';
import { PromptDialog } from './prompt-dialog';
import { Section } from './section';
import { useGitQuery } from './use-git-query';

/** Shelved work in progress: stash, look inside, apply, pop, branch off, drop. */
export function StashView() {
  const navigate = useNavigate();
  const status = useActiveStatus();
  const run = useEdithStore((s) => s.run);
  const stashes = useGitQuery<GitStash[]>((t) => fetchStashes(t));
  const [selected, setSelected] = useState<number | null>(null);
  const [pushing, setPushing] = useState(false);
  const [untracked, setUntracked] = useState(true);
  const [keepIndex, setKeepIndex] = useState(false);
  const [branching, setBranching] = useState<GitStash | null>(null);
  const [dropping, setDropping] = useState<GitStash | null>(null);
  const [clearing, setClearing] = useState(false);
  const list = stashes.data ?? [];
  const current = list.find((s) => s.index === selected) ?? list[0] ?? null;
  const dirty = (status?.entries.length ?? 0) > 0;

  return (
    <div className="flex h-full min-h-0">
      <div className="flex w-[26rem] max-w-[45%] shrink-0 flex-col gap-3 overflow-auto border-r border-border p-3">
        <Section
          title="Stashes"
          icon={Archive}
          count={list.length}
          actions={
            <>
              {list.length > 1 && (
                <Button
                  size="xs"
                  variant="ghost"
                  className="text-danger"
                  onClick={() => setClearing(true)}
                >
                  Clear all
                </Button>
              )}
              <Button
                size="xs"
                variant="primary"
                disabled={!dirty}
                onClick={() => setPushing(true)}
              >
                <Plus /> Stash changes
              </Button>
            </>
          }
        >
          {stashes.loading && !stashes.data ? (
            <div className="flex items-center gap-2 p-3 text-xs text-fg-muted">
              <Spinner className="size-3.5" /> Reading stashes…
            </div>
          ) : list.length === 0 ? (
            <EmptyState
              size="sm"
              icon={PackageOpen}
              title="Nothing stashed"
              description="Stash shelves your uncommitted changes so you can switch tasks with a clean tree."
              className="py-6"
            />
          ) : (
            <ul>
              {list.map((s) => (
                <li key={s.ref}>
                  <button
                    type="button"
                    onClick={() => setSelected(s.index)}
                    className={cn(
                      'flex w-full flex-col items-start gap-0.5 border-b border-border px-3 py-2 text-left text-xs last:border-b-0',
                      current?.index === s.index ? 'bg-accent-muted' : 'hover:bg-surface-hover',
                    )}
                  >
                    <span className="flex w-full items-center gap-2">
                      <code className="font-mono text-2xs text-accent">{s.ref}</code>
                      {s.branch && (
                        <span className="font-mono text-2xs text-fg-subtle">on {s.branch}</span>
                      )}
                      <span className="ml-auto text-2xs text-fg-subtle">
                        {formatRelativeTime(Date.parse(s.date))}
                      </span>
                    </span>
                    <span className="line-clamp-2 text-fg">
                      {s.message.replace(/^(WIP on|On) [^:]+: /, '')}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Section>
      </div>
      <div className="flex min-w-0 flex-1 flex-col">
        {current ? (
          <>
            <div className="flex flex-wrap items-center gap-1.5 border-b border-border bg-surface px-3 py-2">
              <code className="mr-2 font-mono text-xs text-fg">{current.ref}</code>
              <Button
                size="xs"
                variant="primary"
                onClick={() =>
                  void run((t) => stashApply(t, { index: current.index, pop: true }), {
                    success: 'Stash popped',
                  })
                }
              >
                <ArchiveRestore /> Pop (apply and drop)
              </Button>
              <Button
                size="xs"
                onClick={() =>
                  void run((t) => stashApply(t, { index: current.index }), {
                    success: 'Stash applied',
                  })
                }
              >
                Apply (keep)
              </Button>
              <Button size="xs" onClick={() => setBranching(current)}>
                <GitBranchPlus /> Branch from it
              </Button>
              <Button
                size="xs"
                variant="ghost"
                onClick={() => navigate(fullDiffHref({ source: 'commit', commit: current.ref }))}
              >
                <GitCompareArrows /> Full diff
              </Button>
              <Button
                size="xs"
                variant="ghost"
                className="ml-auto text-danger"
                onClick={() => setDropping(current)}
              >
                <Trash2 /> Drop
              </Button>
            </div>
            <StashDiff key={current.hash} stash={current} />
          </>
        ) : (
          <EmptyState
            icon={Archive}
            title="No stash selected"
            description="Stashed changes appear here."
            className="m-auto"
          />
        )}
      </div>

      <PromptDialog
        open={pushing}
        onOpenChange={setPushing}
        title="Stash your changes"
        description="Your working tree goes back to the last commit; the changes wait here."
        fields={[
          {
            id: 'message',
            label: 'Message',
            optional: true,
            placeholder: 'Half-finished Mark 42 tweaks',
          },
        ]}
        confirmLabel="Stash"
        onSubmit={({ message }) =>
          run(
            (t) =>
              stashPush(t, {
                message: message?.trim() || undefined,
                includeUntracked: untracked,
                keepIndex,
              }),
            { success: 'Changes stashed' },
          )
        }
      >
        <label className="flex items-center gap-1.5 text-xs text-fg-muted">
          <Checkbox checked={untracked} onChange={(e) => setUntracked(e.target.checked)} /> Include
          untracked files
        </label>
        <label className="flex items-center gap-1.5 text-xs text-fg-muted">
          <Checkbox checked={keepIndex} onChange={(e) => setKeepIndex(e.target.checked)} /> Keep
          staged changes in place
        </label>
      </PromptDialog>
      <PromptDialog
        open={branching !== null}
        onOpenChange={(o) => !o && setBranching(null)}
        title={`New branch from ${branching?.ref ?? ''}`}
        description="Creates the branch at the commit the stash was made on, applies the stash there, and drops it if that worked."
        fields={[{ id: 'name', label: 'Branch name', mono: true, placeholder: 'wip/recovered' }]}
        confirmLabel="Create branch"
        onSubmit={({ name }) => {
          if (branching)
            return run((t) => stashBranch(t, { index: branching.index, name: name!.trim() }), {
              success: `Switched to ${name}`,
            });
        }}
      />
      <ConfirmDialog
        open={dropping !== null}
        onOpenChange={(o) => !o && setDropping(null)}
        destructive
        title={`Drop ${dropping?.ref ?? ''}?`}
        description="The stashed changes are deleted."
        confirmLabel="Drop stash"
        onConfirm={() => {
          if (dropping)
            return run((t) => stashDrop(t, dropping.index), { success: 'Stash dropped' });
        }}
      />
      <ConfirmDialog
        open={clearing}
        onOpenChange={setClearing}
        destructive
        title="Clear every stash?"
        description={`All ${list.length} stashes are deleted.`}
        confirmLabel="Clear all"
        onConfirm={() => run((t) => stashClear(t), { success: 'Stashes cleared' })}
      />
    </div>
  );
}

function StashDiff({ stash }: { stash: GitStash }) {
  const diff = useGitQuery<GitDiff>(
    (t, signal) => fetchDiff(t, { source: 'commit', commit: stash.ref }, signal),
    [stash.hash],
  );
  if (diff.loading && !diff.data) {
    return (
      <div className="flex items-center gap-2 p-4 text-xs text-fg-muted">
        <Spinner className="size-3.5" /> Reading stash…
      </div>
    );
  }
  if (diff.error) return <p className="p-4 text-xs text-danger">{diff.error}</p>;
  return (
    <div className="min-h-0 flex-1 overflow-auto p-3">
      <div className="mb-2 flex justify-end">
        <DiffLayoutToggle />
      </div>
      {(diff.data?.files ?? []).map((f) => (
        <div key={`${f.oldPath}:${f.newPath}`} className="mb-4">
          <div className="mb-1.5 flex items-center gap-2 text-xs">
            <code className="font-mono font-medium text-fg">{f.newPath ?? f.oldPath}</code>
            <span className="text-2xs text-fg-subtle">{f.status}</span>
            <ChangeCounts additions={f.additions} deletions={f.deletions} />
          </div>
          <DiffView file={f} />
        </div>
      ))}
      {diff.data?.files.length === 0 && (
        <p className="text-xs text-fg-muted">
          Only untracked files were stashed, or nothing changed.
        </p>
      )}
    </div>
  );
}
