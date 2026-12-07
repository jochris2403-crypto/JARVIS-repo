import { StateEffect, StateField, type EditorState, type Extension } from '@codemirror/state';
import { Decoration, EditorView, WidgetType } from '@codemirror/view';
import type { FridayBlameLine } from '@jarvis/shared';

/* Inline blame (GitLens / JetBrains "Annotate"): who last changed the line under the
   cursor, when, and the commit's summary, faint at the end of the line. */

interface BlameEntry {
  /** Start of the line it describes, mapped through later edits. */
  pos: number;
  info: FridayBlameLine;
  /** The line was edited since the blame was read. */
  edited: boolean;
}

/** Blame of the file as it is on disk; dispatch it while the editor holds that same text. */
export const setBlame = StateEffect.define<FridayBlameLine[] | null>();

export const blameField = StateField.define<BlameEntry[] | null>({
  create: () => null,
  update(value, tr) {
    for (const e of tr.effects) {
      if (!e.is(setBlame)) continue;
      const lines = e.value;
      // A blame for different text (the file changed again meanwhile) would point at wrong
      // lines. A final line break makes the editor show one more (empty) line than git blames.
      const doc = tr.state.doc;
      const expected = doc.line(doc.lines).length ? doc.lines : doc.lines - 1;
      if (!lines || lines.length !== expected) return null;
      return lines.map((info, i) => ({
        pos: tr.state.doc.line(Math.min(i + 1, tr.state.doc.lines)).from,
        info,
        edited: false,
      }));
    }
    if (!value || !tr.docChanged) return value;
    const touched: [number, number][] = [];
    tr.changes.iterChangedRanges((fromA, toA) => touched.push([fromA, toA]));
    const old = tr.startState.doc;
    return value.map((entry) => {
      const end = old.lineAt(entry.pos).to;
      const edited = entry.edited || touched.some(([a, b]) => a <= end && b >= entry.pos);
      return { pos: tr.changes.mapPos(entry.pos, -1), info: entry.info, edited };
    });
  },
});

/** The blame of the line at `pos`, or null (no blame, or a line added since). */
export function blameAt(
  state: EditorState,
  pos: number,
): (FridayBlameLine & { edited: boolean }) | null {
  const entries = state.field(blameField, false);
  if (!entries) return null;
  const from = state.doc.lineAt(pos).from;
  // Entries stay sorted by position: binary search.
  let lo = 0;
  let hi = entries.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const p = entries[mid]!.pos;
    if (p === from) {
      // Several entries can collapse onto one position when lines are deleted: take the last.
      let i = mid;
      while (i + 1 < entries.length && entries[i + 1]!.pos === from) i++;
      return { ...entries[i]!.info, edited: entries[i]!.edited };
    }
    if (p < from) lo = mid + 1;
    else hi = mid - 1;
  }
  return null;
}

const UNITS: [number, string][] = [
  [60 * 60 * 24 * 365, 'year'],
  [60 * 60 * 24 * 30, 'month'],
  [60 * 60 * 24 * 7, 'week'],
  [60 * 60 * 24, 'day'],
  [60 * 60, 'hour'],
  [60, 'minute'],
];

/** "3 days ago", "just now". */
export function relativeTime(seconds: number, now = Date.now() / 1000): string {
  const diff = Math.max(0, now - seconds);
  for (const [size, unit] of UNITS) {
    const n = Math.floor(diff / size);
    if (n >= 1) return `${n} ${unit}${n === 1 ? '' : 's'} ago`;
  }
  return 'just now';
}

/** The annotation text for one line. */
export function blameText(info: FridayBlameLine & { edited: boolean }): string {
  if (info.edited || info.hash === null) return 'You · uncommitted changes';
  return `${info.author}, ${relativeTime(info.time)} · ${info.summary}`;
}

class BlameWidget extends WidgetType {
  constructor(
    readonly text: string,
    readonly title: string,
  ) {
    super();
  }
  override eq(other: BlameWidget) {
    return other.text === this.text;
  }
  override toDOM() {
    const span = document.createElement('span');
    span.className = 'cm-inline-blame';
    span.textContent = this.text;
    span.title = this.title;
    return span;
  }
}

const blameDecoration = EditorView.decorations.compute(['selection', blameField], (state) => {
  const sel = state.selection.main;
  const info = blameAt(state, sel.head);
  if (!info) return Decoration.none;
  const line = state.doc.lineAt(sel.head);
  const title =
    info.hash && !info.edited
      ? `${info.hash.slice(0, 10)} · ${info.author} · ${new Date(info.time * 1000).toLocaleString()}\n${info.summary}`
      : 'This line has changes that are not committed';
  return Decoration.set([
    Decoration.widget({ widget: new BlameWidget(blameText(info), title), side: 1 }).range(line.to),
  ]);
});

/** Always present: the blame data, kept in step with edits while the annotation is hidden. */
export const blameState: Extension = blameField;

/** The visible annotation. */
export function inlineBlameView(): Extension {
  return [
    blameDecoration,
    EditorView.baseTheme({
      '.cm-inline-blame': {
        marginLeft: '3em',
        color: 'var(--fg-subtle, #6e7681)',
        fontStyle: 'italic',
        opacity: '0.75',
        whiteSpace: 'pre',
        pointerEvents: 'auto',
        userSelect: 'none',
      },
    }),
  ];
}
