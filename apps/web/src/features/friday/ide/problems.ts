import { language } from '@codemirror/language';
import { lintGutter, setDiagnostics, type Diagnostic } from '@codemirror/lint';
import type { EditorState } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import type { ZohoDiagnostic } from '@jarvis/shared';
import { useEdithStore } from '../../edith/edith-store';
import { activeAbsolutePath } from '../../zoho/zoho-editor';
import { useZohoStore } from '../../zoho/zoho-store';
import { getActiveView, useFridayStore } from '../friday-store';
import { syntaxDiagnostics, syntaxKind } from './syntax-lint';

/*
 * The problems drawn in the editor (squiggles, gutter marks, hover messages):
 * - what a language server reports through Zoho Services (Java errors as you type,
 *   codecheck), and
 * - syntax errors STARK finds itself for JSON, XML and the languages with a grammar.
 * A Java file the language server checks shows only the server's problems.
 */

export function toCodeMirror(state: EditorState, items: ZohoDiagnostic[]): Diagnostic[] {
  const doc = state.doc;
  const pos = (line: number, column: number) => {
    const l = doc.line(Math.min(doc.lines, Math.max(1, line + 1)));
    return Math.min(l.to, l.from + Math.max(0, column));
  };
  return items.map((d) => {
    const from = pos(d.line, d.column);
    let to = pos(d.endLine, d.endColumn);
    if (to <= from) to = Math.min(doc.length, from + 1);
    return {
      from,
      to,
      severity: d.severity === 'hint' ? 'hint' : d.severity,
      message: d.message,
      ...(d.source ? { source: d.source + (d.code ? ` (${d.code})` : '') } : {}),
    };
  });
}

/** The problems of one file: the server's, plus syntax errors where no server checks it. */
export function problemsFor(
  state: EditorState,
  path: string | null,
  server: ZohoDiagnostic[] | undefined,
): Diagnostic[] {
  const fromServer = server ? toCodeMirror(state, server) : [];
  if (!path) return fromServer;
  // JDT LS reported on this Java file (even "no problems"): it knows better than a grammar.
  if (path.endsWith('.java') && server !== undefined) return fromServer;
  return [...fromServer, ...syntaxDiagnostics(state, path)];
}

let shown: {
  view: EditorView;
  doc: unknown;
  path: string | null;
  items: unknown;
  lang: unknown;
} | null = null;
let waitingForGrammar: ReturnType<typeof setTimeout> | undefined;
let grammarTries = 0;

function apply() {
  const view = getActiveView();
  if (!view) return;
  const path = activeAbsolutePath();
  const items = path ? useZohoStore.getState().diagnostics[path] : undefined;
  const lang = view.state.facet(language);
  if (waitingForGrammar !== undefined) clearTimeout(waitingForGrammar);
  waitingForGrammar = undefined;
  // A grammar loads after its file opens: check again once it is there.
  // (A few seconds at most: some extensions may have no grammar that loads.)
  const sameFile = shown?.view === view && shown.path === path;
  if (!sameFile || lang) grammarTries = 0;
  if (!lang && path && syntaxKind(path) === 'tree' && grammarTries < 20) {
    grammarTries++;
    waitingForGrammar = setTimeout(apply, 150);
  }
  if (
    shown &&
    shown.view === view &&
    shown.doc === view.state.doc &&
    shown.path === path &&
    shown.items === items &&
    shown.lang === lang
  ) {
    return;
  }
  shown = { view, doc: view.state.doc, path, items, lang };
  try {
    view.dispatch(setDiagnostics(view.state, problemsFor(view.state, path, items)));
  } catch {
    // The view was destroyed between frames.
  }
}

let frame = 0;
let timer: ReturnType<typeof setTimeout> | undefined;

/** Soon (another file became active, the server reported). */
const schedule = () => {
  cancelAnimationFrame(frame);
  // After the editor swaps in the newly active file's state.
  frame = requestAnimationFrame(() => {
    shown = null;
    apply();
  });
};

/** After typing pauses (the text changed). */
const scheduleTyping = () => {
  if (timer !== undefined) clearTimeout(timer);
  timer = setTimeout(() => {
    timer = undefined;
    apply();
  }, 500);
};

/** Gutter marks for the problems, part of every buffer. */
export const problemsGutter = () => lintGutter();

export function startProblems(): () => void {
  schedule();
  const stops = [
    useZohoStore.subscribe((s, prev) => s.diagnostics !== prev.diagnostics && schedule()),
    useFridayStore.subscribe((s, prev) => {
      if (s.active !== prev.active || s.buffers !== prev.buffers) schedule();
      else if (s.editVersion !== prev.editVersion) scheduleTyping();
    }),
    useEdithStore.subscribe((s, prev) => s.fridayRepoId !== prev.fridayRepoId && schedule()),
  ];
  return () => {
    cancelAnimationFrame(frame);
    if (timer !== undefined) clearTimeout(timer);
    if (waitingForGrammar !== undefined) clearTimeout(waitingForGrammar);
    for (const stop of stops) stop();
  };
}
