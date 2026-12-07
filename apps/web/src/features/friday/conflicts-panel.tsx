import type { GitStatusEntry } from '@jarvis/shared';
import { CheckCheck, ChevronRight, GitMerge, PartyPopper, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { fetchFile, resolveConflict } from '@/api/git';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { cn } from '@/lib/utils';
import { selectFridayTarget, useActiveStatus, useEdithStore } from '../edith/edith-store';
import { CONFLICT_LABEL } from '../edith/model';
import { findConflicts } from './conflict-markers';
import { conflictsOf } from './editor/conflicts';
import { editorStates, useActiveTabs, useFridayStore } from './friday-store';

/** Conflicts git leaves markers for; the others (deleted on one side…) have no text to merge. */
const WITH_MARKERS = new Set(['UU', 'AA']);

interface FileConflicts {
  /** 1-based line numbers of each `<<<<<<<`. */
  lines: number[];
  /** From the open, possibly unsaved buffer rather than the file on disk. */
  fromBuffer: boolean;
}

/** Every conflicted file, every conflict inside it, and a way to finish the merge. */
export function ConflictsPanel({
  selected,
  onOpen,
}: {
  selected: string | null;
  onOpen: (path: string, line?: number) => void;
}) {
  const status = useActiveStatus();
  const run = useEdithStore((s) => s.run);
  const buffers = useFridayStore((s) => s.buffers);
  const editVersion = useFridayStore((s) => s.editVersion);
  const { key } = useActiveTabs();
  const conflicted = status?.entries.filter((e) => e.kind === 'conflict') ?? [];
  const [counts, setCounts] = useState<Record<string, FileConflicts>>({});
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const paths = conflicted.map((e) => e.path).join('\n');

  // Count markers: from the open buffer when there is one, else from disk.
  useEffect(() => {
    const target = selectFridayTarget(useEdithStore.getState());
    if (!target || !paths) return;
    let cancelled = false;
    void Promise.all(
      paths.split('\n').map(async (path): Promise<[string, FileConflicts]> => {
        const state = key ? editorStates.get(`${key}\n${path}`) : undefined;
        if (state) {
          return [
            path,
            {
              lines: conflictsOf(state).map((r) => r.start + 1),
              fromBuffer: true,
            },
          ];
        }
        try {
          const file = await fetchFile(target, path);
          const lines = (file.content ?? '').split(/\r?\n/);
          return [path, { lines: findConflicts(lines).map((r) => r.start + 1), fromBuffer: false }];
        } catch {
          return [path, { lines: [], fromBuffer: false }];
        }
      }),
    ).then((entries) => {
      if (!cancelled) setCounts(Object.fromEntries(entries));
    });
    return () => {
      cancelled = true;
    };
  }, [paths, key, editVersion, buffers]);

  if (!status) return null;

  if (!conflicted.length) {
    return (
      <div className="p-3">
        <EmptyState
          icon={status.operation ? PartyPopper : GitMerge}
          title={status.operation ? 'All conflicts resolved' : 'No conflicts'}
          description={
            status.operation
              ? `Finish the ${status.operation} with Continue in the banner above.`
              : 'When a merge, rebase, cherry-pick or stash stops on conflicts, the files show up here.'
          }
          className="mt-8"
        />
      </div>
    );
  }

  const total = Object.values(counts).reduce((n, c) => n + c.lines.length, 0);

  return (
    <div className="flex h-full flex-col">
      <div className="shrink-0 border-b border-border px-3 py-2 text-xs">
        <p className="font-medium text-fg">
          {conflicted.length} conflicted file{conflicted.length === 1 ? '' : 's'}
          {total ? `, ${total} conflict${total === 1 ? '' : 's'}` : ''}
        </p>
        <p className="text-2xs text-fg-muted">
          Open a file, accept a side for each conflict (or edit freely), save, then mark it
          resolved.
        </p>
      </div>
      <ul className="min-h-0 flex-1 overflow-auto py-1 text-xs" aria-label="Conflicted files">
        {conflicted.map((entry) => (
          <ConflictFile
            key={entry.path}
            entry={entry}
            info={counts[entry.path]}
            dirty={!!(key && buffers[`${key}\n${entry.path}`]?.dirty)}
            collapsed={collapsed.has(entry.path)}
            onToggle={() =>
              setCollapsed((prev) => {
                const next = new Set(prev);
                if (next.has(entry.path)) next.delete(entry.path);
                else next.add(entry.path);
                return next;
              })
            }
            selected={entry.path === selected}
            onOpen={(line) => onOpen(entry.path, line)}
            onResolve={(strategy) =>
              void run((t) => resolveConflict(t, { path: entry.path, strategy }), {
                success:
                  strategy === 'delete'
                    ? `${entry.path} deleted`
                    : `${entry.path} marked as resolved`,
              })
            }
          />
        ))}
      </ul>
    </div>
  );
}

function ConflictFile({
  entry,
  info,
  dirty,
  collapsed,
  selected,
  onToggle,
  onOpen,
  onResolve,
}: {
  entry: GitStatusEntry;
  info: FileConflicts | undefined;
  dirty: boolean;
  collapsed: boolean;
  selected: boolean;
  onToggle: () => void;
  onOpen: (line?: number) => void;
  onResolve: (strategy: 'mark-resolved' | 'ours' | 'theirs' | 'delete') => void;
}) {
  const code = entry.conflict ?? '';
  const textual = WITH_MARKERS.has(code);
  const left = info?.lines.length ?? 0;
  return (
    <li className="border-b border-border/60 pb-1">
      <div
        className={cn('flex items-center gap-1 px-2 py-1', selected && 'bg-surface-active')}
        aria-current={selected ? 'true' : undefined}
      >
        <button
          type="button"
          onClick={onToggle}
          aria-label={collapsed ? `Expand ${entry.path}` : `Collapse ${entry.path}`}
          className="flex size-5 shrink-0 items-center justify-center rounded-sm hover:bg-surface-hover"
        >
          <ChevronRight className={cn('size-3 text-fg-subtle', !collapsed && 'rotate-90')} />
        </button>
        <button
          type="button"
          onClick={() => onOpen(info?.lines[0])}
          className="min-w-0 flex-1 truncate text-left font-medium text-danger hover:underline"
          title={entry.path}
        >
          {entry.path}
        </button>
        <span className="shrink-0 text-2xs text-fg-subtle">{CONFLICT_LABEL[code] ?? code}</span>
      </div>
      {!collapsed && (
        <div className="pl-8">
          {textual ? (
            <>
              <ul>
                {info?.lines.map((line, i) => (
                  <li key={line}>
                    <button
                      type="button"
                      onClick={() => onOpen(line)}
                      className="flex w-full items-center gap-2 rounded-sm px-2 py-0.5 text-left text-2xs hover:bg-surface-hover"
                    >
                      <GitMerge className="size-3 text-warning" />
                      Conflict {i + 1}
                      <span className="ml-auto font-mono text-fg-subtle">line {line}</span>
                    </button>
                  </li>
                ))}
              </ul>
              <div className="flex items-center gap-2 px-2 pt-1">
                <Button
                  size="xs"
                  variant={left === 0 && !dirty && info ? 'primary' : 'outline'}
                  disabled={left > 0 || dirty || !info}
                  title={
                    dirty
                      ? 'Save the file first'
                      : left
                        ? `${left} conflict${left === 1 ? '' : 's'} left`
                        : 'Stage the file (git add): the conflict is resolved'
                  }
                  onClick={() => onResolve('mark-resolved')}
                >
                  <CheckCheck /> Mark resolved
                </Button>
                <span className="text-2xs text-fg-subtle">
                  {dirty
                    ? 'Unsaved changes'
                    : left
                      ? `${left} left${info?.fromBuffer ? '' : ' on disk'}`
                      : 'No markers left'}
                </span>
              </div>
            </>
          ) : (
            <div className="flex flex-col gap-1.5 px-2 py-1 text-2xs text-fg-muted">
              <span>No text to merge — one side deleted or added the whole file.</span>
              <span className="flex flex-wrap gap-1.5">
                {/* "Ours" is gone when we deleted it (D?), "theirs" when they did (?D). */}
                {code[0] !== 'D' && (
                  <Button size="xs" variant="outline" onClick={() => onResolve('ours')}>
                    Keep ours
                  </Button>
                )}
                {code[1] !== 'D' && (
                  <Button size="xs" variant="outline" onClick={() => onResolve('theirs')}>
                    Take theirs
                  </Button>
                )}
                {code.includes('D') && (
                  <Button
                    size="xs"
                    variant="ghost"
                    className="text-danger"
                    onClick={() => onResolve('delete')}
                  >
                    <Trash2 /> Delete the file
                  </Button>
                )}
              </span>
            </div>
          )}
        </div>
      )}
    </li>
  );
}
