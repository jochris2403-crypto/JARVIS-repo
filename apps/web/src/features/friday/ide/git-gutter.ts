import {
  EditorSelection,
  RangeSet,
  StateEffect,
  StateField,
  type ChangeSpec,
  type EditorState,
  type Extension,
} from '@codemirror/state';
import {
  Decoration,
  EditorView,
  gutter,
  GutterMarker,
  WidgetType,
  type DecorationSet,
} from '@codemirror/view';
import { diffLines, splitLines, type LineChange } from './line-diff';

/* The git gutter: lines added, changed and deleted since HEAD, as VS Code and JetBrains
   show them. Clicking a marker opens the change inline (the HEAD lines, with Revert). */

/** Files with more lines than this get no gutter (the diff runs on every edit). */
const MAX_LINES = 20_000;

interface GitDiffState {
  /** HEAD's lines; null when the file is not in HEAD (new, untracked) or not loaded. */
  base: string[] | null;
  changes: LineChange[];
}

export const setGitBase = StateEffect.define<string | null>();

function compute(state: EditorState, base: string[] | null): LineChange[] {
  if (!base || state.doc.lines > MAX_LINES) return [];
  // Like splitLines: a final line break ends the last line rather than starting another.
  const lines = state.doc.toJSON();
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
  return diffLines(base, lines);
}

export const gitDiffField = StateField.define<GitDiffState>({
  create: () => ({ base: null, changes: [] }),
  update(value, tr) {
    let base = value.base;
    let rebased = false;
    for (const e of tr.effects) {
      if (e.is(setGitBase)) {
        base = e.value === null ? null : splitLines(e.value);
        rebased = true;
      }
    }
    if (!rebased && !tr.docChanged) return value;
    return { base, changes: compute(tr.state, base) };
  },
});

/** The changes against HEAD in this state (empty without a HEAD version). */
export const gitChanges = (state: EditorState): LineChange[] =>
  state.field(gitDiffField, false)?.changes ?? [];

/** The change on (or, for a deletion, just below) a 0-based line. */
export function changeAtLine(changes: readonly LineChange[], line: number): LineChange | null {
  return (
    changes.find((c) =>
      c.kind === 'delete'
        ? line === Math.max(0, c.newFrom - 1) || line === c.newFrom
        : line >= c.newFrom && line < c.newTo,
    ) ?? null
  );
}

/** The edit that puts a change's HEAD lines back. */
export function revertSpec(
  state: EditorState,
  change: LineChange,
  base: readonly string[],
): ChangeSpec {
  const doc = state.doc;
  const old = base.slice(change.oldFrom, change.oldTo);
  if (change.newTo > change.newFrom) {
    const from = doc.line(change.newFrom + 1).from;
    if (old.length)
      return { from, to: doc.line(change.newTo).to, insert: old.join(state.lineBreak) };
    // Added lines: remove them with their line breaks.
    if (change.newTo < doc.lines) return { from, to: doc.line(change.newTo + 1).from, insert: '' };
    return {
      from: change.newFrom > 0 ? doc.line(change.newFrom).to : 0,
      to: doc.length,
      insert: '',
    };
  }
  // Deleted lines: insert them where they were.
  if (change.newFrom < doc.lines) {
    return {
      from: doc.line(change.newFrom + 1).from,
      insert: old.join(state.lineBreak) + state.lineBreak,
    };
  }
  return {
    from: doc.length,
    insert: (doc.length ? state.lineBreak : '') + old.join(state.lineBreak),
  };
}

// ── Gutter ──────────────────────────────────────────────────────────────────

class ChangeMarker extends GutterMarker {
  constructor(readonly kind: LineChange['kind']) {
    super();
  }
  override eq(other: ChangeMarker) {
    return other.kind === this.kind;
  }
  override toDOM() {
    const el = document.createElement('div');
    el.className = `cm-git-marker cm-git-${this.kind}`;
    el.title =
      this.kind === 'add'
        ? 'Added since HEAD — click to see the change'
        : this.kind === 'delete'
          ? 'Lines deleted here — click to see them'
          : 'Changed since HEAD — click to see the change';
    return el;
  }
}
const MARKERS = {
  add: new ChangeMarker('add'),
  modify: new ChangeMarker('modify'),
  delete: new ChangeMarker('delete'),
};

function markersOf(state: EditorState): RangeSet<GutterMarker> {
  const doc = state.doc;
  const ranges = [];
  for (const c of gitChanges(state)) {
    if (c.kind === 'delete') {
      const line = Math.min(c.newFrom + 1, doc.lines);
      ranges.push(MARKERS.delete.range(doc.line(line).from));
      continue;
    }
    for (let l = c.newFrom; l < c.newTo && l < doc.lines; l++) {
      ranges.push(MARKERS[c.kind].range(doc.line(l + 1).from));
    }
  }
  return RangeSet.of(ranges, true);
}

// ── Inline peek ─────────────────────────────────────────────────────────────

/** Opens the change at a 0-based line inline, or closes it when it is already open (null closes). */
export const togglePeek = StateEffect.define<number | null>();
/** Opens exactly this change (null closes). */
const setPeek = StateEffect.define<number | null>();

const peekLine = StateField.define<number | null>({
  create: () => null,
  update(value, tr) {
    let next = value;
    let touched = false;
    for (const e of tr.effects) {
      if (e.is(togglePeek)) next = e.value === next ? null : e.value;
      else if (e.is(setPeek)) next = e.value;
      else continue;
      touched = true;
    }
    if (touched) return next;
    if (value === null || !tr.docChanged) return value;
    // An edit inside the peeked change closes it; elsewhere it follows its line.
    const pos = tr.startState.doc.line(Math.min(value + 1, tr.startState.doc.lines)).from;
    const mapped = tr.changes.mapPos(pos, 1, 1);
    return mapped === null ? null : tr.state.doc.lineAt(mapped).number - 1;
  },
});

class PeekWidget extends WidgetType {
  constructor(
    readonly change: LineChange,
    readonly old: string[],
    readonly index: number,
    readonly total: number,
  ) {
    super();
  }
  override eq(other: PeekWidget) {
    return (
      other.index === this.index &&
      other.total === this.total &&
      other.change.kind === this.change.kind &&
      other.old.join('\n') === this.old.join('\n')
    );
  }
  override toDOM(view: EditorView) {
    const box = document.createElement('div');
    box.className = 'cm-git-peek';
    box.setAttribute('role', 'region');
    box.setAttribute('aria-label', 'Change since HEAD');
    const head = document.createElement('div');
    head.className = 'cm-git-peek-head';
    const title = document.createElement('span');
    title.textContent = `${
      this.change.kind === 'add' ? 'Added' : this.change.kind === 'delete' ? 'Deleted' : 'Changed'
    } — change ${this.index + 1} of ${this.total} since HEAD`;
    head.append(title);
    const button = (label: string, run: () => void, primary = false) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = label;
      b.className = primary ? 'cm-git-peek-btn cm-git-peek-primary' : 'cm-git-peek-btn';
      b.onmousedown = (e) => e.preventDefault();
      b.onclick = run;
      head.append(b);
    };
    button('↑', () => gotoChange(view, -1, true));
    button('↓', () => gotoChange(view, 1, true));
    button('Revert', () => revertChangeAt(view, this.change), true);
    button('Close', () => view.dispatch({ effects: setPeek.of(null) }));
    box.append(head);
    if (this.old.length) {
      const pre = document.createElement('pre');
      pre.className = 'cm-git-peek-old';
      pre.textContent = this.old.join('\n');
      box.append(pre);
    } else {
      const note = document.createElement('div');
      note.className = 'cm-git-peek-note';
      note.textContent = 'These lines are new: Revert removes them.';
      box.append(note);
    }
    return box;
  }
  override ignoreEvent() {
    return true;
  }
}

const peekDecorations = EditorView.decorations.compute([peekLine, gitDiffField], (state) => {
  const line = state.field(peekLine);
  const diff = state.field(gitDiffField);
  if (line === null || !diff.base) return Decoration.none;
  const change = changeAtLine(diff.changes, line);
  if (!change) return Decoration.none;
  const index = diff.changes.indexOf(change);
  const doc = state.doc;
  const anchorLine = Math.max(
    1,
    Math.min(change.kind === 'delete' ? change.newFrom : change.newTo, doc.lines),
  );
  const widget = Decoration.widget({
    widget: new PeekWidget(
      change,
      diff.base.slice(change.oldFrom, change.oldTo),
      index,
      diff.changes.length,
    ),
    block: true,
    side: 1,
  });
  return Decoration.set([widget.range(doc.line(anchorLine).to)]) as DecorationSet;
});

// ── Commands ────────────────────────────────────────────────────────────────

/** Moves to the next (1) or previous (-1) change, wrapping; `peek` opens it inline. */
export function gotoChange(view: EditorView, dir: 1 | -1, peek = false): boolean {
  const changes = gitChanges(view.state);
  if (!changes.length) return false;
  const line = view.state.doc.lineAt(view.state.selection.main.head).number - 1;
  let target =
    dir > 0
      ? changes.find((c) => c.newFrom > line)
      : [...changes].reverse().find((c) => c.newFrom < line);
  target ??= dir > 0 ? changes[0]! : changes[changes.length - 1]!;
  const doc = view.state.doc;
  const lineNo = Math.min(target.newFrom + 1, doc.lines);
  const pos = doc.line(lineNo).from;
  const effects: StateEffect<unknown>[] = [EditorView.scrollIntoView(pos, { y: 'center' })];
  const peekAt =
    target.kind === 'delete' ? Math.min(target.newFrom, doc.lines - 1) : target.newFrom;
  if (peek || view.state.field(peekLine) !== null) effects.push(setPeek.of(peekAt));
  view.dispatch({ selection: EditorSelection.cursor(pos), effects });
  return true;
}

/** Shows the change at the cursor inline, or hides it. */
export function peekAtCursor(view: EditorView): boolean {
  const line = view.state.doc.lineAt(view.state.selection.main.head).number - 1;
  const change = changeAtLine(gitChanges(view.state), line);
  if (!change) return false;
  view.dispatch({
    effects: togglePeek.of(
      change.kind === 'delete'
        ? Math.min(change.newFrom, view.state.doc.lines - 1)
        : change.newFrom,
    ),
  });
  return true;
}

export function revertChangeAt(view: EditorView, change: LineChange): void {
  const base = view.state.field(gitDiffField).base;
  if (!base) return;
  view.dispatch({
    changes: revertSpec(view.state, change, base),
    effects: setPeek.of(null),
    userEvent: 'revert',
  });
  view.focus();
}

// ── Extension ───────────────────────────────────────────────────────────────

/** Always present: the HEAD text and the diff, kept while the gutter is hidden. */
export const gitDiffState: Extension = [gitDiffField, peekLine];

/** The visible part: markers, the inline peek, and their styles. */
export function gitGutterView(): Extension {
  return [
    gutter({
      class: 'cm-git-gutter',
      markers: (view) => markersOf(view.state),
      lineMarkerChange: (update) =>
        update.startState.field(gitDiffField, false) !== update.state.field(gitDiffField, false),
      domEventHandlers: {
        mousedown(view, line) {
          const n = view.state.doc.lineAt(line.from).number - 1;
          const change = changeAtLine(gitChanges(view.state), n);
          if (!change) return false;
          view.dispatch({ effects: togglePeek.of(n) });
          return true;
        },
      },
    }),
    peekDecorations,
    EditorView.baseTheme({
      '.cm-git-gutter': { width: '5px', paddingLeft: '1px' },
      '.cm-git-gutter .cm-gutterElement': { cursor: 'pointer' },
      '.cm-git-marker': { width: '3px', height: '100%' },
      '.cm-git-add': { background: 'var(--success, #3fb950)' },
      '.cm-git-modify': { background: 'var(--accent, #58a6ff)' },
      '.cm-git-delete': {
        height: '0',
        width: '0',
        marginTop: '-1px',
        borderTop: '4px solid transparent',
        borderBottom: '4px solid transparent',
        borderLeft: '5px solid var(--danger, #f85149)',
      },
      '.cm-git-peek': {
        margin: '2px 0 4px',
        border: '1px solid var(--border-strong, #444)',
        borderLeft: '3px solid var(--accent, #58a6ff)',
        borderRadius: '4px',
        background: 'var(--surface, #161b22)',
        fontFamily: 'inherit',
      },
      '.cm-git-peek-head': {
        display: 'flex',
        alignItems: 'center',
        gap: '6px',
        padding: '3px 8px',
        fontFamily: 'var(--font-sans, system-ui)',
        fontSize: '11px',
        color: 'var(--fg-muted, #8b949e)',
        borderBottom: '1px solid var(--border, #30363d)',
      },
      '.cm-git-peek-head span': { marginRight: 'auto' },
      '.cm-git-peek-btn': {
        padding: '1px 8px',
        borderRadius: '3px',
        border: '1px solid var(--border, #30363d)',
        background: 'transparent',
        color: 'inherit',
        cursor: 'pointer',
        font: 'inherit',
      },
      '.cm-git-peek-btn:hover': { background: 'var(--surface-hover, #21262d)', color: 'var(--fg)' },
      '.cm-git-peek-primary': {
        borderColor: 'var(--accent, #58a6ff)',
        color: 'var(--accent, #58a6ff)',
      },
      '.cm-git-peek-old': {
        margin: '0',
        padding: '4px 8px',
        whiteSpace: 'pre',
        overflowX: 'auto',
        background: 'color-mix(in srgb, var(--danger, #f85149) 12%, transparent)',
        color: 'var(--fg, #c9d1d9)',
        textDecoration: 'line-through',
        textDecorationColor: 'color-mix(in srgb, var(--danger, #f85149) 50%, transparent)',
      },
      '.cm-git-peek-note': {
        padding: '4px 8px',
        fontFamily: 'var(--font-sans, system-ui)',
        fontSize: '11px',
        color: 'var(--fg-subtle, #6e7681)',
      },
    }),
  ];
}
