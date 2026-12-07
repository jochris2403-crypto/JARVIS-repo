import { startCompletion } from '@codemirror/autocomplete';
import {
  copyLineDown,
  copyLineUp,
  cursorMatchingBracket,
  deleteLine,
  deleteToLineEnd,
  indentSelection,
  toggleBlockComment,
  toggleComment,
} from '@codemirror/commands';
import { selectNextOccurrence } from '@codemirror/search';
import { EditorSelection, type StateCommand } from '@codemirror/state';
import type { KeyBinding } from '@codemirror/view';

/** Upper- or lower-cases the selections, or the word at each cursor. */
function changeCase(upper: boolean): StateCommand {
  return ({ state, dispatch }) => {
    if (state.readOnly) return false;
    const tr = state.changeByRange((range) => {
      const target = range.empty ? state.wordAt(range.head) : range;
      if (!target) return { range };
      const text = state.sliceDoc(target.from, target.to);
      const insert = upper ? text.toUpperCase() : text.toLowerCase();
      // Case changes keep the length, so the selection stays where it is.
      return { changes: { from: target.from, to: target.to, insert }, range };
    });
    dispatch(state.update(tr, { scrollIntoView: true, userEvent: 'input' }));
    return true;
  };
}

/** A new line above the current one, with the cursor on it (Eclipse's "Insert line above"). */
const insertLineAbove: StateCommand = ({ state, dispatch }) => {
  if (state.readOnly) return false;
  const tr = state.changeByRange((range) => {
    const line = state.doc.lineAt(range.head);
    const indent = /^\s*/.exec(line.text)?.[0] ?? '';
    return {
      changes: { from: line.from, insert: indent + state.lineBreak },
      range: EditorSelection.cursor(line.from + indent.length),
    };
  });
  dispatch(state.update(tr, { scrollIntoView: true, userEvent: 'input' }));
  return true;
};

/** A new line below the current one, wherever the cursor is in it (Eclipse's Shift+Enter). */
const insertLineBelow: StateCommand = ({ state, dispatch }) => {
  if (state.readOnly) return false;
  const tr = state.changeByRange((range) => {
    const line = state.doc.lineAt(range.head);
    const indent = /^\s*/.exec(line.text)?.[0] ?? '';
    const insert = state.lineBreak + indent;
    return {
      changes: { from: line.to, insert },
      range: EditorSelection.cursor(line.to + insert.length),
    };
  });
  dispatch(state.update(tr, { scrollIntoView: true, userEvent: 'input' }));
  return true;
};

/**
 * Eclipse key bindings, ahead of CodeMirror's defaults so they win where both bind
 * the same keys (⌘D deletes the line, as in Eclipse, rather than selecting the next
 * match). ⌘K stays the command palette, so Eclipse's ⌘K / ⌘⇧K find-next is left
 * to F3 / ⌘G. Settings lists these with the other editor shortcuts (`../shortcuts.ts`).
 */
export const eclipseKeymap: readonly KeyBinding[] = [
  { key: 'Mod-d', run: deleteLine, preventDefault: true },
  { key: 'Mod-Shift-d', run: selectNextOccurrence, preventDefault: true },
  { key: 'Mod-Alt-ArrowDown', run: copyLineDown, preventDefault: true },
  { key: 'Mod-Alt-ArrowUp', run: copyLineUp, preventDefault: true },
  { key: 'Shift-Enter', run: insertLineBelow },
  { key: 'Mod-Alt-Enter', run: insertLineAbove, preventDefault: true },
  { key: 'Mod-Shift-c', run: toggleComment, preventDefault: true },
  { key: 'Mod-Shift-/', run: toggleBlockComment, preventDefault: true },
  { key: 'Mod-Shift-x', run: changeCase(true), preventDefault: true },
  { key: 'Mod-Shift-y', run: changeCase(false), preventDefault: true },
  { key: 'Mod-Shift-p', run: cursorMatchingBracket, preventDefault: true },
  { key: 'Mod-i', run: indentSelection, preventDefault: true },
  { key: 'Mod-Shift-Delete', run: deleteToLineEnd, preventDefault: true },
  { key: 'Alt-/', run: startCompletion, preventDefault: true },
];
