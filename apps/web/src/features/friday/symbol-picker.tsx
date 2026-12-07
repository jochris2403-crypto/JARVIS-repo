import { EditorView } from '@codemirror/view';
import {
  Box,
  Package,
  Paintbrush,
  Braces,
  Hash,
  Hammer,
  ListTree,
  type LucideIcon,
  Parentheses,
  SquareFunction,
  Type,
  Variable,
} from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { Kbd } from '@/components/ui/kbd';
import { cn } from '@/lib/utils';
import { documentSymbols, type DocSymbol, type SymbolKind } from './editor/symbols';
import { editorStates, getActiveView, useFridayStore } from './friday-store';
import { fuzzyMatch } from './fuzzy';
import { shortcutHint } from './shortcuts';

const KIND_ICON: Record<SymbolKind, LucideIcon> = {
  class: Box,
  interface: Braces,
  enum: ListTree,
  type: Type,
  constructor: Hammer,
  method: Parentheses,
  function: SquareFunction,
  field: Variable,
  object: Package,
  rule: Paintbrush,
  heading: Hash,
};

const KIND_TONE: Record<SymbolKind, string> = {
  class: 'text-warning',
  interface: 'text-warning',
  enum: 'text-warning',
  type: 'text-warning',
  constructor: 'text-accent',
  method: 'text-accent',
  function: 'text-accent',
  field: 'text-success',
  object: 'text-warning',
  rule: 'text-success',
  heading: 'text-fg-muted',
};

/** The view showing this buffer, if it is the one on screen. */
function viewFor(bufferId: string): EditorView | null {
  const view = getActiveView();
  return view && view.state === editorStates.get(bufferId) ? view : null;
}

/**
 * The file's outline (⌘O / Ctrl+O): classes, methods, functions, fields. Moving
 * through the list shows each one in the editor; Enter stays there, Escape goes back.
 */
export function SymbolPicker() {
  const bufferId = useFridayStore((s) => s.symbolPicker);
  const path = useFridayStore((s) => (bufferId ? s.buffers[bufferId]?.path : undefined));
  return bufferId ? <Picker key={bufferId} bufferId={bufferId} path={path ?? ''} /> : null;
}

function Picker({ bufferId, path }: { bufferId: string; path: string }) {
  const setOpen = useFridayStore((s) => s.setSymbolPicker);
  const [input, setInput] = useState('');
  const [index, setIndex] = useState<number | null>(null);
  const listRef = useRef<HTMLUListElement>(null);
  // Where the cursor was, to go back on Escape.
  const [origin] = useState(() => {
    const view = viewFor(bufferId);
    return view ? { selection: view.state.selection, scrollTop: view.scrollDOM.scrollTop } : null;
  });
  const [symbols] = useState<DocSymbol[]>(() => {
    const state = editorStates.get(bufferId);
    return state ? documentSymbols(state, path) : [];
  });

  const results = useMemo(() => {
    const q = input.trim();
    if (!q) return symbols.map((symbol) => ({ symbol, positions: [] as number[], score: 0 }));
    return symbols.flatMap((symbol) => {
      const m = fuzzyMatch(q, symbol.name);
      return m ? [{ symbol, positions: m.positions, score: m.score }] : [];
    });
  }, [input, symbols]);

  // Start on the symbol the cursor is in; when filtering, on the best match.
  const defaultIndex = useMemo(() => {
    if (!results.length) return 0;
    if (input.trim()) {
      let best = 0;
      results.forEach((r, i) => {
        if (r.score > results[best]!.score) best = i;
      });
      return best;
    }
    const head = origin?.selection.main.head ?? 0;
    let at = 0;
    results.forEach((r, i) => {
      if (r.symbol.from <= head) at = i;
    });
    return at;
  }, [results, input, origin]);
  const selected = Math.min(index ?? defaultIndex, Math.max(0, results.length - 1));

  const preview = (i: number) => {
    const symbol = results[i]?.symbol;
    const view = viewFor(bufferId);
    if (!symbol || !view) return;
    view.dispatch({
      selection: { anchor: symbol.from, head: symbol.from + symbol.name.length },
      effects: EditorView.scrollIntoView(symbol.from, { y: 'center' }),
    });
    listRef.current
      ?.querySelector<HTMLElement>(`[data-index="${i}"]`)
      ?.scrollIntoView({ block: 'nearest' });
  };
  const move = (i: number) => {
    setIndex(i);
    preview(i);
  };

  const finish = (commit: boolean) => {
    const view = viewFor(bufferId);
    if (commit) {
      const symbol = results[selected]?.symbol;
      if (symbol && view) {
        view.dispatch({
          selection: { anchor: symbol.from },
          effects: EditorView.scrollIntoView(symbol.from, { y: 'center' }),
        });
      }
    } else if (view && origin) {
      view.dispatch({ selection: origin.selection });
      view.scrollDOM.scrollTop = origin.scrollTop;
    }
    setOpen(null);
    requestAnimationFrame(() => view?.focus());
  };

  return (
    <Dialog open onOpenChange={(o) => !o && finish(false)}>
      <DialogContent
        showClose={false}
        overlayClassName="bg-transparent"
        className="top-[12%] right-6 left-auto max-w-md translate-x-0 gap-0 overflow-hidden p-0"
      >
        <DialogTitle className="sr-only">Go to method or class</DialogTitle>
        <DialogDescription className="sr-only">
          Type part of a name. Arrow keys show each one in the editor.
        </DialogDescription>
        <input
          autoFocus
          aria-label="Symbol name"
          role="combobox"
          aria-expanded
          aria-controls="symbol-picker-results"
          aria-activedescendant={results.length ? `symbol-${selected}` : undefined}
          placeholder={`Go to a method, class or field in ${path.split('/').pop() ?? 'this file'}`}
          value={input}
          onChange={(e) => {
            setInput(e.target.value);
            setIndex(null);
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              move(Math.min(selected + 1, results.length - 1));
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              move(Math.max(selected - 1, 0));
            } else if (e.key === 'Enter') {
              e.preventDefault();
              finish(true);
            }
          }}
          className="h-11 w-full border-b border-border bg-transparent px-4 font-mono text-sm text-fg outline-none placeholder:text-fg-subtle"
          spellCheck={false}
        />
        <ul
          ref={listRef}
          id="symbol-picker-results"
          role="listbox"
          aria-label="Symbols in this file"
          className="max-h-[55vh] overflow-auto py-1"
        >
          {results.map(({ symbol, positions }, i) => {
            const Icon = KIND_ICON[symbol.kind];
            const set = new Set(positions);
            return (
              <li
                key={`${symbol.from}:${symbol.name}`}
                id={`symbol-${i}`}
                data-index={i}
                role="option"
                aria-selected={i === selected}
                onMouseMove={() => i !== selected && setIndex(i)}
                onClick={() => {
                  setIndex(i);
                  const symbol = results[i]?.symbol;
                  const view = viewFor(bufferId);
                  if (symbol && view) {
                    view.dispatch({
                      selection: { anchor: symbol.from },
                      effects: EditorView.scrollIntoView(symbol.from, { y: 'center' }),
                    });
                  }
                  setOpen(null);
                  requestAnimationFrame(() => view?.focus());
                }}
                className={cn(
                  'flex items-center gap-2 py-1 pr-4 text-xs',
                  i === selected ? 'bg-accent-muted' : '',
                )}
                style={{ paddingLeft: 16 + (input.trim() ? 0 : symbol.depth * 14) }}
              >
                <Icon className={cn('size-3.5 shrink-0', KIND_TONE[symbol.kind])} />
                <span className="shrink-0 font-mono text-fg">
                  {[...symbol.name].map((ch, k) =>
                    set.has(k) ? (
                      <b key={k} className="font-semibold text-accent">
                        {ch}
                      </b>
                    ) : (
                      <span key={k}>{ch}</span>
                    ),
                  )}
                </span>
                <span className="min-w-0 truncate font-mono text-2xs text-fg-subtle">
                  {symbol.detail}
                </span>
                <span className="ml-auto shrink-0 pl-2 text-2xs text-fg-subtle">
                  {symbol.kind} · {symbol.line}
                </span>
              </li>
            );
          })}
          {!results.length && (
            <li className="px-4 py-3 text-xs text-fg-muted">
              {symbols.length ? 'Nothing matches.' : 'No methods or classes found in this file.'}
            </li>
          )}
        </ul>
        <div className="flex items-center gap-3 border-t border-border px-4 py-1.5 text-2xs text-fg-subtle">
          <span>
            <Kbd>↑</Kbd> <Kbd>↓</Kbd> to preview, <Kbd>Enter</Kbd> to go, <Kbd>Esc</Kbd> to go back
          </span>
          <span className="ml-auto">
            Next / previous: {shortcutHint('nextMember')} / {shortcutHint('prevMember')}
          </span>
        </div>
      </DialogContent>
    </Dialog>
  );
}
