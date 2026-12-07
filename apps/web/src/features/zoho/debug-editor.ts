import {
  RangeSet,
  StateEffect,
  StateField,
  type Extension,
  type Range,
  type Text,
} from '@codemirror/state';
import {
  Decoration,
  EditorView,
  gutter,
  GutterMarker,
  hoverTooltip,
  type DecorationSet,
} from '@codemirror/view';
import type { DebugBreakpoint } from '@jarvis/shared';
import { create } from 'zustand';
import { getActiveView, useFridayStore } from '../friday/friday-store';
import { useEdithStore } from '../edith/edith-store';
import { launchedHere, useDebugServerStore } from '../debug/debug-client';
import { focusedSession, sessionRequest, toggleBreakpoint, useDebugStore } from './debug-store';
import { activeAbsolutePath } from './zoho-editor';
import { useZohoStore } from './zoho-store';

/**
 * Breakpoints in the editor's gutter (click to set or clear, right-click to edit, like
 * VS Code), the line each paused program is at (yellow, with an arrow) and the frame
 * chosen in the call stack (green), and values on hover while paused. For every debugger.
 */

class BreakpointMarker extends GutterMarker {
  constructor(readonly kind: 'on' | 'off' | 'unverified' | 'conditional' | 'log') {
    super();
  }
  override eq(other: BreakpointMarker) {
    return other.kind === this.kind;
  }
  override toDOM() {
    const dot = document.createElement('span');
    dot.className = `cm-zoho-bp cm-zoho-bp-${this.kind}`;
    dot.title =
      this.kind === 'off'
        ? 'Disabled breakpoint'
        : this.kind === 'unverified'
          ? 'Breakpoint (not bound yet)'
          : this.kind === 'conditional'
            ? 'Conditional breakpoint'
            : this.kind === 'log'
              ? 'Logpoint'
              : 'Breakpoint';
    return dot;
  }
}

class PausedMarker extends GutterMarker {
  constructor(readonly top: boolean) {
    super();
  }
  override eq(other: PausedMarker) {
    return other.top === this.top;
  }
  override toDOM() {
    const arrow = document.createElement('span');
    arrow.className = this.top ? 'cm-zoho-arrow' : 'cm-zoho-arrow cm-zoho-arrow-frame';
    arrow.title = this.top ? 'Paused here' : 'The selected stack frame';
    return arrow;
  }
}

interface Marks {
  breakpoints: DebugBreakpoint[];
  /** Where the program is paused in this file (top of stack), and the selected frame. */
  top: number | null;
  frame: number | null;
}

const setMarks = StateEffect.define<Marks>();

function markerKind(b: DebugBreakpoint): BreakpointMarker['kind'] {
  if (!b.enabled) return 'off';
  if (b.verified === false) return 'unverified';
  if (b.logMessage) return 'log';
  if (b.condition || b.hitCondition) return 'conditional';
  return 'on';
}

const marksField = StateField.define<{
  gutter: RangeSet<GutterMarker>;
  lines: DecorationSet;
}>({
  create: () => ({ gutter: RangeSet.empty, lines: Decoration.none }),
  update(value, tr) {
    let next = { gutter: value.gutter.map(tr.changes), lines: value.lines.map(tr.changes) };
    for (const e of tr.effects) {
      if (!e.is(setMarks)) continue;
      const doc = tr.state.doc;
      const ok = (line: number | null): line is number =>
        line !== null && line >= 1 && line <= doc.lines;
      const markers: Range<GutterMarker>[] = e.value.breakpoints
        .filter((b) => ok(b.line))
        .map((b) => new BreakpointMarker(markerKind(b)).range(doc.line(b.line).from));
      const { top, frame } = e.value;
      if (ok(top)) markers.push(new PausedMarker(true).range(doc.line(top).from));
      if (ok(frame) && frame !== top)
        markers.push(new PausedMarker(false).range(doc.line(frame).from));
      const lines = [];
      if (ok(top))
        lines.push(Decoration.line({ class: 'cm-zoho-stopped' }).range(doc.line(top).from));
      if (ok(frame) && frame !== top)
        lines.push(Decoration.line({ class: 'cm-zoho-frame' }).range(doc.line(frame).from));
      lines.sort((a, b) => a.from - b.from);
      next = {
        gutter: RangeSet.of(markers, true),
        lines: Decoration.set(lines),
      };
    }
    return next;
  },
  provide: (f) => EditorView.decorations.from(f, (v) => v.lines),
});

const debugTheme = EditorView.baseTheme({
  '.cm-zoho-bp-gutter': { width: '14px', cursor: 'pointer' },
  '.cm-zoho-bp-gutter .cm-gutterElement': {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative',
  },
  '.cm-zoho-bp': {
    display: 'inline-block',
    width: '9px',
    height: '9px',
    borderRadius: '50%',
    background: '#e51400',
  },
  '.cm-zoho-bp-off': { background: 'transparent', border: '1px solid #8a8a8a' },
  '.cm-zoho-bp-unverified': { background: 'transparent', border: '1.5px solid #e51400' },
  '.cm-zoho-bp-conditional': { borderRadius: '2px', transform: 'rotate(45deg) scale(0.85)' },
  '.cm-zoho-bp-log': { borderRadius: '1px', transform: 'scale(0.9)' },
  '.cm-zoho-arrow': {
    position: 'absolute',
    inset: '0',
    margin: 'auto',
    width: '0',
    height: '0',
    borderTop: '5px solid transparent',
    borderBottom: '5px solid transparent',
    borderLeft: '8px solid #ffcc00',
    pointerEvents: 'none',
  },
  '.cm-zoho-arrow-frame': { borderLeftColor: '#3fb950' },
  '.cm-zoho-stopped': {
    backgroundColor: 'rgba(255, 204, 0, 0.22)',
    outline: '1px solid rgba(255, 204, 0, 0.5)',
  },
  '.cm-zoho-frame': { backgroundColor: 'rgba(63, 185, 80, 0.18)' },
  '.cm-debug-hover': {
    padding: '3px 8px',
    fontFamily: 'var(--font-mono, monospace)',
    fontSize: '11px',
  },
});

// ── Editing a breakpoint (right-click in the gutter) ────────────────────────

export const useBreakpointEditor = create<{
  editing: { file: string; line: number; x: number; y: number } | null;
  open: (editing: { file: string; line: number; x: number; y: number } | null) => void;
}>()((set) => ({ editing: null, open: (editing) => set({ editing }) }));

// ── Values on hover while paused ────────────────────────────────────────────

/** The expression under `pos`: an identifier with the `a.b.` before it (`this.items.length`). */
export function expressionAt(
  doc: Text,
  pos: number,
): { from: number; to: number; text: string } | null {
  const line = doc.lineAt(pos);
  const text = line.text;
  const at = pos - line.from;
  const ident = /[\w$]/;
  let start = at;
  let end = at;
  while (start > 0 && ident.test(text[start - 1]!)) start--;
  while (end < text.length && ident.test(text[end]!)) end++;
  if (start === end || /^\d/.test(text.slice(start, end))) return null;
  // Walk back over `.name` (and `?.name`) parts.
  for (;;) {
    let i = start;
    if (text[i - 1] === '.') i--;
    else break;
    if (text[i - 1] === '?') i--;
    let j = i;
    while (j > 0 && ident.test(text[j - 1]!)) j--;
    if (j === i) break;
    start = j;
  }
  const expr = text.slice(start, end);
  if (
    /^(if|for|while|return|new|const|let|var|function|class|public|private|static|void|int|import|package)$/.test(
      expr,
    )
  )
    return null;
  return { from: line.from + start, to: line.from + end, text: expr };
}

/** Whether a program is paused with a frame chosen (values can be read). */
export function debugPaused(): boolean {
  const sel = useDebugStore.getState().selected;
  return !!sel && focusedSession()?.state === 'stopped';
}

const valueHover = hoverTooltip(
  async (view, pos) => {
    const sel = useDebugStore.getState().selected;
    if (!sel || !debugPaused() || view !== getActiveView()) return null;
    const found = expressionAt(view.state.doc, pos);
    if (!found) return null;
    let result: { result?: string; type?: string };
    try {
      result = await sessionRequest<{ result?: string; type?: string }>(sel.session, 'evaluate', {
        expression: found.text,
        frameId: sel.frame.id,
        context: 'hover',
      });
    } catch {
      return null;
    }
    if (result.result === undefined) return null;
    return {
      pos: found.from,
      end: found.to,
      above: true,
      create() {
        const dom = document.createElement('div');
        dom.className = 'cm-debug-hover';
        const name = document.createElement('span');
        name.style.color = 'var(--color-accent, #4ea1ff)';
        name.textContent = found.text;
        const value = document.createElement('span');
        value.textContent = ` = ${result.result}`;
        dom.append(name, value);
        if (result.type) dom.title = result.type;
        return { dom };
      },
    };
  },
  { hoverTime: 350 },
);

const debugExtension: Extension = [
  marksField,
  gutter({
    class: 'cm-zoho-bp-gutter',
    markers: (v) => v.state.field(marksField).gutter,
    domEventHandlers: {
      mousedown(view, block, event) {
        if ((event as MouseEvent).button !== 0) return false;
        const file = activeAbsolutePath();
        if (!file || view !== getActiveView()) return false;
        toggleBreakpoint(file, view.state.doc.lineAt(block.from).number);
        return true;
      },
      contextmenu(view, block, event) {
        const file = activeAbsolutePath();
        if (!file || view !== getActiveView()) return false;
        event.preventDefault();
        const e = event as MouseEvent;
        useBreakpointEditor.getState().open({
          file,
          line: view.state.doc.lineAt(block.from).number,
          x: e.clientX,
          y: e.clientY,
        });
        return true;
      },
    },
  }),
  valueHover,
  debugTheme,
];

function apply() {
  const view = getActiveView();
  if (!view) return;
  const file = activeAbsolutePath();
  if (!view.state.field(marksField, false)) {
    view.dispatch({ effects: StateEffect.appendConfig.of(debugExtension) });
  }
  const breakpoints = file ? (useDebugServerStore.getState().breakpoints[file] ?? []) : [];
  const { selected, top } = useDebugStore.getState();
  const focused = focusedSession();
  const paused = focused && focused.state === 'stopped' ? top[focused.id] : undefined;
  const topLine = paused && file && paused.path === file ? paused.line : null;
  const frameLine =
    selected && file && selected.frame.path === file && selected.session === focused?.id
      ? selected.frame.line
      : null;
  try {
    view.dispatch({ effects: setMarks.of({ breakpoints, top: topLine, frame: frameLine }) });
  } catch {
    // The view went away.
  }
}

let frame = 0;
const schedule = () => {
  cancelAnimationFrame(frame);
  frame = requestAnimationFrame(apply);
};

/**
 * Keeps the editor's breakpoints and paused lines current, loads the call stack when a
 * program pauses and reveals where. Runs while the IDE is open, Zoho Services or not.
 */
export function startDebugEditor(): () => void {
  schedule();
  let reasons = new Map<string, string>();
  const sessionsChanged = () => {
    const sessions = [
      ...useZohoStore.getState().debugSessions,
      ...useDebugServerStore.getState().sessions,
    ];
    const next = new Map<string, string>();
    for (const session of sessions) {
      const key =
        session.state === 'stopped'
          ? `stopped:${session.threadId}:${session.reason}:${session.description ?? ''}`
          : session.state;
      next.set(session.id, key);
      if (session.state === 'stopped' && reasons.get(session.id) !== key) {
        // A new pause: this session is the one the toolbar and keys act on, and its
        // code opens; unless another page started it (it is listed here, nothing moves).
        const js = useDebugServerStore.getState().sessions.some((x) => x.id === session.id);
        const reveal = !js || launchedHere(session.id);
        if (reveal) useDebugStore.getState().focus(session.id);
        void useDebugStore
          .getState()
          .loadStack(session.id, session.threadId, reveal)
          .catch(() => undefined);
      }
      if (session.state !== 'stopped' && reasons.get(session.id)?.startsWith('stopped')) {
        const sel = useDebugStore.getState().selected;
        if (sel?.session === session.id) useDebugStore.setState({ selected: null });
        useDebugStore.setState((s) => {
          const { [session.id]: _gone, ...top } = s.top;
          return { top };
        });
      }
    }
    for (const id of reasons.keys()) if (!next.has(id)) useDebugStore.getState().clear(id);
    reasons = next;
    if (!useDebugStore.getState().focused && sessions[0])
      useDebugStore.getState().focus(sessions[0].id);
    schedule();
  };
  const stops = [
    useZohoStore.subscribe((s, prev) => {
      if (s.debugSessions !== prev.debugSessions) sessionsChanged();
    }),
    useDebugServerStore.subscribe((s, prev) => {
      if (s.breakpoints !== prev.breakpoints) schedule();
      if (s.sessions !== prev.sessions) sessionsChanged();
    }),
    useDebugStore.subscribe((s, prev) => {
      if (s.top !== prev.top || s.focused !== prev.focused) schedule();
      if (s.selected === prev.selected) return;
      schedule();
    }),
    useFridayStore.subscribe(
      (s, prev) => (s.active !== prev.active || s.buffers !== prev.buffers) && schedule(),
    ),
    useEdithStore.subscribe((s, prev) => s.fridayRepoId !== prev.fridayRepoId && schedule()),
  ];
  sessionsChanged();
  return () => {
    cancelAnimationFrame(frame);
    for (const stop of stops) stop();
  };
}
