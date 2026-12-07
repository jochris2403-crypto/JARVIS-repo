import type { GitLog, GitStatus, GitStatusEntry } from '@jarvis/shared';
import {
  ArrowDown,
  ArrowRight,
  ArrowUp,
  Archive,
  Database,
  FolderOpen,
  GitBranch,
  GitCommitHorizontal,
  Layers,
  TerminalSquare,
  TriangleAlert,
} from 'lucide-react';
import { useMemo, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { fetchLog, stagePaths, unstagePaths } from '@/api/git';
import { edithViewPath } from '@/app/modules';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { Switch } from '@/components/ui/switch';
import { cn } from '@/lib/utils';
import { selectActiveRepo, useActiveStatus, useEdithStore } from './edith-store';
import { CodeBadge } from './file-row';
import { CONFLICT_LABEL, groupStatus, shortSha, splitPath } from './model';
import { useGitQuery } from './use-git-query';
import { names } from '@/lib/names';

/**
 * `git status`, visualised: where each change sits on its way from the working
 * directory through the staging area into the repository. Click a file to move it.
 */
export function StatusBoard() {
  const open = useEdithStore((s) => s.statusBoardOpen);
  const setOpen = useEdithStore((s) => s.setStatusBoardOpen);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="top-[6%] max-h-[88vh] max-w-6xl overflow-hidden p-0">
        <DialogTitle className="sr-only">Git status</DialogTitle>
        <DialogDescription className="sr-only">
          Working directory, staging area and repository, with every changed file.
        </DialogDescription>
        {open && <Board onClose={() => setOpen(false)} />}
      </DialogContent>
    </Dialog>
  );
}

function Board({ onClose }: { onClose: () => void }) {
  const status = useActiveStatus();
  const repo = useEdithStore(selectActiveRepo);
  const run = useEdithStore((s) => s.run);
  const navigate = useNavigate();
  const [raw, setRaw] = useState(false);
  const head = useGitQuery<GitLog>((t, signal) => fetchLog(t, { limit: 3 }, signal));
  const groups = useMemo(() => groupStatus(status), [status]);

  if (!status) return <p className="p-6 text-xs text-fg-muted">Reading status…</p>;

  const working = [
    ...groups.unstaged.map((e) => ({ entry: e, code: e.worktree })),
    ...groups.untracked.map((e) => ({ entry: e, code: '?' as const })),
  ];
  const stage = (paths: string[], all = false) => void run((t) => stagePaths(t, { paths, all }));
  const unstage = (paths: string[], all = false) =>
    void run((t) => unstagePaths(t, { paths, all }));
  const goCommit = () => {
    onClose();
    void navigate(edithViewPath('changes'));
  };

  return (
    <div className="flex max-h-[88vh] flex-col">
      <header className="flex flex-wrap items-center gap-3 border-b border-border bg-surface px-5 py-3">
        <div className="flex min-w-0 flex-col">
          <span className="text-2xs font-semibold tracking-[0.18em] text-fg-subtle uppercase">
            {names().stark ? 'E.D.I.T.H. · git status' : 'git status'}
          </span>
          <span className="truncate text-sm font-semibold text-fg">{repo?.name}</span>
        </div>
        <BranchTrack status={status} />
        <div className="mr-8 ml-auto flex items-center gap-3 text-2xs text-fg-muted">
          {status.stashCount > 0 && (
            <span className="flex items-center gap-1">
              <Archive className="size-3" /> {status.stashCount} stashed
            </span>
          )}
          <label className="flex items-center gap-1.5">
            <TerminalSquare className="size-3" /> Terminal view
            <Switch checked={raw} onCheckedChange={setRaw} aria-label="Show as terminal output" />
          </label>
        </div>
      </header>

      {status.operation && status.operation !== 'bisect' && (
        <div className="flex items-center gap-2 border-b border-border bg-warning-muted px-5 py-2 text-xs text-warning">
          <TriangleAlert className="size-3.5" />
          <span>
            A <strong>{status.operation}</strong> is in progress
            {status.rebase ? ` (step ${status.rebase.step} of ${status.rebase.total})` : ''}.{' '}
            {groups.conflicts.length
              ? `${groups.conflicts.length} file(s) need resolving.`
              : 'Nothing is conflicted — continue it from the banner in any view.'}
          </span>
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-auto bg-bg bg-grid p-5">
        {raw ? (
          <pre className="rounded-lg border border-border bg-surface p-4 font-mono text-xs leading-relaxed whitespace-pre-wrap text-fg">
            {renderPorcelain(status)}
          </pre>
        ) : (
          <>
            {groups.conflicts.length > 0 && (
              <Lane
                title="Conflicts"
                subtitle="Both sides changed these lines — resolve, then stage"
                icon={TriangleAlert}
                tone="danger"
                className="mb-4"
              >
                <FileChips
                  items={groups.conflicts.map((e) => ({ entry: e, code: 'U' as const }))}
                  hint="Open in Changes to resolve"
                  onClick={() => goCommit()}
                  extra={(e) => CONFLICT_LABEL[e.conflict ?? ''] ?? e.conflict}
                />
              </Lane>
            )}
            <div className="grid grid-cols-[1fr_auto_1fr_auto_1fr] items-stretch gap-3">
              <Lane
                title="Working directory"
                subtitle="Edits not yet staged"
                icon={FolderOpen}
                tone="warning"
                count={working.length}
              >
                <FileChips
                  items={working}
                  hint="Click to stage"
                  onClick={(e) => stage([e.path])}
                  empty="No unstaged changes"
                />
              </Lane>
              <Flow
                label="git add"
                icon={ArrowRight}
                action={
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={!working.length}
                    onClick={() => stage([], true)}
                  >
                    Stage all
                  </Button>
                }
              />
              <Lane
                title="Staging area"
                subtitle="The index — exactly what the next commit records"
                icon={Layers}
                tone="success"
                count={groups.staged.length}
              >
                <FileChips
                  items={groups.staged.map((e) => ({ entry: e, code: e.index }))}
                  hint="Click to unstage"
                  onClick={(e) => unstage([e.path])}
                  empty="Nothing staged"
                />
                {groups.staged.length > 0 && (
                  <button
                    type="button"
                    onClick={() => unstage([], true)}
                    className="mt-2 text-2xs text-fg-subtle underline-offset-2 hover:text-fg hover:underline"
                  >
                    Unstage all
                  </button>
                )}
              </Lane>
              <Flow
                label="git commit"
                icon={ArrowRight}
                action={
                  <Button
                    size="xs"
                    variant="primary"
                    disabled={!groups.staged.length}
                    onClick={goCommit}
                  >
                    Commit…
                  </Button>
                }
              />
              <Lane title="Repository" subtitle="Committed history" icon={Database} tone="accent">
                {status.head ? (
                  <ol className="flex flex-col gap-1.5">
                    {(head.data?.commits ?? []).map((c, i) => (
                      <li
                        key={c.hash}
                        className={cn(
                          'flex flex-col rounded-md border px-2 py-1.5',
                          i === 0 ? 'border-accent/50 bg-accent-muted' : 'border-border bg-surface',
                        )}
                      >
                        <span className="flex items-center gap-1.5 text-2xs">
                          <GitCommitHorizontal className="size-3 text-accent" />
                          <code className="font-mono text-fg-muted">{shortSha(c.hash)}</code>
                          {i === 0 && <span className="text-accent">HEAD</span>}
                        </span>
                        <span className="truncate text-xs text-fg">{c.subject}</span>
                      </li>
                    ))}
                  </ol>
                ) : (
                  <p className="text-2xs text-fg-subtle">
                    No commits yet — your first commit starts the history.
                  </p>
                )}
              </Lane>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

/** Local branch ⇄ upstream, with how far each is ahead. */
function BranchTrack({ status }: { status: GitStatus }) {
  return (
    <div className="flex items-center gap-2 rounded-md border border-border bg-surface-raised px-2.5 py-1.5 text-xs">
      <GitBranch className="size-3.5 text-accent" />
      <code className="font-mono font-medium text-fg">
        {status.branch ?? `detached ${shortSha(status.head)}`}
      </code>
      {status.upstream ? (
        <>
          <span className="flex items-center gap-1 font-mono text-2xs">
            <span
              className={cn('flex items-center', status.ahead ? 'text-success' : 'text-fg-subtle')}
            >
              <ArrowUp className="size-3" />
              {status.ahead}
            </span>
            <span
              className={cn('flex items-center', status.behind ? 'text-warning' : 'text-fg-subtle')}
            >
              <ArrowDown className="size-3" />
              {status.behind}
            </span>
          </span>
          <code className="font-mono text-fg-muted">{status.upstream}</code>
          <span className="text-2xs text-fg-subtle">
            {status.ahead === 0 && status.behind === 0
              ? 'up to date'
              : status.ahead && status.behind
                ? 'diverged'
                : status.ahead
                  ? 'ready to push'
                  : 'pull to catch up'}
          </span>
        </>
      ) : (
        <span className="text-2xs text-fg-subtle">{status.branch ? 'not published yet' : ''}</span>
      )}
    </div>
  );
}

function Lane({
  title,
  subtitle,
  icon: Icon,
  tone,
  count,
  className,
  children,
}: {
  title: string;
  subtitle: string;
  icon: typeof Database;
  tone: 'warning' | 'success' | 'accent' | 'danger';
  count?: number;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section
      aria-label={title}
      className={cn(
        'flex min-w-0 flex-col rounded-lg border bg-surface p-3 shadow-raised',
        {
          'border-warning/40': tone === 'warning',
          'border-success/40': tone === 'success',
          'border-accent/40': tone === 'accent',
          'border-danger/50': tone === 'danger',
        },
        className,
      )}
    >
      <header className="mb-2.5 flex items-start gap-2">
        <span
          className={cn('flex size-7 shrink-0 items-center justify-center rounded-md', {
            'bg-warning-muted text-warning': tone === 'warning',
            'bg-success-muted text-success': tone === 'success',
            'bg-accent-muted text-accent': tone === 'accent',
            'bg-danger-muted text-danger': tone === 'danger',
          })}
        >
          <Icon className="size-3.5" />
        </span>
        <div className="min-w-0">
          <h3 className="flex items-center gap-1.5 text-xs font-semibold text-fg">
            {title}
            {count !== undefined && (
              <span className="font-mono text-2xs text-fg-subtle">{count}</span>
            )}
          </h3>
          <p className="text-2xs text-fg-subtle">{subtitle}</p>
        </div>
      </header>
      <div className="min-h-0 flex-1">{children}</div>
    </section>
  );
}

function Flow({
  label,
  icon: Icon,
  action,
}: {
  label: string;
  icon: typeof ArrowRight;
  action: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 px-1">
      <code className="font-mono text-2xs text-fg-subtle">{label}</code>
      <span className="flex items-center text-accent">
        <span className="h-px w-8 bg-gradient-to-r from-transparent to-accent" />
        <Icon className="size-4" />
      </span>
      {action}
    </div>
  );
}

function FileChips({
  items,
  onClick,
  hint,
  empty,
  extra,
}: {
  items: { entry: GitStatusEntry; code: GitStatusEntry['index'] }[];
  onClick: (e: GitStatusEntry) => void;
  hint: string;
  empty?: string;
  extra?: (e: GitStatusEntry) => ReactNode;
}) {
  if (!items.length) return <p className="py-3 text-center text-2xs text-fg-subtle">{empty}</p>;
  return (
    <ul className="flex max-h-[46vh] flex-col gap-1 overflow-y-auto pr-0.5">
      {items.map(({ entry, code }) => {
        const { dir, name } = splitPath(entry.path);
        return (
          <li key={`${code}:${entry.path}`}>
            <button
              type="button"
              title={`${hint}: ${entry.path}`}
              aria-label={`${hint}: ${entry.path}`}
              onClick={() => onClick(entry)}
              className="group flex w-full items-center gap-2 rounded-md border border-border bg-surface-raised px-2 py-1 text-left text-xs transition-all hover:-translate-y-px hover:border-accent/60 hover:shadow-raised focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            >
              <CodeBadge code={code} />
              <span className="flex min-w-0 flex-col">
                <span className="truncate font-medium text-fg">{name}</span>
                {(dir || extra) && (
                  <span className="truncate font-mono text-2xs text-fg-subtle">
                    {extra ? extra(entry) : dir}
                  </span>
                )}
              </span>
              <span className="ml-auto shrink-0 text-2xs text-accent opacity-0 transition-opacity group-hover:opacity-100">
                {hint.replace('Click to ', '')}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/** The same information as plain `git status` would print it. */
function renderPorcelain(status: GitStatus): string {
  const g = groupStatus(status);
  const lines: string[] = [];
  lines.push(
    status.branch ? `On branch ${status.branch}` : `HEAD detached at ${shortSha(status.head)}`,
  );
  if (status.upstream) {
    if (status.ahead && status.behind)
      lines.push(
        `Your branch and '${status.upstream}' have diverged,\nand have ${status.ahead} and ${status.behind} different commits each, respectively.`,
      );
    else if (status.ahead)
      lines.push(`Your branch is ahead of '${status.upstream}' by ${status.ahead} commit(s).`);
    else if (status.behind)
      lines.push(`Your branch is behind '${status.upstream}' by ${status.behind} commit(s).`);
    else lines.push(`Your branch is up to date with '${status.upstream}'.`);
  }
  if (!status.head) lines.push('', 'No commits yet');
  if (status.operation) lines.push('', `You are in the middle of a ${status.operation}.`);
  const word: Record<string, string> = {
    M: 'modified',
    A: 'new file',
    D: 'deleted',
    R: 'renamed',
    C: 'copied',
    T: 'typechange',
  };
  if (g.conflicts.length) {
    lines.push('', 'Unmerged paths:');
    g.conflicts.forEach((e) =>
      lines.push(
        `\t${(CONFLICT_LABEL[e.conflict ?? ''] ?? 'conflict').toLowerCase()}:   ${e.path}`,
      ),
    );
  }
  if (g.staged.length) {
    lines.push('', 'Changes to be committed:');
    g.staged.forEach((e) =>
      lines.push(
        `\t${(word[e.index] ?? e.index).padEnd(11)} ${e.origPath ? `${e.origPath} -> ` : ''}${e.path}`,
      ),
    );
  }
  if (g.unstaged.length) {
    lines.push('', 'Changes not staged for commit:');
    g.unstaged.forEach((e) =>
      lines.push(`\t${(word[e.worktree] ?? e.worktree).padEnd(11)} ${e.path}`),
    );
  }
  if (g.untracked.length) {
    lines.push('', 'Untracked files:');
    g.untracked.forEach((e) => lines.push(`\t${e.path}`));
  }
  if (!status.entries.length) lines.push('', 'nothing to commit, working tree clean');
  return lines.join('\n');
}
