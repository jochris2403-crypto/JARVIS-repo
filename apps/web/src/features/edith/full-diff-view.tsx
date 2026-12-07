import type { GitDiff, GitDiffFile } from '@jarvis/shared';
import {
  ArrowLeftRight,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  FileDiff,
  ListTree,
  Search,
} from 'lucide-react';
import { useMemo, useRef, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router';
import { fetchDiff, type DiffRequest } from '@/api/git';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { Select } from '@/components/ui/select';
import { Spinner } from '@/components/ui/spinner';
import { cn } from '@/lib/utils';
import { ChangeCounts, DiffLayoutToggle, DiffView } from './diff-view';
import { useActiveStatus } from './edith-store';
import { useGitQuery } from './use-git-query';
import {
  DIFF_CONTEXTS,
  DIFF_SOURCES,
  STATUS_FILTERS,
  diffFilePath,
  diffParams,
  readDiffParams,
  statusLetter,
  type DiffContext,
  type DiffSource,
  type StatusFilter,
} from './full-diff-model';

/** Above this many changed lines, files start collapsed (expand the ones you want). */
const EXPAND_LIMIT = 4000;

/**
 * The whole diff at once: every changed file of the working tree, the staging area, a
 * commit or between two revisions, with a list of the files, filters and display options.
 */
export function FullDiffView() {
  const status = useActiveStatus();
  const [params, setParams] = useSearchParams();
  const spec = readDiffParams(params);
  const [contextLines, setContextLines] = useState<DiffContext>('3');
  const [ignoreWhitespace, setIgnoreWhitespace] = useState(false);
  const [mode, setMode] = useState<'diff' | 'files'>('diff');
  const [filter, setFilter] = useState('');
  const [statuses, setStatuses] = useState<ReadonlySet<StatusFilter>>(new Set(STATUS_FILTERS));
  // Per-file open state; files without an entry follow the default for the diff's size.
  const [openState, setOpenState] = useState<Record<string, boolean>>({});
  const [allOpen, setAllOpen] = useState<boolean | null>(null);
  const sections = useRef(new Map<string, HTMLElement>());

  const request: DiffRequest | null = (() => {
    const base = {
      ignoreWhitespace,
      context: DIFF_CONTEXTS.find((c) => c.value === contextLines)?.lines,
    };
    if (spec.source === 'commit')
      return spec.commit ? { ...base, source: 'commit', commit: spec.commit } : null;
    if (spec.source === 'range')
      return spec.from && spec.to
        ? { ...base, source: 'range', from: spec.from, to: spec.to, mergeBase: spec.mergeBase }
        : null;
    return { ...base, source: spec.source };
  })();

  const diff = useGitQuery<GitDiff>(
    (t, signal) => fetchDiff(t, request!, signal),
    [JSON.stringify(request)],
    request !== null && !!status?.head,
  );

  const files = useMemo(() => diff.data?.files ?? [], [diff.data]);
  const shown = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    return files.filter(
      (f) =>
        statuses.has(statusFilterOf(f)) &&
        (!needle ||
          diffFilePath(f).toLowerCase().includes(needle) ||
          (f.oldPath ?? '').toLowerCase().includes(needle)),
    );
  }, [files, filter, statuses]);
  const totals = useMemo(
    () =>
      files.reduce(
        (sum, f) => ({
          additions: sum.additions + f.additions,
          deletions: sum.deletions + f.deletions,
        }),
        { additions: 0, deletions: 0 },
      ),
    [files],
  );
  const openByDefault = totals.additions + totals.deletions <= EXPAND_LIMIT;
  const isOpen = (f: GitDiffFile) => {
    const key = diffFilePath(f);
    return openState[key] ?? allOpen ?? openByDefault;
  };

  const update = (next: Partial<ReturnType<typeof readDiffParams>>) =>
    setParams(diffParams({ ...spec, ...next }), { replace: true });

  const reveal = (f: GitDiffFile) => {
    const key = diffFilePath(f);
    setMode('diff');
    setOpenState((s) => ({ ...s, [key]: true }));
    requestAnimationFrame(() =>
      sections.current.get(key)?.scrollIntoView({ block: 'start', behavior: 'smooth' }),
    );
  };

  if (!status) return null;
  if (!status.head) {
    return (
      <EmptyState
        icon={FileDiff}
        title="No commits yet"
        description="Make a first commit; then changes can be compared."
        className="mt-20"
      />
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <DiffSourceBar spec={spec} onChange={update} />

      {/* Display options */}
      <div className="flex flex-wrap items-center gap-2 border-b border-border bg-surface px-3 py-1.5 text-xs">
        <SegmentedControl
          aria-label="Show"
          value={mode}
          onChange={setMode}
          options={[
            { value: 'diff', label: 'Full diff', icon: FileDiff },
            { value: 'files', label: 'Changed files only', icon: ListTree },
          ]}
        />
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-fg-subtle" />
          <Input
            aria-label="Filter files"
            placeholder="Filter files"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            className="h-7 w-48 pl-7 text-xs"
            spellCheck={false}
          />
        </div>
        <div role="group" aria-label="File status" className="flex items-center gap-1">
          {STATUS_FILTERS.map((s) => (
            <button
              key={s}
              type="button"
              aria-pressed={statuses.has(s)}
              onClick={() =>
                setStatuses((current) => {
                  const next = new Set(current);
                  if (next.has(s)) next.delete(s);
                  else next.add(s);
                  return next;
                })
              }
              className={cn(
                'rounded-md border px-1.5 py-0.5 text-2xs capitalize transition-colors',
                statuses.has(s)
                  ? 'border-accent/50 bg-accent-muted text-fg'
                  : 'border-border text-fg-subtle line-through hover:text-fg-muted',
              )}
            >
              {s}
            </button>
          ))}
        </div>
        <span className="mx-1 h-4 w-px bg-border" aria-hidden />
        <label className="flex items-center gap-1.5 text-fg-muted">
          Context
          <Select
            aria-label="Context lines"
            value={contextLines}
            onChange={(e) => setContextLines(e.target.value as DiffContext)}
            className="h-7 w-32 text-xs"
          >
            {DIFF_CONTEXTS.map((c) => (
              <option key={c.value} value={c.value}>
                {c.label}
              </option>
            ))}
          </Select>
        </label>
        <label className="flex items-center gap-1.5 text-fg-muted">
          <Checkbox
            checked={ignoreWhitespace}
            onChange={(e) => setIgnoreWhitespace(e.target.checked)}
          />
          Ignore whitespace
        </label>
        <div className="ml-auto flex items-center gap-1.5">
          {mode === 'diff' && (
            <>
              <Button
                size="xs"
                variant="ghost"
                onClick={() => {
                  setOpenState({});
                  setAllOpen(true);
                }}
              >
                <ChevronsUpDown /> Expand all
              </Button>
              <Button
                size="xs"
                variant="ghost"
                onClick={() => {
                  setOpenState({});
                  setAllOpen(false);
                }}
              >
                <ChevronsDownUp /> Collapse all
              </Button>
            </>
          )}
          <DiffLayoutToggle />
        </div>
      </div>

      {/* Summary */}
      <div className="flex items-center gap-2 border-b border-border px-3 py-1 text-2xs text-fg-muted">
        {diff.loading && <Spinner className="size-3" />}
        {diff.data && (
          <>
            <span>
              {files.length} {files.length === 1 ? 'file' : 'files'} changed
              {shown.length !== files.length && ` · ${shown.length} shown`}
            </span>
            <ChangeCounts {...totals} />
            {diff.data.truncated && (
              <span className="text-warning">
                The diff is too large to show completely; the last files are missing.
              </span>
            )}
            {spec.source === 'worktree' || spec.source === 'unstaged' ? (
              <span className="text-fg-subtle">New untracked files are not included.</span>
            ) : null}
          </>
        )}
      </div>

      {request === null ? (
        <EmptyState
          icon={FileDiff}
          title={spec.source === 'commit' ? 'Choose a commit' : 'Choose two revisions'}
          description="Type a branch, tag, commit id or HEAD~n above."
          className="mt-16"
        />
      ) : diff.error ? (
        <p role="alert" className="p-4 text-xs text-danger">
          {diff.error}
        </p>
      ) : diff.data && files.length === 0 ? (
        <EmptyState
          icon={FileDiff}
          title="No differences"
          description="There is nothing to show for this comparison."
          className="mt-16"
        />
      ) : (
        <div className="flex min-h-0 flex-1">
          {/* Changed files */}
          <nav
            aria-label="Changed files"
            className={cn(
              'flex min-h-0 flex-col overflow-auto border-r border-border py-1',
              mode === 'files' ? 'flex-1' : 'w-72 shrink-0',
            )}
          >
            {shown.map((f) => (
              <FileRow
                key={diffFilePath(f)}
                file={f}
                onOpen={() => reveal(f)}
                wide={mode === 'files'}
              />
            ))}
            {diff.data && shown.length === 0 && (
              <p className="p-3 text-xs text-fg-muted">No file matches the filter.</p>
            )}
          </nav>
          {mode === 'diff' && (
            <div className="min-w-0 flex-1 overflow-auto" aria-label="Diff">
              {shown.map((f) => {
                const key = diffFilePath(f);
                const open = isOpen(f);
                return (
                  <section
                    key={key}
                    ref={(el) => {
                      if (el) sections.current.set(key, el);
                      else sections.current.delete(key);
                    }}
                    aria-label={key}
                    className="border-b border-border [content-visibility:auto]"
                  >
                    <button
                      type="button"
                      aria-expanded={open}
                      onClick={() => setOpenState((s) => ({ ...s, [key]: !open }))}
                      className="sticky top-0 z-10 flex w-full items-center gap-2 border-b border-border bg-surface-raised px-3 py-1.5 text-left text-xs hover:bg-surface-hover"
                    >
                      {open ? (
                        <ChevronDown className="size-3.5 shrink-0 text-fg-subtle" />
                      ) : (
                        <ChevronRight className="size-3.5 shrink-0 text-fg-subtle" />
                      )}
                      <StatusBadge file={f} />
                      <span className="min-w-0 truncate font-mono text-fg">
                        {f.status === 'renamed' || f.status === 'copied' ? (
                          <>
                            <span className="text-fg-muted">{f.oldPath}</span> → {f.newPath}
                          </>
                        ) : (
                          key
                        )}
                      </span>
                      <span className="ml-auto">
                        <ChangeCounts additions={f.additions} deletions={f.deletions} />
                      </span>
                    </button>
                    {open && <DiffView file={f} className="p-2" />}
                  </section>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function statusFilterOf(f: GitDiffFile): StatusFilter {
  if (f.status === 'added') return 'added';
  if (f.status === 'deleted') return 'deleted';
  if (f.status === 'renamed' || f.status === 'copied') return 'renamed';
  return 'modified';
}

const STATUS_TONE: Record<StatusFilter, string> = {
  added: 'bg-success-muted text-success',
  deleted: 'bg-danger-muted text-danger',
  renamed: 'bg-accent-muted text-accent',
  modified: 'bg-warning-muted text-warning',
};

function StatusBadge({ file }: { file: GitDiffFile }) {
  const kind = statusFilterOf(file);
  return (
    <span
      title={file.status}
      className={cn(
        'flex size-4 shrink-0 items-center justify-center rounded-sm font-mono text-2xs font-semibold',
        STATUS_TONE[kind],
      )}
    >
      {statusLetter(file.status)}
    </span>
  );
}

function FileRow({ file, onOpen, wide }: { file: GitDiffFile; onOpen: () => void; wide: boolean }) {
  const path = diffFilePath(file);
  const slash = path.lastIndexOf('/');
  return (
    <button
      type="button"
      onClick={onOpen}
      title={path}
      className="flex w-full shrink-0 items-center gap-2 px-3 py-1 text-left text-xs hover:bg-surface-hover"
    >
      <StatusBadge file={file} />
      <span className="min-w-0 flex-1 truncate">
        <span className="text-fg">{path.slice(slash + 1)}</span>
        {slash > 0 && (
          <span className="ml-1.5 text-2xs text-fg-subtle">{path.slice(0, slash)}</span>
        )}
        {wide && file.oldPath && file.oldPath !== file.newPath && file.newPath && (
          <span className="ml-1.5 text-2xs text-fg-subtle">from {file.oldPath}</span>
        )}
      </span>
      <ChangeCounts additions={file.additions} deletions={file.deletions} />
    </button>
  );
}

/** What to compare: the working tree, the staging area, a commit or two revisions. */
function DiffSourceBar({
  spec,
  onChange,
}: {
  spec: ReturnType<typeof readDiffParams>;
  onChange: (next: Partial<ReturnType<typeof readDiffParams>>) => void;
}) {
  const [commit, setCommit] = useState(spec.commit);
  const [from, setFrom] = useState(spec.from);
  const [to, setTo] = useState(spec.to);
  // The URL can change from elsewhere (a "Full diff" button): follow it.
  const [seen, setSeen] = useState(spec);
  if (seen.commit !== spec.commit || seen.from !== spec.from || seen.to !== spec.to) {
    setSeen(spec);
    setCommit(spec.commit);
    setFrom(spec.from);
    setTo(spec.to);
  }
  const apply = (e: FormEvent) => {
    e.preventDefault();
    if (spec.source === 'commit') onChange({ commit: commit.trim() });
    else onChange({ from: from.trim(), to: to.trim() });
  };
  return (
    <form
      onSubmit={apply}
      className="flex flex-wrap items-center gap-2 border-b border-border bg-surface px-3 py-1.5 text-xs"
    >
      <SegmentedControl
        aria-label="Compare"
        value={spec.source}
        onChange={(source: DiffSource) => onChange({ source })}
        options={DIFF_SOURCES}
      />
      {spec.source === 'commit' && (
        <>
          <Input
            aria-label="Commit"
            placeholder="Commit id, HEAD~1, a tag…"
            value={commit}
            onChange={(e) => setCommit(e.target.value)}
            className="h-7 w-64 font-mono text-xs"
            spellCheck={false}
          />
          <Button size="xs" type="submit" className="h-7">
            Show
          </Button>
        </>
      )}
      {spec.source === 'range' && (
        <>
          <Input
            aria-label="From"
            placeholder="From (e.g. main)"
            value={from}
            onChange={(e) => setFrom(e.target.value)}
            className="h-7 w-48 font-mono text-xs"
            spellCheck={false}
          />
          <Button
            size="icon-xs"
            variant="ghost"
            type="button"
            aria-label="Swap"
            onClick={() => onChange({ from: to.trim(), to: from.trim() })}
          >
            <ArrowLeftRight />
          </Button>
          <Input
            aria-label="To"
            placeholder="To (e.g. HEAD)"
            value={to}
            onChange={(e) => setTo(e.target.value)}
            className="h-7 w-48 font-mono text-xs"
            spellCheck={false}
          />
          <Button size="xs" type="submit" className="h-7">
            Compare
          </Button>
          <label
            className="flex items-center gap-1.5 text-fg-muted"
            title="Like a pull request: only what “To” changed since it split from “From” (git diff From...To)"
          >
            <Checkbox
              checked={spec.mergeBase}
              onChange={(e) => onChange({ mergeBase: e.target.checked })}
            />
            Only changes since they split
          </label>
        </>
      )}
    </form>
  );
}
