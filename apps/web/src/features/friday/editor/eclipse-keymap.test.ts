import { EditorSelection, EditorState, type Transaction } from '@codemirror/state';
import { describe, expect, it } from 'vitest';
import { eclipseKeymap } from './eclipse-keymap';

/** Runs the command bound to `key` on a document whose `|` marks the cursor. */
function press(key: string, doc: string, selection?: { anchor: number; head: number }) {
  const cursor = doc.indexOf('|');
  let state = EditorState.create({
    doc: doc.replace('|', ''),
    selection: selection
      ? EditorSelection.single(selection.anchor, selection.head)
      : EditorSelection.cursor(cursor),
  });
  const binding = eclipseKeymap.find((b) => b.key === key);
  const run = binding?.run as unknown as (t: {
    state: EditorState;
    dispatch: (tr: Transaction) => void;
  }) => boolean;
  run({ state, dispatch: (tr) => (state = tr.state) });
  const head = state.selection.main.head;
  return state.doc.sliceString(0, head) + '|' + state.doc.sliceString(head);
}

describe('Eclipse editor keys', () => {
  it('changes the case of the word at the cursor, or of the selection', () => {
    expect(press('Mod-Shift-x', 'int co|unt = 1;')).toBe('int CO|UNT = 1;');
    expect(press('Mod-Shift-y', 'MAX_SIZE', { anchor: 0, head: 3 })).toBe('max|_SIZE');
  });

  it('inserts a line below or above, keeping the indentation', () => {
    expect(press('Shift-Enter', '  fo|o();\nbar();')).toBe('  foo();\n  |\nbar();');
    expect(press('Mod-Alt-Enter', 'a\n    b|c')).toBe('a\n    |\n    bc');
  });

  it('gives ⌘D to delete line', () => {
    expect(eclipseKeymap.find((b) => b.key === 'Mod-d')?.run?.name).toBe('deleteLine');
  });
});
