import { RangeSetBuilder, StateField, type EditorState, type Text } from '@codemirror/state';
import { Decoration, EditorView, WidgetType, type DecorationSet } from '@codemirror/view';
import {
  findConflicts,
  resolveRegion,
  type ConflictChoice,
  type ConflictRegion,
} from '../conflict-markers';

/** A conflict region in document positions (lines are 1-based, as in CodeMirror). */
export interface DocConflict extends ConflictRegion {
  from: number;
  to: number;
}

interface ConflictState {
  regions: DocConflict[];
  decorations: DecorationSet;
}

/** Above this size the file is not scanned on every keystroke. */
const MAX_SCAN = 4_000_000;

function docLines(doc: Text): string[] {
  const lines: string[] = [];
  for (const line of doc.iterLines()) lines.push(line);
  return lines;
}

function scan(doc: Text): DocConflict[] {
  if (doc.length > MAX_SCAN) return [];
  return findConflicts(docLines(doc)).map((r) => ({
    ...r,
    from: doc.line(r.start + 1).from,
    to: doc.line(r.end + 1).to,
  }));
}

class ActionsWidget extends WidgetType {
  constructor(
    readonly index: number,
    readonly total: number,
    readonly ours: string,
    readonly theirs: string,
    readonly hasBase: boolean,
  ) {
    super();
  }

  override eq(other: ActionsWidget) {
    return (
      other.index === this.index &&
      other.total === this.total &&
      other.ours === this.ours &&
      other.theirs === this.theirs &&
      other.hasBase === this.hasBase
    );
  }

  toDOM(view: EditorView) {
    const wrap = document.createElement('div');
    wrap.className = 'cm-cf-actions';
    wrap.setAttribute('role', 'toolbar');
    wrap.setAttribute('aria-label', `Conflict ${this.index + 1} of ${this.total}`);
    const title = document.createElement('strong');
    title.textContent = `Conflict ${this.index + 1} of ${this.total}`;
    wrap.append(title);
    const button = (label: string, choice: ConflictChoice, className = '', tip = '') => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = label;
      b.className = className;
      if (tip) b.title = tip;
      // Keep the editor's selection; act on click.
      b.addEventListener('mousedown', (e) => e.preventDefault());
      b.addEventListener('click', () => {
        const region = view.state.field(conflictField).regions[this.index];
        if (region) acceptConflict(view, region, choice);
      });
      wrap.append(b);
    };
    button('Accept current', 'ours', 'cm-cf-ours-btn', `Keep ${this.ours || 'our'} side`);
    button('Accept incoming', 'theirs', 'cm-cf-theirs-btn', `Take ${this.theirs || 'their'} side`);
    button('Accept both', 'both', '', 'Current first, then incoming');
    if (this.hasBase) button('Accept base', 'base', '', 'The common ancestor');
    return wrap;
  }

  override ignoreEvent() {
    return true;
  }
}

const lineDeco = (cls: string) => Decoration.line({ class: cls });

function decorate(state: EditorState, regions: DocConflict[]): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>();
  const doc = state.doc;
  regions.forEach((r, index) => {
    const first = doc.line(r.start + 1);
    builder.add(
      first.from,
      first.from,
      Decoration.widget({
        widget: new ActionsWidget(
          index,
          regions.length,
          r.oursLabel,
          r.theirsLabel,
          r.base !== null,
        ),
        block: true,
        side: -1,
      }),
    );
    for (let i = r.start; i <= r.end; i++) {
      const line = doc.line(i + 1);
      let cls: string;
      if (i === r.start) cls = 'cm-cf-marker cm-cf-marker-ours';
      else if (i === r.base) cls = 'cm-cf-marker cm-cf-marker-base';
      else if (i === r.middle) cls = 'cm-cf-marker cm-cf-marker-middle';
      else if (i === r.end) cls = 'cm-cf-marker cm-cf-marker-theirs';
      else if (i < (r.base ?? r.middle)) cls = 'cm-cf-ours';
      else if (i < r.middle) cls = 'cm-cf-base';
      else cls = 'cm-cf-theirs';
      builder.add(line.from, line.from, lineDeco(cls));
    }
  });
  return builder.finish();
}

function compute(state: EditorState): ConflictState {
  const regions = scan(state.doc);
  return { regions, decorations: decorate(state, regions) };
}

/** Finds conflict markers on every change and decorates them with accept buttons. */
export const conflictField = StateField.define<ConflictState>({
  create: compute,
  update: (value, tr) => (tr.docChanged ? compute(tr.state) : value),
  provide: (f) => EditorView.decorations.from(f, (v) => v.decorations),
});

export function conflictsOf(state: EditorState): DocConflict[] {
  return state.field(conflictField, false)?.regions ?? [];
}

/** Replaces a region, markers included, with the chosen side. */
export function acceptConflict(view: EditorView, region: DocConflict, choice: ConflictChoice) {
  const { state } = view;
  const doc = state.doc;
  const lines = docLines(doc);
  const replacement = resolveRegion(lines, region, choice);
  let from = region.from;
  let to = region.to;
  let insert = replacement.join(state.lineBreak);
  if (!replacement.length) {
    // Nothing left: remove the region's lines entirely, line break included.
    if (region.end + 2 <= doc.lines) to = doc.line(region.end + 2).from;
    else if (region.start > 0) from = doc.line(region.start).to;
    insert = '';
  }
  view.dispatch({
    changes: { from, to, insert },
    selection: { anchor: from },
    scrollIntoView: true,
    userEvent: 'input.conflict',
  });
  view.focus();
}

/** Accepts one side for every region in the document (one undo step). */
export function acceptAllConflicts(view: EditorView, choice: ConflictChoice) {
  const regions = conflictsOf(view.state);
  if (!regions.length) return;
  const lines = docLines(view.state.doc);
  const doc = view.state.doc;
  view.dispatch({
    changes: regions.map((r) => {
      const replacement = resolveRegion(lines, r, choice);
      if (replacement.length) {
        return { from: r.from, to: r.to, insert: replacement.join(view.state.lineBreak) };
      }
      const to = r.end + 2 <= doc.lines ? doc.line(r.end + 2).from : r.to;
      return { from: r.from, to, insert: '' };
    }),
    userEvent: 'input.conflict',
  });
}

/** Moves the cursor to the next (dir 1) or previous (dir -1) conflict, wrapping around. */
export function gotoConflict(view: EditorView, dir: 1 | -1): boolean {
  const regions = conflictsOf(view.state);
  if (!regions.length) return false;
  const head = view.state.selection.main.head;
  let target: DocConflict | undefined;
  if (dir === 1) target = regions.find((r) => r.from > head) ?? regions[0];
  else
    target =
      [...regions].reverse().find((r) => r.from < head && !(head <= r.to && head >= r.from)) ??
      regions[regions.length - 1];
  if (!target) return false;
  view.dispatch({
    selection: { anchor: target.from },
    effects: EditorView.scrollIntoView(target.from, { y: 'center' }),
  });
  view.focus();
  return true;
}

/** Index of the conflict the cursor is in or just after, for "conflict N of M". */
export function currentConflictIndex(state: EditorState): number {
  const regions = conflictsOf(state);
  const head = state.selection.main.head;
  let index = -1;
  regions.forEach((r, i) => {
    if (r.from <= head) index = i;
  });
  return index;
}
