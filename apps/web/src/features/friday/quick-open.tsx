import { File, FileWarning } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { fetchFile } from '@/api/git';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { Kbd } from '@/components/ui/kbd';
import { errorMessage } from '@/lib/errors';
import { cn } from '@/lib/utils';
import { keyOf, selectFridayTarget, useEdithStore } from '../edith/edith-store';
import { CodeBadge } from '../edith/file-row';
import { parseLocation, rankFiles } from './fuzzy';
import { bufferId, editorStates, useActiveTabs, useFridayStore } from './friday-store';
import { shortcutHint } from './shortcuts';
import { useFileStatus } from './use-file-status';

function Highlighted({ text, positions }: { text: string; positions: number[] }) {
  const set = new Set(positions);
  return (
    <>
      {[...text].map((ch, i) =>
        set.has(i) ? (
          <b key={i} className="font-semibold text-accent">
            {ch}
          </b>
        ) : (
          <span key={i}>{ch}</span>
        ),
      )}
    </>
  );
}

/** Open any file by typing part of its name (⌘⇧R / Ctrl+Shift+R). `name:42` jumps to a line. */
export function QuickOpen() {
  const openState = useFridayStore((s) => s.quickOpen);
  const setOpen = useFridayStore((s) => s.setQuickOpen);
  const files = useFridayStore((s) => s.files);
  const loadFiles = useFridayStore((s) => s.loadFiles);
  const openFile = useFridayStore((s) => s.open);
  const buffers = useFridayStore((s) => s.buffers);
  const { tabs } = useActiveTabs();
  const fileStatus = useFileStatus();
  const [input, setInput] = useState('');
  const [index, setIndex] = useState(0);
  const listRef = useRef<HTMLUListElement>(null);

  useEffect(() => {
    if (openState) void loadFiles();
  }, [openState, loadFiles]);

  const { query, line, column } = parseLocation(input);
  const results = useMemo(() => {
    if (!query.trim()) {
      // Recently opened first, then everything else.
      const recent = [...tabs].reverse().flatMap((id) => (buffers[id] ? [buffers[id].path] : []));
      const rest = (files?.list ?? []).filter((f) => !recent.includes(f)).slice(0, 50);
      return [...recent, ...rest].map((path) => ({ path, positions: [] as number[], score: 0 }));
    }
    return rankFiles(files?.list ?? [], query, 60);
  }, [query, files, tabs, buffers]);

  const selected = Math.min(index, Math.max(0, results.length - 1));

  useEffect(() => {
    listRef.current
      ?.querySelector<HTMLElement>(`[data-index="${selected}"]`)
      ?.scrollIntoView({ block: 'nearest' });
  }, [selected]);

  const close = () => {
    setOpen(false);
    setInput('');
    setIndex(0);
  };
  const choose = (path: string) => {
    void openFile(path, line ? { line, column } : undefined);
    close();
  };

  return (
    <Dialog open={openState} onOpenChange={(o) => (o ? setOpen(true) : close())}>
      <DialogContent
        showClose={false}
        className="top-[10%] w-[min(64rem,calc(100vw-2rem))] max-w-none gap-0 overflow-hidden p-0"
      >
        <DialogTitle className="sr-only">Open file</DialogTitle>
        <DialogDescription className="sr-only">
          Type part of a file name. Add :line to jump to a line.
        </DialogDescription>
        <input
          autoFocus
          aria-label="File name"
          role="combobox"
          aria-expanded
          aria-controls="quick-open-results"
          aria-activedescendant={results.length ? `quick-open-${selected}` : undefined}
          placeholder="Type a file name — add :42 to go to a line"
          value={input}
          onChange={(e) => {
            setInput(e.target.value);
            setIndex(0);
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setIndex((i) => Math.min(i + 1, results.length - 1));
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setIndex((i) => Math.max(i - 1, 0));
            } else if (e.key === 'Enter') {
              e.preventDefault();
              const pick = results[selected];
              if (pick) choose(pick.path);
            }
          }}
          className="h-11 w-full border-b border-border bg-transparent px-4 font-mono text-sm text-fg outline-none placeholder:text-fg-subtle"
          spellCheck={false}
        />
        <div className="flex h-[min(60vh,32rem)] min-h-0">
          <ul
            ref={listRef}
            id="quick-open-results"
            role="listbox"
            aria-label="Matching files"
            className="w-[45%] min-w-64 shrink-0 overflow-auto border-r border-border py-1"
          >
            {results.map((r, i) => {
              const slash = r.path.lastIndexOf('/');
              const name = r.path.slice(slash + 1);
              const dir = slash >= 0 ? r.path.slice(0, slash) : '';
              return (
                <li
                  key={r.path}
                  id={`quick-open-${i}`}
                  data-index={i}
                  role="option"
                  aria-selected={i === selected}
                  onMouseMove={() => setIndex(i)}
                  onClick={() => choose(r.path)}
                  className={cn(
                    'flex items-center gap-2 px-4 py-1 text-xs',
                    i === selected ? 'bg-accent-muted' : '',
                  )}
                >
                  <File className="size-3.5 shrink-0 text-fg-subtle" />
                  <span className="shrink-0 text-fg">
                    <Highlighted
                      text={name}
                      positions={r.positions.filter((p) => p > slash).map((p) => p - slash - 1)}
                    />
                  </span>
                  <span className="min-w-0 flex-1 truncate font-mono text-2xs text-fg-subtle">
                    <Highlighted text={dir} positions={r.positions.filter((p) => p < slash)} />
                  </span>
                  {fileStatus.get(r.path) && <CodeBadge code={fileStatus.get(r.path)!} />}
                </li>
              );
            })}
            {!results.length && (
              <li className="px-4 py-3 text-xs text-fg-muted">
                {files ? 'No file matches.' : 'Reading files…'}
              </li>
            )}
          </ul>
          <FilePreview path={results[selected]?.path ?? null} line={line} />
        </div>
        <div className="flex items-center gap-3 border-t border-border px-4 py-1.5 text-2xs text-fg-subtle">
          <span>
            <Kbd>↑</Kbd> <Kbd>↓</Kbd> to move, <Kbd>Enter</Kbd> to open
          </span>
          <span className="ml-auto">Search inside files: {shortcutHint('searchFiles')}</span>
        </div>
      </DialogContent>
    </Dialog>
  );
}

const PREVIEW_LINES = 80;

/** The selected file's text: the start of it, or the lines around `:line`. */
function FilePreview({ path, line }: { path: string | null; line: number | undefined }) {
  const key = useEdithStore((s) => keyOf(selectFridayTarget(s)));
  const [cache, setCache] = useState<Record<string, { text: string | null; note: string | null }>>(
    {},
  );
  // An open buffer shows its current (maybe unsaved) text; other files are read once.
  const state = path && key ? editorStates.get(bufferId(key, path)) : undefined;
  const shown = state
    ? { text: state.doc.sliceString(0, 200_000), note: null }
    : path
      ? cache[path]
      : undefined;
  const need = !!path && !!key && !shown;

  useEffect(() => {
    if (!need || !path) return;
    const target = selectFridayTarget(useEdithStore.getState());
    if (!target) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      fetchFile(target, path).then(
        (file) => {
          const entry = file.binary
            ? { text: null, note: 'Binary file' }
            : { text: (file.content ?? '').slice(0, 200_000), note: null };
          if (!cancelled) setCache((c) => ({ ...c, [path]: entry }));
        },
        (e: unknown) => {
          if (!cancelled)
            setCache((c) => ({ ...c, [path]: { text: null, note: errorMessage(e) } }));
        },
      );
    }, 80);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [need, path]);

  if (!path) return <div className="flex-1 bg-bg" />;
  if (!shown) return <div className="flex-1 bg-bg" aria-busy="true" />;
  if (shown.text === null) {
    return (
      <div className="flex flex-1 items-center justify-center gap-2 bg-bg text-xs text-fg-muted">
        <FileWarning className="size-4" /> {shown.note}
      </div>
    );
  }
  const all = shown.text.split(/\r?\n/);
  const first = line ? Math.max(1, line - 12) : 1;
  const lines = all.slice(first - 1, first - 1 + PREVIEW_LINES);
  return (
    <div className="min-w-0 flex-1 overflow-auto bg-bg py-2" aria-label={`Preview of ${path}`}>
      <pre className="font-mono text-2xs leading-[1.6] [tab-size:4]">
        {lines.map((text, i) => {
          const n = first + i;
          return (
            <div key={n} className={cn('flex gap-3 pr-3', n === line && 'bg-accent-muted')}>
              <span className="w-10 shrink-0 text-right text-fg-subtle select-none">{n}</span>
              <span className="text-fg-muted">{text || ' '}</span>
            </div>
          );
        })}
      </pre>
      {all.length > first - 1 + PREVIEW_LINES && (
        <p className="px-4 pt-1 text-2xs text-fg-subtle">
          … {all.length - (first - 1 + PREVIEW_LINES)} more lines
        </p>
      )}
    </div>
  );
}
