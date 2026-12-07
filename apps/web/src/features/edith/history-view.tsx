import type { GitCommit, GitCommitDetail, GitDiff, GitLog, GitRefDecoration } from '@jarvis/shared';
import {
  Cherry,
  Copy,
  GitBranchPlus,
  GitCommitHorizontal,
  GitCompareArrows,
  History as HistoryIcon,
  ListRestart,
  LogIn,
  RotateCcw,
  Search,
  Tag,
  Undo2,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router';
import {
  checkout,
  cherryPick,
  createBranch,
  createTag,
  fetchCommit,
  fetchDiff,
  fetchLog,
  reset,
  revert,
} from '@/api/git';
import { edithViewPath } from '@/app/modules';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { Switch } from '@/components/ui/switch';
import { copyText } from '@/lib/clipboard';
import { notify } from '@/lib/notify';
import { cn, formatRelativeTime } from '@/lib/utils';
import { ChangeCounts, DiffLayoutToggle, DiffView } from './diff-view';
import { fullDiffHref } from './full-diff-model';
import { useActiveStatus, useEdithStore } from './edith-store';
import { laneColor, layoutGraph, type GraphRow } from './graph';
import { shortSha } from './model';
import { PromptDialog } from './prompt-dialog';
import { useGitQuery } from './use-git-query';

const PAGE = 300;
const ROW_H = 30;
const LANE_W = 14;

/** The commit graph across branches, with what you can do to any commit. */
export function HistoryView() {
  const [all, setAll] = useState(true);
  const [query, setQuery] = useState('');
  const [grep, setGrep] = useState('');
  const [limit, setLimit] = useState(PAGE);
  const [selected, setSelected] = useState<string[]>([]);

  useEffect(() => {
    const t = setTimeout(() => setGrep(query.trim()), 300);
    return () => clearTimeout(t);
  }, [query]);

  const log = useGitQuery<GitLog>(
    (t, signal) => fetchLog(t, { all, grep: grep || undefined, limit }, signal),
    [all, grep, limit],
  );
  const commits = useMemo(() => log.data?.commits ?? [], [log.data]);
  const rows = useMemo(() => layoutGraph(commits), [commits]);
  const lanes = Math.min(12, Math.max(1, ...rows.map((r) => r.width + 1)));
  const focus = selected.at(-1) ?? null;

  const click = (hash: string, e: React.MouseEvent) => {
    if (e.metaKey || e.ctrlKey) {
      setSelected((s) => (s.includes(hash) ? s.filter((h) => h !== hash) : [...s, hash]));
    } else if (e.shiftKey && selected.length) {
      const a = commits.findIndex((c) => c.hash === selected.at(-1));
      const b = commits.findIndex((c) => c.hash === hash);
      const [from, to] = a < b ? [a, b] : [b, a];
      setSelected(commits.slice(from, to + 1).map((c) => c.hash));
    } else setSelected([hash]);
  };

  return (
    <div className="flex h-full min-h-0">
      <div className="flex min-w-0 flex-1 flex-col border-r border-border">
        <div className="flex items-center gap-3 border-b border-border bg-surface px-3 py-1.5">
          <div className="relative w-72">
            <Search className="absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-fg-subtle" />
            <Input
              aria-label="Search commit messages"
              placeholder="Search messages…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              className="h-7 pl-7 text-xs"
            />
          </div>
          <label className="flex items-center gap-1.5 text-2xs text-fg-muted">
            <Switch checked={all} onCheckedChange={setAll} aria-label="All branches" /> All branches
          </label>
          <span className="ml-auto text-2xs text-fg-subtle">
            {selected.length > 1 ? `${selected.length} selected · ` : ''}Ctrl/⌘-click or Shift-click
            to pick several
          </span>
          {log.loading && <Spinner className="size-3.5" />}
        </div>
        <div
          className="min-h-0 flex-1 overflow-auto"
          role="listbox"
          aria-label="Commits"
          aria-multiselectable
        >
          {log.error ? (
            <p className="p-4 text-xs text-danger">{log.error}</p>
          ) : !log.loading && commits.length === 0 ? (
            <EmptyState
              icon={HistoryIcon}
              title="No commits"
              description={
                grep ? 'Nothing matches that search.' : 'This repository has no history yet.'
              }
              className="mt-16"
            />
          ) : (
            <>
              {commits.map((c, i) => (
                <CommitRow
                  key={c.hash}
                  commit={c}
                  row={rows[i]!}
                  lanes={lanes}
                  selected={selected.includes(c.hash)}
                  onClick={(e) => click(c.hash, e)}
                />
              ))}
              {log.data?.hasMore && (
                <div className="p-2 text-center">
                  <Button size="xs" onClick={() => setLimit((l) => l + PAGE)}>
                    Load more
                  </Button>
                </div>
              )}
            </>
          )}
        </div>
      </div>
      <div className="flex w-[30rem] max-w-[50%] min-w-80 shrink-0 flex-col bg-surface">
        {focus ? (
          <CommitPanel key={focus} hash={focus} selection={selected} onSelect={setSelected} />
        ) : (
          <EmptyState
            icon={GitCommitHorizontal}
            title="Pick a commit"
            description="See its changes and what you can do with it."
            className="m-auto"
          />
        )}
      </div>
    </div>
  );
}

function CommitRow({
  commit,
  row,
  lanes,
  selected,
  onClick,
}: {
  commit: GitCommit;
  row: GraphRow;
  lanes: number;
  selected: boolean;
  onClick: (e: React.MouseEvent) => void;
}) {
  const width = lanes * LANE_W + 8;
  const x = (lane: number) => 4 + lane * LANE_W + LANE_W / 2;
  const mid = ROW_H / 2;
  const merge = commit.parents.length > 1;
  return (
    <div
      role="option"
      aria-selected={selected}
      onClick={onClick}
      className={cn(
        'flex cursor-pointer items-center gap-2 pr-3 text-xs select-none',
        selected ? 'bg-accent-muted' : 'hover:bg-surface-hover',
      )}
      style={{ height: ROW_H }}
    >
      <svg width={width} height={ROW_H} className="shrink-0" aria-hidden>
        {row.through.map(({ from, to }, k) =>
          from === to ? (
            <line
              key={`t${k}`}
              x1={x(from)}
              y1={0}
              x2={x(to)}
              y2={ROW_H}
              stroke={laneColor(from)}
              strokeWidth={1.5}
            />
          ) : (
            <path
              key={`t${k}`}
              d={`M${x(from)} 0 C ${x(from)} ${mid}, ${x(to)} ${mid / 2}, ${x(to)} ${mid}`}
              stroke={laneColor(from)}
              strokeWidth={1.5}
              fill="none"
            />
          ),
        )}
        {row.toParents.map((lane, k) => (
          <path
            key={`p${k}`}
            d={
              lane === row.column
                ? `M${x(row.column)} ${mid} L ${x(lane)} ${ROW_H}`
                : `M${x(row.column)} ${mid} C ${x(row.column)} ${ROW_H}, ${x(lane)} ${mid}, ${x(lane)} ${ROW_H}`
            }
            stroke={laneColor(lane)}
            strokeWidth={1.5}
            fill="none"
          />
        ))}
        <circle
          cx={x(row.column)}
          cy={mid}
          r={merge ? 3.5 : 4.5}
          fill={merge ? 'var(--surface)' : laneColor(row.column)}
          stroke={laneColor(row.column)}
          strokeWidth={merge ? 2 : 1.5}
        />
      </svg>
      <div className="flex min-w-0 flex-1 items-center gap-1.5">
        {commit.refs
          .filter((r) => r.kind !== 'head')
          .map((r) => (
            <RefBadge
              key={`${r.kind}:${r.name}`}
              r={r}
              head={commit.refs.some((h) => h.kind === 'head') && r.kind === 'branch'}
            />
          ))}
        <span className="truncate text-fg">{commit.subject}</span>
      </div>
      <span className="w-28 shrink-0 truncate text-2xs text-fg-muted">{commit.authorName}</span>
      <span className="w-20 shrink-0 text-right text-2xs text-fg-subtle" title={commit.authorDate}>
        {formatRelativeTime(Date.parse(commit.authorDate))}
      </span>
      <code className="w-14 shrink-0 text-right font-mono text-2xs text-fg-subtle">
        {shortSha(commit.hash)}
      </code>
    </div>
  );
}

function RefBadge({ r, head }: { r: GitRefDecoration; head?: boolean }) {
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center gap-1 rounded-sm px-1 font-mono text-[0.625rem] leading-4',
        r.kind === 'branch' && (head ? 'bg-accent text-accent-fg' : 'bg-accent-muted text-accent'),
        r.kind === 'remote' && 'bg-surface-raised text-fg-muted ring-1 ring-border-strong',
        r.kind === 'tag' && 'bg-warning-muted text-warning',
        (r.kind === 'stash' || r.kind === 'other') && 'bg-surface-raised text-fg-subtle',
      )}
    >
      {r.kind === 'tag' && <Tag className="size-2.5" />}
      {r.name}
    </span>
  );
}

type Pending =
  | { kind: 'branch' }
  | { kind: 'tag' }
  | { kind: 'reset'; mode: 'soft' | 'mixed' | 'hard' }
  | { kind: 'revert' }
  | null;

function CommitPanel({
  hash,
  selection,
  onSelect,
}: {
  hash: string;
  selection: string[];
  onSelect: (s: string[]) => void;
}) {
  const status = useActiveStatus();
  const run = useEdithStore((s) => s.run);
  const setRebaseBase = useEdithStore((s) => s.setRebaseBase);
  const navigate = useNavigate();
  const detail = useGitQuery<GitCommitDetail>((t, signal) => fetchCommit(t, hash, signal), [hash]);
  const [file, setFile] = useState<string | null>(null);
  const [pending, setPending] = useState<Pending>(null);
  const many = selection.length > 1;
  // Cherry-pick and revert apply oldest first.
  const ordered = [...selection].reverse();

  if (detail.loading && !detail.data) {
    return (
      <div className="flex items-center gap-2 p-4 text-xs text-fg-muted">
        <Spinner className="size-3.5" /> Reading commit…
      </div>
    );
  }
  if (detail.error) return <p className="p-4 text-xs text-danger">{detail.error}</p>;
  const d = detail.data;
  if (!d) return null;
  const c = d.commit;
  const onCurrent = status?.head === c.hash;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="border-b border-border p-3">
        <div className="mb-2 flex flex-wrap items-center gap-1.5">
          <Button
            size="xs"
            variant="primary"
            onClick={() =>
              void run((t) => cherryPick(t, { commits: ordered }), {
                success: many
                  ? `Cherry-picked ${selection.length} commits`
                  : `Cherry-picked ${shortSha(c.hash)}`,
              })
            }
            disabled={onCurrent && !many}
          >
            <Cherry /> Cherry-pick{many ? ` ${selection.length}` : ''} onto{' '}
            {status?.branch ?? 'HEAD'}
          </Button>
          <Button size="xs" onClick={() => setPending({ kind: 'revert' })}>
            <Undo2 /> Revert{many ? ` ${selection.length}` : ''}
          </Button>
          {!many && (
            <>
              <Button size="xs" onClick={() => setPending({ kind: 'branch' })}>
                <GitBranchPlus /> Branch here
              </Button>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button size="xs" variant="ghost">
                    More…
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-72">
                  <DropdownMenuItem onSelect={() => setPending({ kind: 'tag' })}>
                    <Tag /> Tag this commit…
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onSelect={() =>
                      void run((t) => checkout(t, { ref: c.hash }), {
                        success: `Checked out ${shortSha(c.hash)} (detached)`,
                      })
                    }
                  >
                    <LogIn /> Check out (detached HEAD)
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onSelect={() => {
                      setRebaseBase(c.hash);
                      void navigate(edithViewPath('rebase'));
                    }}
                  >
                    <ListRestart /> Interactive rebase: rewrite commits after this
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuLabel>
                    Reset {status?.branch ?? 'HEAD'} to this commit
                  </DropdownMenuLabel>
                  <DropdownMenuItem onSelect={() => setPending({ kind: 'reset', mode: 'soft' })}>
                    <RotateCcw /> Soft — keep changes staged
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => setPending({ kind: 'reset', mode: 'mixed' })}>
                    <RotateCcw /> Mixed — keep changes unstaged
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    className="text-danger"
                    onSelect={() => setPending({ kind: 'reset', mode: 'hard' })}
                  >
                    <RotateCcw /> Hard — discard everything after it
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    onSelect={() => navigate(fullDiffHref({ source: 'commit', commit: c.hash }))}
                  >
                    <GitCompareArrows /> Full diff of this commit
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onSelect={() =>
                      navigate(fullDiffHref({ source: 'range', from: c.hash, to: 'HEAD' }))
                    }
                  >
                    <GitCompareArrows /> Compare with HEAD
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onSelect={() =>
                      void copyText(c.hash).then(() => notify('success', 'Commit id copied'))
                    }
                  >
                    <Copy /> Copy commit id
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </>
          )}
          {many && (
            <Button size="xs" variant="ghost" onClick={() => onSelect([hash])}>
              Clear selection
            </Button>
          )}
        </div>
        <h2 className="text-sm font-semibold text-fg">{c.subject}</h2>
        {c.body && <p className="mt-1 text-xs whitespace-pre-wrap text-fg-muted">{c.body}</p>}
        <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-2xs">
          <dt className="text-fg-subtle">Commit</dt>
          <dd className="font-mono text-fg-muted">{c.hash}</dd>
          <dt className="text-fg-subtle">Author</dt>
          <dd className="text-fg-muted">
            {c.authorName} &lt;{c.authorEmail}&gt; · {new Date(c.authorDate).toLocaleString()}
          </dd>
          {c.committerName !== c.authorName && (
            <>
              <dt className="text-fg-subtle">Committer</dt>
              <dd className="text-fg-muted">{c.committerName}</dd>
            </>
          )}
          <dt className="text-fg-subtle">Parents</dt>
          <dd className="font-mono text-fg-muted">
            {c.parents.length ? c.parents.map((p) => shortSha(p)).join(', ') : 'none (root commit)'}
          </dd>
        </dl>
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        <ul className="border-b border-border p-1.5" aria-label="Changed files">
          {d.files.map((f) => (
            <li key={f.path}>
              <button
                type="button"
                onClick={() => setFile(file === f.path ? null : f.path)}
                className={cn(
                  'flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-xs',
                  file === f.path ? 'bg-surface-active' : 'hover:bg-surface-hover',
                )}
              >
                <span className="w-3 font-mono text-2xs font-bold text-fg-muted">{f.status}</span>
                <span className="min-w-0 flex-1 truncate font-mono text-fg">
                  {f.origPath ? `${f.origPath} → ` : ''}
                  {f.path}
                </span>
                <ChangeCounts additions={f.additions ?? 0} deletions={f.deletions ?? 0} />
              </button>
            </li>
          ))}
          {d.files.length === 0 && (
            <li className="px-2 py-1 text-2xs text-fg-subtle">
              No file changes (empty or merge commit).
            </li>
          )}
        </ul>
        {file && <CommitFileDiff hash={c.hash} path={file} />}
      </div>

      <PromptDialog
        open={pending?.kind === 'branch'}
        onOpenChange={(o) => !o && setPending(null)}
        title={`New branch at ${shortSha(c.hash)}`}
        fields={[{ id: 'name', label: 'Branch name', placeholder: 'feature/new-suit', mono: true }]}
        confirmLabel="Create and switch"
        onSubmit={({ name }) =>
          run((t) => createBranch(t, { name: name!.trim(), startPoint: c.hash, checkout: true }), {
            success: `Switched to ${name}`,
          })
        }
      />
      <PromptDialog
        open={pending?.kind === 'tag'}
        onOpenChange={(o) => !o && setPending(null)}
        title={`Tag ${shortSha(c.hash)}`}
        fields={[
          { id: 'name', label: 'Tag name', placeholder: 'v1.0.0', mono: true },
          {
            id: 'message',
            label: 'Message',
            optional: true,
            multiline: true,
            hint: 'With a message the tag is annotated.',
          },
        ]}
        confirmLabel="Create tag"
        onSubmit={({ name, message }) =>
          run(
            (t) =>
              createTag(t, {
                name: name!.trim(),
                ref: c.hash,
                message: message?.trim() ? message : undefined,
              }),
            { success: `Tagged ${name}` },
          )
        }
      />
      <ConfirmDialog
        open={pending?.kind === 'reset'}
        onOpenChange={(o) => !o && setPending(null)}
        destructive={pending?.kind === 'reset' && pending.mode === 'hard'}
        title={`Reset ${status?.branch ?? 'HEAD'} to ${shortSha(c.hash)}?`}
        description={
          pending?.kind === 'reset' && pending.mode === 'hard'
            ? 'Every commit after this one leaves the branch, and all uncommitted changes are thrown away. Commits stay recoverable from the reflog for a while; uncommitted changes do not.'
            : 'Commits after this one leave the branch; their changes stay in your working tree so you can commit them differently.'
        }
        confirmLabel={`Reset (${pending?.kind === 'reset' ? pending.mode : ''})`}
        onConfirm={() => {
          if (pending?.kind === 'reset')
            return run((t) => reset(t, { ref: c.hash, mode: pending.mode }), {
              success: 'Branch reset',
            });
        }}
      />
      <ConfirmDialog
        open={pending?.kind === 'revert'}
        onOpenChange={(o) => !o && setPending(null)}
        title={many ? `Revert ${selection.length} commits?` : `Revert “${c.subject}”?`}
        description="New commits are added that undo these changes. History is not rewritten, so this is safe on shared branches."
        confirmLabel="Revert"
        onConfirm={() => run((t) => revert(t, { commits: selection }), { success: 'Reverted' })}
      />
    </div>
  );
}

function CommitFileDiff({ hash, path }: { hash: string; path: string }) {
  const diff = useGitQuery<GitDiff>(
    (t, signal) => fetchDiff(t, { source: 'commit', commit: hash, path }, signal),
    [hash, path],
  );
  if (diff.loading && !diff.data) {
    return (
      <div className="flex items-center gap-2 p-3 text-xs text-fg-muted">
        <Spinner className="size-3.5" /> Computing diff…
      </div>
    );
  }
  const file = diff.data?.files[0];
  if (!file) return <p className="p-3 text-xs text-fg-muted">No textual change.</p>;
  return (
    <div className="p-2">
      <div className="mb-2 flex justify-end">
        <DiffLayoutToggle />
      </div>
      <DiffView file={file} />
    </div>
  );
}
