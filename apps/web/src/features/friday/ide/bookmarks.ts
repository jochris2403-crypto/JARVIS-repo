import {
  EditorSelection,
  RangeSet,
  RangeValue,
  StateEffect,
  StateField,
  type EditorState,
  type Extension,
} from '@codemirror/state';
import { EditorView, gutter, GutterMarker } from '@codemirror/view';

/* Bookmarks (JetBrains F11, VS Code's Bookmarks): marked lines that follow edits,
   with next / previous and a list in the explorer. */

class Mark extends RangeValue {}
const MARK = new Mark();

/** Toggles a bookmark on the line containing the position. */
export const toggleBookmarkAt = StateEffect.define<number>();
/** Replaces every bookmark with these 1-based lines (restored when a file opens). */
export const setBookmarkLines = StateEffect.define<readonly number[]>();

export const bookmarkField = StateField.define<RangeSet<Mark>>({
  create: () => RangeSet.empty,
  update(set, tr) {
    let next = set.map(tr.changes);
    for (const e of tr.effects) {
      if (e.is(setBookmarkLines)) {
        const doc = tr.state.doc;
        next = RangeSet.of(
          [...new Set(e.value)]
            .filter((n) => n >= 1 && n <= doc.lines)
            .sort((a, b) => a - b)
            .map((n) => MARK.range(doc.line(n).from)),
        );
      } else if (e.is(toggleBookmarkAt)) {
        const line = tr.state.doc.lineAt(e.value);
        let had = false;
        next.between(line.from, line.to, () => {
          had = true;
        });
        next = had
          ? next.update({ filter: (from) => from < line.from || from > line.to })
          : next.update({ add: [MARK.range(line.from)], sort: true });
      }
    }
    return next;
  },
});

/** Bookmarked lines, 1-based, in order, without duplicates. */
export function bookmarkLines(state: EditorState): number[] {
  const set = state.field(bookmarkField, false);
  if (!set) return [];
  const lines = new Set<number>();
  set.between(0, state.doc.length, (from) => {
    lines.add(state.doc.lineAt(from).number);
  });
  return [...lines].sort((a, b) => a - b);
}

export function toggleBookmark(view: EditorView): boolean {
  view.dispatch({ effects: toggleBookmarkAt.of(view.state.selection.main.head) });
  return true;
}

/** Moves to the next (1) or previous (-1) bookmark in this file, wrapping. */
export function gotoBookmark(view: EditorView, dir: 1 | -1): boolean {
  const lines = bookmarkLines(view.state);
  if (!lines.length) return false;
  const current = view.state.doc.lineAt(view.state.selection.main.head).number;
  const target =
    (dir > 0 ? lines.find((l) => l > current) : [...lines].reverse().find((l) => l < current)) ??
    (dir > 0 ? lines[0]! : lines[lines.length - 1]!);
  const pos = view.state.doc.line(target).from;
  view.dispatch({
    selection: EditorSelection.cursor(pos),
    effects: EditorView.scrollIntoView(pos, { y: 'center' }),
  });
  view.focus();
  return true;
}

class BookmarkMarker extends GutterMarker {
  override toDOM() {
    const el = document.createElement('div');
    el.className = 'cm-bookmark';
    el.title = 'Bookmark';
    return el;
  }
}
const BOOKMARK = new BookmarkMarker();

export function bookmarksExtension(onChange: (lines: number[]) => void): Extension {
  return [
    bookmarkField,
    gutter({
      class: 'cm-bookmark-gutter',
      markers: (view) =>
        RangeSet.of(
          bookmarkLines(view.state).map((n) => BOOKMARK.range(view.state.doc.line(n).from)),
        ),
      lineMarkerChange: (u) =>
        u.startState.field(bookmarkField, false) !== u.state.field(bookmarkField, false),
    }),
    EditorView.updateListener.of((u) => {
      const before = u.startState.field(bookmarkField, false);
      const after = u.state.field(bookmarkField, false);
      if (before === after) return;
      // Only report when the set of lines changed, not on every edit that shifts them.
      const was = bookmarkLines(u.startState);
      const now = bookmarkLines(u.state);
      if (was.length !== now.length || was.some((l, i) => l !== now[i])) onChange(now);
    }),
    EditorView.baseTheme({
      '.cm-bookmark-gutter': { width: '10px' },
      '.cm-bookmark': {
        width: '7px',
        height: '9px',
        marginTop: '3px',
        marginLeft: '1px',
        background: 'var(--accent, #58a6ff)',
        clipPath: 'polygon(0 0, 100% 0, 100% 100%, 50% 72%, 0 100%)',
      },
    }),
  ];
}
