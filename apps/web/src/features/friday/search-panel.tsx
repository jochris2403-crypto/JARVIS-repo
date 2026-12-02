import type { GitSearchMatch, GitSearchResult } from '@jarvis/shared';
import { CaseSensitive, ChevronRight, Regex, Rows3, WholeWord } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { searchFiles } from '@/api/git';
import { Input } from '@/components/ui/input';
import { Kbd } from '@/components/ui/kbd';
import { Spinner } from '@/components/ui/spinner';
import { Tooltip } from '@/components/ui/tooltip';
import { errorMessage } from '@/lib/errors';
import { cn } from '@/lib/utils';
import { keyOf, selectTarget, useEdithStore } from '../edith/edith-store';
import { CodeBadge } from '../edith/file-row';
import { useFridayStore } from './friday-store';
import { matchSpan, type SearchOptions as Options } from './match-span';
import { shortcutHint } from './shortcuts';
import { useFileStatus } from './use-file-status';

/** Lines shown above and below each match when context is on. */
const CONTEXT_LINES = 2;

const readContextPref = () => {
  try {
    return localStorage.getItem('stark.friday.searchContext') !== '0';
  } catch {
    return true;
  }
};

/** Search inside every file of the repository (Ctrl+H). */
export function SearchPanel() {
  const request = useFridayStore((s) => s.searchRequest);
  const open = useFridayStore((s) => s.open);
  const key = useEdithStore((s) => keyOf(selectTarget(s)));
  const version = useEdithStore((s) => s.version);
  const fileStatus = useFileStatus();
  // Ctrl+H seeds the box with the editor's selection, on mount and on every later press.
  const [query, setQuery] = useState(() => request.text);
  const [seenRequest, setSeenRequest] = useState(request.nonce);
  if (request.nonce !== seenRequest) {
    setSeenRequest(request.nonce);
    if (request.text) setQuery(request.text);
  }
  const [include, setInclude] = useState('');
  const [opts, setOpts] = useState<Options>({ matchCase: false, word: false, regex: false });
  const [showContext, setShowContext] = useState(readContextPref);
  const [result, setResult] = useState<{ for: string; data: GitSearchResult } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [cursor, setCursor] = useState<number | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);

  useEffect(() => {
    if (!request.nonce) return;
    requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
  }, [request.nonce]);

  const context = showContext ? CONTEXT_LINES : 0;
  const signature = JSON.stringify([key, query, include, opts, version, context]);
  useEffect(() => {
    if (!query.trim()) return;
    const target = selectTarget(useEdithStore.getState());
    if (!target) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      setLoading(true);
      searchFiles(target, { q: query, include, ...opts, context }, controller.signal).then(
        (data) => {
          if (controller.signal.aborted) return;
          setResult({ for: signature, data });
          setCursor(null);
          setError(null);
          setLoading(false);
        },
        (e: unknown) => {
          if (controller.signal.aborted) return;
          setError(errorMessage(e));
          setLoading(false);
        },
      );
    }, 250);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- signature covers every input
  }, [signature]);

  const groups = useMemo(() => {
    const map = new Map<string, GitSearchMatch[]>();
    for (const m of result?.data.matches ?? []) {
      const list = map.get(m.path) ?? [];
      list.push(m);
      map.set(m.path, list);
    }
    return [...map.entries()];
  }, [result]);
  const active = query.trim() !== '';

  // The matches the arrow keys walk through: those of expanded files, in order.
  const flat = useMemo(
    () => (active ? groups.flatMap(([path, matches]) => (collapsed.has(path) ? [] : matches)) : []),
    [groups, collapsed, active],
  );

  const toggle = (k: keyof Options) => setOpts((o) => ({ ...o, [k]: !o[k] }));
  const spanOf = (m: GitSearchMatch) => matchSpan(m.text, m.column, query, opts);
  const reveal = (m: GitSearchMatch, preview: boolean) =>
    void open(
      m.path,
      { line: m.line, column: m.column, length: spanOf(m).length, focus: !preview },
      { preview },
    );

  const moveCursor = (next: number) => {
    const m = flat[next];
    if (!m) return;
    setCursor(next);
    reveal(m, true);
    listRef.current
      ?.querySelector<HTMLElement>(`[data-match="${next}"]`)
      ?.scrollIntoView({ block: 'nearest' });
  };
  const onListKeys = (e: React.KeyboardEvent) => {
    if (!flat.length) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      moveCursor(cursor === null ? 0 : Math.min(cursor + 1, flat.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      moveCursor(cursor === null ? 0 : Math.max(cursor - 1, 0));
    } else if (e.key === 'Enter' && cursor !== null && flat[cursor]) {
      e.preventDefault();
      reveal(flat[cursor], false);
    }
  };

  let flatIndex = -1;
  return (
    <div className="flex h-full flex-col">
      <div className="flex shrink-0 flex-col gap-1.5 border-b border-border p-2">
        <div className="flex items-center gap-1">
          <Input
            ref={inputRef}
            aria-label="Search in files"
            placeholder={`Search in all files (${shortcutHint('searchFiles')})`}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onListKeys}
            className="h-7 font-mono text-xs"
            spellCheck={false}
          />
          <OptionToggle
            label="Match case"
            active={opts.matchCase}
            onClick={() => toggle('matchCase')}
          >
            <CaseSensitive />
          </OptionToggle>
          <OptionToggle label="Whole word" active={opts.word} onClick={() => toggle('word')}>
            <WholeWord />
          </OptionToggle>
          <OptionToggle
            label="Regular expression"
            active={opts.regex}
            onClick={() => toggle('regex')}
          >
            <Regex />
          </OptionToggle>
        </div>
        <div className="flex items-center gap-1">
          <Input
            aria-label="Files to include"
            placeholder="Files to include, e.g. *.ts, src/**"
            value={include}
            onChange={(e) => setInclude(e.target.value)}
            onKeyDown={onListKeys}
            className="h-7 font-mono text-xs"
            spellCheck={false}
          />
          <OptionToggle
            label={`Show ${CONTEXT_LINES} lines around each match`}
            active={showContext}
            onClick={() => {
              const next = !showContext;
              setShowContext(next);
              try {
                localStorage.setItem('stark.friday.searchContext', next ? '1' : '0');
              } catch {
                // Not remembered; fine.
              }
            }}
          >
            <Rows3 />
          </OptionToggle>
        </div>
        <p className="flex items-center gap-1.5 text-2xs text-fg-subtle" aria-live="polite">
          {loading && active && <Spinner className="size-3" />}
          {!active ? (
            'Searches tracked and untracked files; ignored files are skipped.'
          ) : error ? (
            <span className="text-danger">{error}</span>
          ) : result ? (
            <>
              {result.data.matches.length.toLocaleString()} result
              {result.data.matches.length === 1 ? '' : 's'} in {result.data.fileCount} file
              {result.data.fileCount === 1 ? '' : 's'}
              {result.data.truncated && ' — showing the first ones; narrow the search'}
            </>
          ) : (
            'Searching…'
          )}
        </p>
        {active && flat.length > 0 && (
          <p className="text-2xs text-fg-subtle">
            <Kbd>↑</Kbd> <Kbd>↓</Kbd> preview each result in the editor · <Kbd>Enter</Kbd> to edit
            there
          </p>
        )}
      </div>
      <ul
        ref={listRef}
        className="min-h-0 flex-1 overflow-auto py-1 text-xs"
        aria-label="Search results"
      >
        {(active ? groups : []).map(([path, matches]) => {
          const isCollapsed = collapsed.has(path);
          const code = fileStatus.get(path);
          const slash = path.lastIndexOf('/');
          return (
            <li key={path}>
              <button
                type="button"
                onClick={() =>
                  setCollapsed((prev) => {
                    const next = new Set(prev);
                    if (next.has(path)) next.delete(path);
                    else next.add(path);
                    return next;
                  })
                }
                className="sticky top-0 z-[1] flex w-full items-center gap-1.5 bg-surface px-2 py-1 text-left hover:bg-surface-hover"
                title={path}
              >
                <ChevronRight
                  className={cn('size-3 shrink-0 text-fg-subtle', !isCollapsed && 'rotate-90')}
                />
                <span className="shrink-0 font-medium text-fg">{path.slice(slash + 1)}</span>
                <span className="min-w-0 flex-1 truncate text-2xs text-fg-subtle" dir="rtl">
                  <bdi>{slash >= 0 ? path.slice(0, slash) : ''}</bdi>
                </span>
                {code && <CodeBadge code={code} />}
                <span className="shrink-0 rounded-full bg-surface-active px-1.5 text-2xs text-fg-muted">
                  {matches.length}
                </span>
              </button>
              {!isCollapsed && (
                <ul>
                  {matches.map((m) => {
                    flatIndex++;
                    const index = flatIndex;
                    return (
                      <MatchRow
                        key={`${m.line}:${m.column}`}
                        match={m}
                        index={index}
                        selected={index === cursor}
                        span={spanOf(m)}
                        onOpen={() => {
                          setCursor(index);
                          reveal(m, false);
                        }}
                      />
                    );
                  })}
                </ul>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** One match with the lines around it, the matched text highlighted; wraps instead of cutting off. */
function MatchRow({
  match,
  index,
  selected,
  span,
  onOpen,
}: {
  match: GitSearchMatch;
  index: number;
  selected: boolean;
  span: { start: number; length: number };
  onOpen: () => void;
}) {
  const rows = [
    ...match.before.map((text, i) => ({
      line: match.line - match.before.length + i,
      text,
      hit: false,
    })),
    { line: match.line, text: match.text, hit: true },
    ...match.after.map((text, i) => ({ line: match.line + 1 + i, text, hit: false })),
  ];
  // Drop the indentation the lines share, so the code starts at the left.
  const indent = Math.min(
    ...rows.filter((r) => r.text.trim()).map((r) => /^[ \t]*/.exec(r.text)![0].length),
  );
  const cut = Number.isFinite(indent) ? indent : 0;
  return (
    <li>
      <button
        type="button"
        data-match={index}
        aria-current={selected ? 'true' : undefined}
        onClick={onOpen}
        className={cn(
          'flex w-full flex-col py-0.5 pr-2 text-left font-mono text-2xs',
          rows.length > 1 && 'border-b border-border/40 py-1',
          selected ? 'bg-accent-muted' : 'hover:bg-surface-hover',
        )}
      >
        {rows.map((r) => {
          const text = r.text.slice(cut);
          const shift = r.text.slice(0, cut).length;
          const start = Math.max(0, span.start - shift);
          return (
            <span key={r.line} className="flex gap-2">
              <span
                className={cn(
                  'w-9 shrink-0 text-right tabular-nums select-none',
                  r.hit ? 'text-fg-muted' : 'text-fg-subtle/70',
                )}
              >
                {r.line}
              </span>
              <span
                className={cn(
                  'min-w-0 whitespace-pre-wrap [tab-size:2] [overflow-wrap:anywhere]',
                  r.hit ? 'text-fg' : 'text-fg-subtle',
                )}
              >
                {r.hit ? (
                  <>
                    {text.slice(0, start)}
                    <mark className="rounded-sm bg-warning-muted text-fg ring-1 ring-warning/50">
                      {text.slice(start, start + span.length)}
                    </mark>
                    {text.slice(start + span.length)}
                  </>
                ) : (
                  text || ' '
                )}
              </span>
            </span>
          );
        })}
      </button>
    </li>
  );
}

function OptionToggle({
  label,
  active,
  onClick,
  children,
}: {
  label: string;
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <Tooltip content={label}>
      <button
        type="button"
        aria-label={label}
        aria-pressed={active}
        onClick={onClick}
        className={cn(
          'flex size-7 shrink-0 items-center justify-center rounded-md border [&_svg]:size-4',
          active
            ? 'border-accent bg-accent-muted text-accent'
            : 'border-transparent text-fg-muted hover:bg-surface-hover',
        )}
      >
        {children}
      </button>
    </Tooltip>
  );
}
