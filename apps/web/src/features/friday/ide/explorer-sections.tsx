import type { GitCommit, GitSearchMatch } from '@jarvis/shared';
import {
  Bookmark,
  ChevronRight,
  GitCommitHorizontal,
  History,
  ListTree,
  ListTodo,
  RefreshCw,
  Save,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { fetchLog, searchFiles } from '@/api/git';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { Tooltip } from '@/components/ui/tooltip';
import { errorMessage } from '@/lib/errors';
import { cn } from '@/lib/utils';
import { isGitTarget, keyOf, selectFridayTarget, useEdithStore } from '../../edith/edith-store';
import { editorStates, getActiveView, useActiveTabs, useFridayStore } from '../friday-store';
import { shortcutHint } from '../shortcuts';
import { relativeTime } from './blame';
import { setBookmarkLines } from './bookmarks';
import { useIdeStore, type IdeSection } from './ide-store';
import { historyFile, listSnapshots, type Snapshot } from './local-history';
import { cachedSymbols, enclosingSymbols } from './scopes';

/** VS Code-style collapsible sections under the explorer's file tree. */
export function ExplorerSections() {
  return (
    <div className="flex max-h-[60%] min-h-0 shrink-0 flex-col overflow-y-auto border-t border-border">
      <Section id="outline" title="Outline" icon={ListTree} hint="showOutline">
        <OutlineSection />
      </Section>
      <Section id="bookmarks" title="Bookmarks" icon={Bookmark} hint="showBookmarks">
        <BookmarksSection />
      </Section>
      <Section id="timeline" title="Timeline" icon={History} hint="showTimeline">
        <TimelineSection />
      </Section>
      <Section id="todos" title="TODOs" icon={ListTodo} hint="showTodos">
        <TodosSection />
      </Section>
    </div>
  );
}

function Section({
  id,
  title,
  icon: Icon,
  hint,
  children,
}: {
  id: IdeSection;
  title: string;
  icon: typeof Bookmark;
  hint: string;
  children: ReactNode;
}) {
  const open = useIdeStore((s) => s.sections[id]);
  const setSection = useIdeStore((s) => s.setSection);
  return (
    <section
      data-ide-section={id}
      aria-label={title}
      className="border-b border-border last:border-b-0"
    >
      <Tooltip content={`${title} (${shortcutHint(hint)})`} side="right">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setSection(id, !open)}
          className="flex h-7 w-full items-center gap-1.5 px-2 text-2xs font-semibold tracking-wide text-fg-subtle uppercase hover:text-fg"
        >
          <ChevronRight className={cn('size-3 transition-transform', open && 'rotate-90')} />
          <Icon className="size-3" />
          {title}
        </button>
      </Tooltip>
      {open && <div className="pb-1.5">{children}</div>}
    </section>
  );
}

function Empty({ children }: { children: ReactNode }) {
  return <p className="px-3 py-1 text-2xs text-fg-subtle">{children}</p>;
}

function jumpTo(pos: number) {
  const view = getActiveView();
  if (!view) return;
  view.dispatch({ selection: { anchor: pos }, scrollIntoView: true });
  view.focus();
}

// ── Outline ─────────────────────────────────────────────────────────────────

function OutlineSection() {
  const { active } = useActiveTabs();
  const buffer = useFridayStore((s) => (active ? s.buffers[active] : undefined));
  useFridayStore((s) => s.editVersion);
  const cursor = useFridayStore((s) => s.cursor);
  const [filter, setFilter] = useState('');
  const state = buffer ? editorStates.get(buffer.id) : undefined;
  const symbols = useMemo(
    () => (state && buffer ? cachedSymbols(state, buffer.path) : []),
    [state, buffer],
  );
  if (!buffer || !state)
    return <Empty>Open a file to see its classes, methods and headings.</Empty>;
  if (!symbols.length) return <Empty>No symbols found in {buffer.path.split('/').pop()}.</Empty>;
  const line = Math.min(cursor.line, state.doc.lines);
  const here = new Set(enclosingSymbols(state, symbols, state.doc.line(line).from));
  const needle = filter.trim().toLowerCase();
  const shown = needle ? symbols.filter((s) => s.name.toLowerCase().includes(needle)) : symbols;
  return (
    <div className="flex flex-col gap-1">
      <input
        data-autofocus
        aria-label="Filter outline"
        placeholder="Filter symbols"
        value={filter}
        onChange={(e) => setFilter(e.target.value)}
        className="mx-2 h-6 rounded-sm border border-border bg-bg px-2 text-xs text-fg outline-none placeholder:text-fg-subtle focus:border-accent"
      />
      <ul role="tree" aria-label="Outline" className="max-h-64 overflow-y-auto">
        {shown.map((s) => (
          <li key={`${s.from}:${s.name}`} role="treeitem" aria-selected={here.has(s)}>
            <button
              type="button"
              onClick={() => jumpTo(s.from)}
              style={{ paddingLeft: `${0.75 + (needle ? 0 : s.depth) * 0.75}rem` }}
              className={cn(
                'flex w-full items-center gap-1.5 py-0.5 pr-2 text-left text-xs hover:bg-surface-hover',
                here.has(s) ? 'text-accent' : 'text-fg-muted',
              )}
            >
              <span className="w-12 shrink-0 truncate text-2xs text-fg-subtle">{s.kind}</span>
              <span className="truncate font-mono">{s.name}</span>
              <span className="ml-auto shrink-0 text-2xs text-fg-subtle">{s.line}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

// ── Bookmarks ───────────────────────────────────────────────────────────────

function BookmarksSection() {
  const { key } = useActiveTabs();
  const bookmarks = useIdeStore((s) => (key ? s.bookmarks[key] : undefined));
  const setBookmarks = useIdeStore((s) => s.setBookmarks);
  const buffers = useFridayStore((s) => s.buffers);
  const open = useFridayStore((s) => s.open);
  const entries = Object.entries(bookmarks ?? {}).flatMap(([path, lines]) =>
    lines.map((line) => ({ path, line })),
  );
  if (!key || !entries.length) {
    return (
      <Empty>No bookmarks. Press {shortcutHint('toggleBookmark')} on a line to add one.</Empty>
    );
  }
  const lineText = (path: string, line: number) => {
    const b = Object.values(buffers).find((x) => x.key === key && x.path === path);
    const state = b ? editorStates.get(b.id) : undefined;
    return state && line <= state.doc.lines ? state.doc.line(line).text.trim() : '';
  };
  const remove = (path: string, line: number) => {
    const rest = (bookmarks?.[path] ?? []).filter((l) => l !== line);
    setBookmarks(key, path, rest);
    const b = Object.values(buffers).find((x) => x.key === key && x.path === path);
    const view = getActiveView();
    if (b && view && view.state === editorStates.get(b.id)) {
      view.dispatch({ effects: setBookmarkLines.of(rest) });
    } else if (b && editorStates.has(b.id)) {
      editorStates.set(
        b.id,
        editorStates.get(b.id)!.update({ effects: setBookmarkLines.of(rest) }).state,
      );
    }
  };
  return (
    <ul aria-label="Bookmarks" className="max-h-56 overflow-y-auto">
      {entries.map(({ path, line }) => (
        <li key={`${path}:${line}`} className="group flex items-center hover:bg-surface-hover">
          <button
            type="button"
            onClick={() => void open(path, { line })}
            className="flex min-w-0 flex-1 items-center gap-1.5 py-0.5 pl-3 text-left text-xs text-fg-muted"
          >
            <Bookmark className="size-3 shrink-0 text-accent" />
            <span className="shrink-0 font-mono text-fg">
              {path.split('/').pop()}:{line}
            </span>
            <span className="truncate font-mono text-2xs text-fg-subtle">
              {lineText(path, line)}
            </span>
          </button>
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={`Remove bookmark ${path}:${line}`}
            className="mr-1 opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
            onClick={() => remove(path, line)}
          >
            <X />
          </Button>
        </li>
      ))}
    </ul>
  );
}

// ── Timeline ────────────────────────────────────────────────────────────────

type TimelineItem =
  | { kind: 'local'; time: number; snapshot: Snapshot }
  | { kind: 'commit'; time: number; commit: GitCommit };

function TimelineSection() {
  const { active } = useActiveTabs();
  const buffer = useFridayStore((s) => (active ? s.buffers[active] : undefined));
  const setCompare = useIdeStore((s) => s.setCompare);
  const [result, setResult] = useState<{
    items: TimelineItem[];
    error: string | null;
  } | null>(null);
  const hash = buffer?.hash;
  const path = buffer?.path;
  const key = buffer?.key;
  const target = buffer?.target;

  useEffect(() => {
    if (!path || !key || !target) return;
    let live = true;
    let error: string | null = null;
    void Promise.all([
      listSnapshots(historyFile(key, path)).catch(() => [] as Snapshot[]),
      (isGitTarget(target)
        ? fetchLog(target, { path, limit: 30 })
        : Promise.resolve({ commits: [] as GitCommit[] })
      )
        .then((log) => log.commits)
        .catch((e: unknown) => {
          error = errorMessage(e);
          return [] as GitCommit[];
        }),
    ]).then(([snapshots, commits]) => {
      if (!live) return;
      setResult({
        error,
        items: [
          ...snapshots.map((snapshot) => ({
            kind: 'local' as const,
            time: snapshot.time,
            snapshot,
          })),
          ...commits.map((commit) => ({
            kind: 'commit' as const,
            time: Date.parse(commit.authorDate) || 0,
            commit,
          })),
        ].sort((a, b) => b.time - a.time),
      });
    });
    return () => {
      live = false;
    };
  }, [path, key, target, hash]);

  if (!buffer) return <Empty>Open a file to see its saved versions and commits.</Empty>;
  const items = result?.items;
  const error = result?.error;
  if (!items) {
    return (
      <p className="flex items-center gap-2 px-3 py-1 text-2xs text-fg-muted">
        <Spinner className="size-3" /> Reading history…
      </p>
    );
  }
  if (!items.length) {
    return (
      <Empty>No history yet. Every save keeps a local copy here, with the file's commits.</Empty>
    );
  }
  return (
    <ul aria-label="Timeline" className="max-h-64 overflow-y-auto">
      {error && <Empty>{error}</Empty>}
      {items.map((item) =>
        item.kind === 'local' ? (
          <li key={`l${item.snapshot.id}`}>
            <button
              type="button"
              title="Compare this saved version with the editor"
              onClick={() =>
                setCompare({
                  bufferId: buffer.id,
                  kind: 'text',
                  label: `saved ${relativeTime(item.time / 1000)}`,
                  text: item.snapshot.content,
                  restorable: true,
                })
              }
              className="flex w-full items-center gap-1.5 py-0.5 pr-2 pl-3 text-left text-xs text-fg-muted hover:bg-surface-hover"
            >
              <Save className="size-3 shrink-0 text-fg-subtle" />
              <span className="truncate">Saved</span>
              <span className="ml-auto shrink-0 text-2xs text-fg-subtle">
                {relativeTime(item.time / 1000)}
              </span>
            </button>
          </li>
        ) : (
          <li key={`c${item.commit.hash}`}>
            <button
              type="button"
              title={`${item.commit.hash.slice(0, 10)} · ${item.commit.authorName}\nCompare this commit's version with the editor`}
              onClick={() =>
                setCompare({ bufferId: buffer.id, kind: 'revision', rev: item.commit.hash })
              }
              className="flex w-full items-center gap-1.5 py-0.5 pr-2 pl-3 text-left text-xs text-fg-muted hover:bg-surface-hover"
            >
              <GitCommitHorizontal className="size-3 shrink-0 text-accent" />
              <span className="truncate text-fg">{item.commit.subject}</span>
              <span className="ml-auto shrink-0 text-2xs text-fg-subtle">
                {item.commit.authorName.split(' ')[0]} · {relativeTime(item.time / 1000)}
              </span>
            </button>
          </li>
        ),
      )}
    </ul>
  );
}

// ── TODOs ───────────────────────────────────────────────────────────────────

const TAGS = ['TODO', 'FIXME', 'HACK', 'XXX', 'BUG'] as const;
const TAG_TONE: Record<string, string> = {
  TODO: 'text-accent',
  FIXME: 'text-danger',
  BUG: 'text-danger',
  HACK: 'text-warning',
  XXX: 'text-warning',
};

function TodosSection() {
  // The key, not the target: selectFridayTarget builds a new object on every call.
  const repo = useEdithStore((s) => keyOf(selectFridayTarget(s)));
  const open = useFridayStore((s) => s.open);
  const [nonce, setNonce] = useState(0);
  const scan = `${repo ?? ''}#${nonce}`;
  const [result, setResult] = useState<{
    scan: string;
    matches: GitSearchMatch[] | null;
    error: string | null;
  } | null>(null);

  useEffect(() => {
    const target = selectFridayTarget(useEdithStore.getState());
    if (!repo || !target) return;
    const controller = new AbortController();
    searchFiles(
      target,
      { q: `(${TAGS.join('|')})`, regex: true, matchCase: true, word: true },
      controller.signal,
    )
      .then((r) => setResult({ scan, matches: r.matches, error: null }))
      .catch((e: unknown) => {
        if (!controller.signal.aborted) setResult({ scan, matches: null, error: errorMessage(e) });
      });
    return () => controller.abort();
  }, [repo, scan]);
  const loading = result?.scan !== scan;
  const matches = result?.matches ?? null;
  const error = result?.error ?? null;

  const groups = useMemo(() => {
    const byFile = new Map<string, GitSearchMatch[]>();
    for (const m of matches ?? []) byFile.set(m.path, [...(byFile.get(m.path) ?? []), m]);
    return [...byFile.entries()];
  }, [matches]);

  return (
    <div className="flex flex-col">
      <div className="flex items-center px-3 text-2xs text-fg-subtle">
        {matches && `${matches.length} in ${groups.length} file${groups.length === 1 ? '' : 's'}`}
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label="Scan for TODOs again"
          className="ml-auto"
          onClick={() => setNonce((n) => n + 1)}
        >
          <RefreshCw className={cn(loading && 'animate-spin')} />
        </Button>
      </div>
      {error && <Empty>{error}</Empty>}
      {matches && !matches.length && !loading && (
        <Empty>No TODO, FIXME, HACK, XXX or BUG comments. Nice.</Empty>
      )}
      <ul aria-label="TODOs" className="max-h-64 overflow-y-auto">
        {groups.map(([path, list]) => (
          <li key={path}>
            <p className="truncate px-3 pt-1 font-mono text-2xs text-fg-subtle" title={path}>
              {path}
            </p>
            <ul>
              {list.map((m) => {
                const tag = TAGS.find((t) => m.text.includes(t)) ?? 'TODO';
                const note = m.text.slice(Math.max(0, m.text.indexOf(tag))).trim();
                return (
                  <li key={`${m.line}:${m.column}`}>
                    <button
                      type="button"
                      onClick={() =>
                        void open(path, { line: m.line, column: m.column, length: tag.length })
                      }
                      className="flex w-full items-center gap-1.5 py-0.5 pr-2 pl-5 text-left text-xs hover:bg-surface-hover"
                    >
                      <span
                        className={cn('shrink-0 font-mono text-2xs font-semibold', TAG_TONE[tag])}
                      >
                        {tag}
                      </span>
                      <span className="truncate text-fg-muted">
                        {note.slice(tag.length).replace(/^[\s:(-]+/, '') || '—'}
                      </span>
                      <span className="ml-auto shrink-0 text-2xs text-fg-subtle">{m.line}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </li>
        ))}
      </ul>
    </div>
  );
}
