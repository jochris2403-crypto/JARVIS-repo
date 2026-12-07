import { ChevronRight } from 'lucide-react';
import { language } from '@codemirror/language';
import { Fragment, useEffect, useState } from 'react';
import { cn } from '@/lib/utils';
import type { SymbolKind } from '../editor/symbols';
import { editorStates, getActiveView, useFridayStore, type Buffer } from '../friday-store';
import { useIdeStore } from './ide-store';
import { cachedSymbols, enclosingSymbols } from './scopes';

/**
 * Breadcrumbs (VS Code, JetBrains): the file's folders, then the class and method the
 * cursor is in. Click a symbol to jump to it; click a folder to reveal it in quick open.
 */
export function Breadcrumbs({ buffer }: { buffer: Buffer }) {
  const on = useIdeStore((s) => s.toggles.breadcrumbs);
  const cursor = useFridayStore((s) => s.cursor);
  useFridayStore((s) => s.editVersion);
  const setQuickOpen = useFridayStore((s) => s.setQuickOpen);
  const state = editorStates.get(buffer.id);
  // A grammar loads after its file opens: draw again once it is there (a few seconds at
  // most; a file without one never gets it).
  const [, redraw] = useState(0);
  const waiting = !!state && !state.facet(language) && /\.[A-Za-z0-9]+$/.test(buffer.path);
  useEffect(() => {
    if (!waiting) return;
    let tries = 0;
    const timer = setInterval(() => {
      const now = editorStates.get(buffer.id);
      if ((now && now.facet(language)) || ++tries > 20) {
        clearInterval(timer);
        redraw((n) => n + 1);
      }
    }, 150);
    return () => clearInterval(timer);
  }, [waiting, buffer.id]);
  if (!on || buffer.binary) return null;
  const parts = buffer.path.split('/');
  let chain: ReturnType<typeof enclosingSymbols> = [];
  if (state) {
    const symbols = cachedSymbols(state, buffer.path);
    const line = Math.min(Math.max(1, cursor.line), state.doc.lines);
    chain = enclosingSymbols(state, symbols, state.doc.line(line).from);
  }
  const jump = (pos: number) => {
    const view = getActiveView();
    if (!view || view.state !== editorStates.get(buffer.id)) return;
    view.dispatch({ selection: { anchor: pos }, scrollIntoView: true });
    view.focus();
  };
  return (
    <nav
      aria-label="Breadcrumbs"
      className="flex h-6 shrink-0 items-center gap-0.5 overflow-x-auto border-b border-border bg-bg px-3 text-2xs whitespace-nowrap text-fg-muted"
    >
      {parts.map((part, i) => (
        <Fragment key={`p${i}`}>
          {i > 0 && <ChevronRight className="size-3 shrink-0 text-fg-subtle" />}
          <button
            type="button"
            onClick={() => setQuickOpen(true)}
            title={parts.slice(0, i + 1).join('/')}
            className={cn('rounded-sm px-0.5 hover:text-fg', i === parts.length - 1 && 'text-fg')}
          >
            {part}
          </button>
        </Fragment>
      ))}
      {chain.map((s) => (
        <Fragment key={`s${s.from}`}>
          <ChevronRight className="size-3 shrink-0 text-fg-subtle" />
          <button
            type="button"
            onClick={() => jump(s.from)}
            title={`${s.kind} ${s.name} — line ${s.line}`}
            className="rounded-sm px-0.5 font-mono hover:text-fg"
          >
            <span className="mr-1 text-fg-subtle">{SYMBOL_GLYPH[s.kind]}</span>
            {s.name}
          </button>
        </Fragment>
      ))}
    </nav>
  );
}

const SYMBOL_GLYPH: Record<SymbolKind, string> = {
  class: 'C',
  interface: 'I',
  enum: 'E',
  type: 'T',
  constructor: 'c',
  method: 'm',
  function: 'ƒ',
  field: 'f',
  object: 'o',
  rule: 'r',
  heading: '#',
};
