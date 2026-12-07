import type { GitDiff, GitStatusEntry } from '@jarvis/shared';
import {
  Archive,
  CheckCheck,
  ChevronRight,
  CircleCheck,
  FileDiff,
  GitCompareArrows,
  Minus,
  MinusCircle,
  Plus,
  PlusCircle,
  RefreshCw,
  Undo2,
} from 'lucide-react';
import { useMemo, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import {
  applyPatch,
  discardPaths,
  fetchDiff,
  stagePaths,
  stashPush,
  unstagePaths,
} from '@/api/git';
import { Button } from '@/components/ui/button';
import { ResizeHandle } from '@/components/ui/resize-handle';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { Spinner } from '@/components/ui/spinner';
import { Switch } from '@/components/ui/switch';
import { Tooltip } from '@/components/ui/tooltip';
import { usePanelWidth } from '@/hooks/use-panel-width';
import { cn } from '@/lib/utils';
import { CommitBox } from './commit-box';
import { ConflictResolver } from './conflict-resolver';
import { ChangeCounts, DiffView, DiffLayoutToggle } from './diff-view';
import { fullDiffHref } from './full-diff-model';
import { useActiveStatus, useEdithStore } from './edith-store';
import { FileRow } from './file-row';
import { groupStatus } from './model';
import { useGitQuery } from './use-git-query';

type Side = 'conflict' | 'staged' | 'unstaged' | 'untracked';
interface Selection {
  path: string;
  side: Side;
}

/** Working-tree status with one-click staging, diffs, and the commit box. */
export function ChangesView() {
  const navigate = useNavigate();
  const status = useActiveStatus();
  const run = useEdithStore((s) => s.run);
  const refresh = useEdithStore((s) => s.refreshStatus);
  const loading = useEdithStore((s) => s.statusLoading);
  const groups = useMemo(() => groupStatus(status), [status]);
  const [selection, setSelection] = useState<Selection | null>(null);
  const panel = usePanelWidth('edith.changes', 384, 260, 720);
  const [confirm, setConfirm] = useState<{
    title: string;
    description: string;
    paths: string[];
    all?: boolean;
  } | null>(null);

  // Keep the selection on a file that still exists; prefer the same file on its other side.
  const current = ((): Selection | null => {
    const has = (s: Side, p: string) =>
      (s === 'conflict'
        ? groups.conflicts
        : s === 'staged'
          ? groups.staged
          : s === 'unstaged'
            ? groups.unstaged
            : groups.untracked
      ).some((e) => e.path === p);
    if (selection && has(selection.side, selection.path)) return selection;
    if (selection) {
      for (const side of ['unstaged', 'staged', 'untracked', 'conflict'] as const) {
        if (has(side, selection.path)) return { path: selection.path, side };
      }
    }
    const first = groups.conflicts[0]
      ? { path: groups.conflicts[0].path, side: 'conflict' as const }
      : groups.unstaged[0]
        ? { path: groups.unstaged[0].path, side: 'unstaged' as const }
        : groups.untracked[0]
          ? { path: groups.untracked[0].path, side: 'untracked' as const }
          : groups.staged[0]
            ? { path: groups.staged[0].path, side: 'staged' as const }
            : null;
    return first;
  })();

  const stage = (paths: string[], all = false) => void run((t) => stagePaths(t, { paths, all }));
  const unstage = (paths: string[], all = false) =>
    void run((t) => unstagePaths(t, { paths, all }));
  const askDiscard = (paths: string[], all = false) =>
    setConfirm({
      title: all
        ? 'Discard every change?'
        : paths.length === 1
          ? `Discard changes to ${paths[0]}?`
          : `Discard ${paths.length} files?`,
      description:
        'Unstaged edits are thrown away and untracked files are deleted. Staged changes are kept. This cannot be undone from Git.',
      paths,
      all,
    });

  if (!status) {
    return (
      <div className="flex h-full items-center justify-center gap-2 text-xs text-fg-muted">
        <Spinner className="size-3.5" /> Reading status…
      </div>
    );
  }

  const stagedCount = groups.staged.length;
  const changeCount = groups.unstaged.length + groups.untracked.length;
  const clean = status.entries.length === 0;

  return (
    <div className="flex h-full min-h-0">
      <div
        className="flex shrink-0 flex-col border-r border-border bg-surface"
        style={{ width: panel.width }}
      >
        <div className="flex items-center gap-1 border-b border-border px-2 py-1.5">
          <Button
            size="xs"
            variant="ghost"
            disabled={changeCount === 0}
            onClick={() => stage([], true)}
          >
            <PlusCircle /> Stage all
          </Button>
          <Button
            size="xs"
            variant="ghost"
            disabled={stagedCount === 0}
            onClick={() => unstage([], true)}
          >
            <MinusCircle /> Unstage all
          </Button>
          <Tooltip content="Every uncommitted change in one diff">
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label="Full diff of all changes"
              disabled={changeCount === 0 && stagedCount === 0}
              onClick={() => navigate(fullDiffHref({ source: 'worktree' }))}
            >
              <GitCompareArrows />
            </Button>
          </Tooltip>
          <Tooltip content="Stash every change (including untracked files)">
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label="Stash all changes"
              disabled={clean}
              onClick={() =>
                void run((t) => stashPush(t, { includeUntracked: true }), {
                  success: 'Changes stashed',
                })
              }
            >
              <Archive />
            </Button>
          </Tooltip>
          <Tooltip content="Discard every unstaged change">
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label="Discard all changes"
              className="text-danger"
              disabled={changeCount === 0}
              onClick={() => askDiscard([], true)}
            >
              <Undo2 />
            </Button>
          </Tooltip>
          <Tooltip content="Refresh status">
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label="Refresh status"
              className="ml-auto"
              onClick={() => void refresh()}
            >
              {loading ? <Spinner className="size-3" /> : <RefreshCw />}
            </Button>
          </Tooltip>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-1.5 py-1.5">
          {clean ? (
            <EmptyState
              size="sm"
              icon={CircleCheck}
              title="Working tree clean"
              description={`Nothing to commit on ${status.branch ?? 'this detached HEAD'}. Edit files and they show up here.`}
            />
          ) : (
            <>
              <Group
                title="Merge conflicts"
                tone="danger"
                count={groups.conflicts.length}
                entries={groups.conflicts}
                side="conflict"
                selection={current}
                onSelect={setSelection}
                rowActions={(e) => (
                  <RowButton label={`Mark ${e.path} resolved`} onClick={() => stage([e.path])}>
                    <CheckCheck />
                  </RowButton>
                )}
              />
              <Group
                title="Staged changes"
                tone="success"
                count={stagedCount}
                entries={groups.staged}
                side="staged"
                selection={current}
                onSelect={setSelection}
                headerAction={
                  <GroupAction label="Unstage all" onClick={() => unstage([], true)}>
                    <Minus />
                  </GroupAction>
                }
                rowActions={(e) => (
                  <RowButton label={`Unstage ${e.path}`} onClick={() => unstage([e.path])}>
                    <Minus />
                  </RowButton>
                )}
              />
              <Group
                title="Changes"
                tone="warning"
                count={groups.unstaged.length}
                entries={groups.unstaged}
                side="unstaged"
                selection={current}
                onSelect={setSelection}
                headerAction={
                  <GroupAction
                    label="Stage all changes"
                    onClick={() => stage(groups.unstaged.map((e) => e.path))}
                  >
                    <Plus />
                  </GroupAction>
                }
                rowActions={(e) => (
                  <>
                    <RowButton
                      label={`Discard ${e.path}`}
                      onClick={() => askDiscard([e.path])}
                      danger
                    >
                      <Undo2 />
                    </RowButton>
                    <RowButton label={`Stage ${e.path}`} onClick={() => stage([e.path])} primary>
                      <Plus />
                    </RowButton>
                  </>
                )}
              />
              <Group
                title="Untracked files"
                tone="accent"
                count={groups.untracked.length}
                entries={groups.untracked}
                side="untracked"
                selection={current}
                onSelect={setSelection}
                headerAction={
                  <GroupAction
                    label="Track all untracked files"
                    onClick={() => stage(groups.untracked.map((e) => e.path))}
                  >
                    <Plus />
                  </GroupAction>
                }
                rowActions={(e) => (
                  <>
                    <RowButton
                      label={`Delete ${e.path}`}
                      onClick={() => askDiscard([e.path])}
                      danger
                    >
                      <Undo2 />
                    </RowButton>
                    <RowButton label={`Track ${e.path}`} onClick={() => stage([e.path])} primary>
                      <Plus />
                    </RowButton>
                  </>
                )}
              />
            </>
          )}
        </div>
        <CommitBox stagedCount={stagedCount} />
      </div>
      <ResizeHandle
        label="Resize the file list"
        width={panel.width}
        min={panel.min}
        max={panel.max}
        onResize={panel.setWidth}
        onReset={panel.reset}
      />

      <div className="flex min-w-0 flex-1 flex-col">
        {current ? (
          current.side === 'conflict' ? (
            <>
              <PanelHeader path={current.path} badge="Conflict" />
              <ConflictResolver
                key={current.path}
                path={current.path}
                code={groups.conflicts.find((e) => e.path === current.path)?.conflict ?? null}
              />
            </>
          ) : (
            <FileDiffPanel
              key={`${current.side}:${current.path}`}
              selection={current}
              alsoOn={
                current.side === 'staged'
                  ? groups.unstaged.some((e) => e.path === current.path)
                    ? 'unstaged'
                    : null
                  : current.side === 'unstaged' &&
                      groups.staged.some((e) => e.path === current.path)
                    ? 'staged'
                    : null
              }
              onSwitchSide={(side) => setSelection({ path: current.path, side })}
            />
          )
        ) : (
          <EmptyState
            icon={FileDiff}
            title="Nothing selected"
            description="Choose a file on the left to see exactly what changed."
            className="m-auto"
          />
        )}
      </div>

      <ConfirmDialog
        open={confirm !== null}
        onOpenChange={(o) => !o && setConfirm(null)}
        destructive
        title={confirm?.title ?? ''}
        description={confirm?.description ?? ''}
        confirmLabel="Discard"
        onConfirm={() => {
          if (confirm)
            return run((t) => discardPaths(t, { paths: confirm.paths, all: confirm.all }), {
              success: 'Changes discarded',
            });
        }}
      />
    </div>
  );
}

function Group({
  title,
  tone,
  count,
  entries,
  side,
  selection,
  onSelect,
  headerAction,
  rowActions,
}: {
  title: string;
  tone: 'danger' | 'success' | 'warning' | 'accent';
  count: number;
  entries: GitStatusEntry[];
  side: Side;
  selection: Selection | null;
  onSelect: (s: Selection) => void;
  headerAction?: ReactNode;
  rowActions: (e: GitStatusEntry) => ReactNode;
}) {
  const [open, setOpen] = useState(true);
  if (count === 0) return null;
  return (
    <section className="mb-1.5" aria-label={title}>
      <div className="flex h-6 items-center gap-1 px-1">
        <button
          type="button"
          onClick={() => setOpen(!open)}
          aria-expanded={open}
          className="flex min-w-0 flex-1 items-center gap-1 text-2xs font-semibold tracking-wide text-fg-subtle uppercase hover:text-fg-muted"
        >
          <ChevronRight className={cn('size-3 transition-transform', open && 'rotate-90')} />
          {title}
          <span
            className={cn(
              'ml-1 rounded-sm px-1 font-mono normal-case',
              tone === 'danger' && 'bg-danger-muted text-danger',
              tone === 'success' && 'bg-success-muted text-success',
              tone === 'warning' && 'bg-warning-muted text-warning',
              tone === 'accent' && 'bg-accent-muted text-accent',
            )}
          >
            {count}
          </span>
        </button>
        {headerAction}
      </div>
      {open && (
        <ul className="flex flex-col">
          {entries.map((e) => (
            <FileRow
              key={`${side}:${e.path}`}
              entry={e}
              code={
                side === 'staged'
                  ? e.index
                  : side === 'unstaged'
                    ? e.worktree
                    : side === 'conflict'
                      ? 'U'
                      : '?'
              }
              selected={selection?.side === side && selection.path === e.path}
              onSelect={() => onSelect({ path: e.path, side })}
              actions={rowActions(e)}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

function GroupAction({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Tooltip content={label}>
      <Button size="icon-xs" variant="ghost" aria-label={label} onClick={onClick}>
        {children}
      </Button>
    </Tooltip>
  );
}

function RowButton({
  label,
  onClick,
  children,
  primary,
  danger,
}: {
  label: string;
  onClick: () => void;
  children: ReactNode;
  primary?: boolean;
  danger?: boolean;
}) {
  return (
    <Tooltip content={label}>
      <Button
        size="icon-xs"
        variant="ghost"
        aria-label={label}
        onClick={onClick}
        className={cn(
          'size-5',
          primary ? 'text-accent' : 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100',
          danger && 'text-danger',
        )}
      >
        {children}
      </Button>
    </Tooltip>
  );
}

function PanelHeader({
  path,
  badge,
  children,
}: {
  path: string;
  badge: string;
  children?: ReactNode;
}) {
  return (
    <div className="flex h-10 shrink-0 items-center gap-2 border-b border-border bg-surface px-3">
      <span className="rounded-sm bg-surface-raised px-1.5 py-px text-2xs font-medium text-fg-muted">
        {badge}
      </span>
      <code className="min-w-0 truncate font-mono text-xs text-fg">{path}</code>
      <div className="ml-auto flex shrink-0 items-center gap-2">{children}</div>
    </div>
  );
}

function FileDiffPanel({
  selection,
  alsoOn,
  onSwitchSide,
}: {
  selection: Selection;
  alsoOn: 'staged' | 'unstaged' | null;
  onSwitchSide: (side: Side) => void;
}) {
  const run = useEdithStore((s) => s.run);
  const [ignoreWhitespace, setIgnoreWhitespace] = useState(false);
  const source = selection.side === 'staged' ? 'staged' : 'unstaged';
  const diff = useGitQuery<GitDiff>(
    (t, signal) => fetchDiff(t, { source, path: selection.path, ignoreWhitespace }, signal),
    [source, selection.path, ignoreWhitespace],
  );
  const file = diff.data?.files[0];
  const staged = selection.side === 'staged';

  return (
    <>
      <PanelHeader
        path={selection.path}
        badge={
          selection.side === 'staged'
            ? 'Staged'
            : selection.side === 'untracked'
              ? 'Untracked'
              : 'Unstaged'
        }
      >
        {file && <ChangeCounts additions={file.additions} deletions={file.deletions} />}
        {alsoOn && (
          <SegmentedControl
            aria-label="Which change to show"
            value={selection.side === 'staged' ? 'staged' : 'unstaged'}
            onChange={(v) => onSwitchSide(v)}
            options={[
              { value: 'unstaged', label: 'Unstaged' },
              { value: 'staged', label: 'Staged' },
            ]}
          />
        )}
        <DiffLayoutToggle />
        <label className="flex items-center gap-1.5 text-2xs text-fg-muted">
          <Switch
            checked={ignoreWhitespace}
            onCheckedChange={setIgnoreWhitespace}
            aria-label="Ignore whitespace"
          />
          Ignore whitespace
        </label>
      </PanelHeader>
      <div className="min-h-0 flex-1 overflow-auto p-3">
        {diff.loading && !diff.data ? (
          <div className="flex items-center gap-2 text-xs text-fg-muted">
            <Spinner className="size-3.5" /> Computing diff…
          </div>
        ) : diff.error ? (
          <p className="text-xs text-danger">{diff.error}</p>
        ) : !file ? (
          <p className="text-xs text-fg-muted">
            {ignoreWhitespace
              ? 'Only whitespace changed.'
              : 'No differences to show (the file may be empty).'}
          </p>
        ) : (
          <>
            {diff.data?.truncated && (
              <p className="mb-2 text-2xs text-warning">The diff was cut at 8 MB.</p>
            )}
            <DiffView
              file={file}
              reverseForPrimary={staged}
              actions={
                ignoreWhitespace
                  ? undefined
                  : staged
                    ? {
                        primary: {
                          label: 'Unstage',
                          icon: 'minus',
                          apply: (patch) =>
                            void run((t) => applyPatch(t, { patch, cached: true, reverse: true })),
                        },
                      }
                    : {
                        primary: {
                          label: 'Stage',
                          icon: 'plus',
                          apply: (patch) =>
                            void run((t) => applyPatch(t, { patch, cached: true, reverse: false })),
                        },
                        discard:
                          selection.side === 'untracked'
                            ? undefined
                            : (patch) =>
                                void run((t) =>
                                  applyPatch(t, { patch, cached: false, reverse: true }),
                                ),
                      }
              }
            />
          </>
        )}
      </div>
    </>
  );
}
