import { EditorState } from '@codemirror/state';
import type { FridayBlameLine } from '@jarvis/shared';
import { describe, expect, it } from 'vitest';
import { combosFor, FRIDAY_SHORTCUTS, type ShortcutDef } from '../shortcuts';
import { blameAt, blameField, relativeTime, setBlame } from './blame';
import { bookmarkField, bookmarkLines, setBookmarkLines, toggleBookmarkAt } from './bookmarks';
import { changeAtLine, gitChanges, gitDiffField, revertSpec, setGitBase } from './git-gutter';
import { IDE_COMMANDS } from './ide-command-list';
import { addSnapshot, historyFile, listSnapshots } from './local-history';
import { splitLines } from './line-diff';
import { patchTo } from './text-patch';

const BASE = 'one\ntwo\nthree\nfour\nfive\n';

function withBase(doc: string, base = BASE) {
  return EditorState.create({ doc, extensions: [gitDiffField] }).update({
    effects: setGitBase.of(base),
  }).state;
}

function revert(state: EditorState, base = BASE): string {
  const [change] = gitChanges(state);
  return state
    .update({ changes: revertSpec(state, change!, splitLines(base)) })
    .state.doc.toString();
}

describe('git change markers', () => {
  it('finds added, modified and deleted lines against HEAD', () => {
    expect(gitChanges(withBase(BASE))).toEqual([]);
    expect(gitChanges(withBase('one\nTWO\nthree\nfour\nfive\n'))[0]).toMatchObject({
      kind: 'modify',
      newFrom: 1,
      newTo: 2,
    });
    expect(gitChanges(withBase('one\ntwo\nnew\nthree\nfour\nfive\n'))[0]).toMatchObject({
      kind: 'add',
      newFrom: 2,
      newTo: 3,
    });
    expect(gitChanges(withBase('one\nthree\nfour\nfive\n'))[0]).toMatchObject({
      kind: 'delete',
      oldFrom: 1,
      oldTo: 2,
    });
  });

  it('recomputes as the text changes, and clears without a base', () => {
    const state = withBase(BASE);
    const edited = state.update({ changes: { from: 0, to: 3, insert: 'ONE' } }).state;
    expect(gitChanges(edited)).toHaveLength(1);
    expect(gitChanges(edited.update({ effects: setGitBase.of(null) }).state)).toEqual([]);
  });

  it('reverts each kind of change back to HEAD', () => {
    expect(revert(withBase('one\nTWO\nthree\nfour\nfive\n'))).toBe(BASE);
    expect(revert(withBase('one\ntwo\nnew\nthree\nfour\nfive\n'))).toBe(BASE);
    expect(revert(withBase('one\nthree\nfour\nfive\n'))).toBe(BASE);
    // At the very end, without a final line break.
    expect(
      revert(withBase('one\ntwo\nthree\nfour\nfive\nsix', BASE.trimEnd()), BASE.trimEnd()),
    ).toBe(BASE.trimEnd());
    expect(revert(withBase('one\ntwo\nthree', BASE.trimEnd()), BASE.trimEnd())).toBe(
      BASE.trimEnd(),
    );
  });

  it('locates the change on a line, a deletion on the lines around it', () => {
    const changes = gitChanges(withBase('one\nthree\nfour\nfive\n'));
    expect(changeAtLine(changes, 0)).not.toBeNull();
    expect(changeAtLine(changes, 1)).not.toBeNull();
    expect(changeAtLine(changes, 3)).toBeNull();
  });
});

describe('inline blame', () => {
  const line = (author: string): FridayBlameLine => ({
    hash: 'a'.repeat(40),
    author,
    time: 0,
    summary: 'init',
  });

  it('accepts a blame only for the same number of lines', () => {
    const state = EditorState.create({ doc: 'a\nb\n', extensions: [blameField] });
    const ok = state.update({ effects: setBlame.of([line('Ann'), line('Bob')]) }).state;
    expect(blameAt(ok, ok.doc.line(2).from)?.author).toBe('Bob');
    const wrong = state.update({ effects: setBlame.of([line('Ann')]) }).state;
    expect(blameAt(wrong, 0)).toBeNull();
  });

  it('follows edits and marks the lines touched', () => {
    let state = EditorState.create({ doc: 'a\nb\nc', extensions: [blameField] });
    state = state.update({ effects: setBlame.of([line('A'), line('B'), line('C')]) }).state;
    state = state.update({ changes: { from: 0, insert: 'new\n' } }).state;
    expect(blameAt(state, state.doc.line(3).from)).toMatchObject({ author: 'B', edited: false });
    state = state.update({ changes: { from: state.doc.line(4).from, insert: 'x' } }).state;
    expect(blameAt(state, state.doc.line(4).from)).toMatchObject({ author: 'C', edited: true });
  });

  it('says how long ago', () => {
    const now = 1_000_000_000;
    expect(relativeTime(now - 10, now)).toBe('just now');
    expect(relativeTime(now - 60, now)).toBe('1 minute ago');
    expect(relativeTime(now - 3 * 86_400, now)).toBe('3 days ago');
    expect(relativeTime(now - 400 * 86_400, now)).toBe('1 year ago');
  });
});

describe('bookmarks', () => {
  it('toggles, restores and follows edits', () => {
    let state = EditorState.create({ doc: 'a\nb\nc\nd', extensions: [bookmarkField] });
    state = state.update({ effects: toggleBookmarkAt.of(state.doc.line(2).from + 1) }).state;
    expect(bookmarkLines(state)).toEqual([2]);
    state = state.update({ changes: { from: 0, insert: 'x\ny\n' } }).state;
    expect(bookmarkLines(state)).toEqual([4]);
    state = state.update({ effects: toggleBookmarkAt.of(state.doc.line(4).from) }).state;
    expect(bookmarkLines(state)).toEqual([]);
    state = state.update({ effects: setBookmarkLines.of([3, 1, 3, 99]) }).state;
    expect(bookmarkLines(state)).toEqual([1, 3]);
  });
});

describe('local history', () => {
  it('keeps distinct saves, newest first', async () => {
    const file = historyFile('repo', `a-${Math.random()}.ts`);
    await addSnapshot(file, 'v1', 1);
    await addSnapshot(file, 'v1', 2);
    await addSnapshot(file, 'v2', 3);
    const list = await listSnapshots(file);
    expect(list.map((s) => s.content)).toEqual(['v2', 'v1']);
  });
});

describe('editor feature shortcuts', () => {
  const key = (def: ShortcutDef, mac: boolean) =>
    combosFor(def, mac).map((c) => {
      const mod = c.mod ? (mac ? 'meta' : 'ctrl') : '';
      const ctrl = c.ctrl ? 'ctrl' : '';
      return [mod, ctrl, c.alt ? 'alt' : '', c.shift ? 'shift' : '', c.code]
        .filter(Boolean)
        .sort()
        .join('+');
    });

  it.each([true, false])('no two shortcuts share keys (mac: %s)', (mac) => {
    // The editor's own bindings count too: the capture-phase handler would steal them.
    const seen = new Map<string, string>();
    for (const def of FRIDAY_SHORTCUTS) {
      if (def.scope) continue;
      for (const k of key(def, mac)) {
        const other = seen.get(k);
        if (other && (def.command || FRIDAY_SHORTCUTS.find((d) => d.id === other)?.command)) {
          expect.fail(`${def.id} and ${other} both use ${k}`);
        }
        seen.set(k, def.id);
      }
    }
  });

  it('every editor-feature command has keys', () => {
    const commands = new Set(FRIDAY_SHORTCUTS.map((d) => d.command));
    for (const c of IDE_COMMANDS) expect(commands.has(c.id), c.id).toBe(true);
  });
});

describe('restoring another version', () => {
  const cases: [string, string][] = [
    ['a\nb\nc\n', 'a\nB\nc\n'],
    ['a\nb\nc\n', 'a\nc\n'],
    ['a\nb\nc\n', 'x\na\nb\nc\n'],
    ['a\nb\nc', 'a\nb\nc\nd\ne'],
    ['a\nb\nc\nd', 'a\nb'],
    ['a\nb', ''],
    ['', 'new\nfile\n'],
    ['one\ntwo\nthree\n', 'zero\none\n2\nthree'],
  ];
  it.each(cases)('patches %j into %j', (from, to) => {
    const state = EditorState.create({ doc: from });
    expect(state.update({ changes: patchTo(state.doc, to) }).state.doc.toString()).toBe(to);
  });

  it('leaves unchanged lines alone, so their blame survives', () => {
    let state = EditorState.create({ doc: 'a\nb\nc', extensions: [blameField] });
    const info = (author: string): FridayBlameLine => ({
      hash: 'f'.repeat(40),
      author,
      time: 0,
      summary: '',
    });
    state = state.update({ effects: setBlame.of([info('A'), info('B'), info('C')]) }).state;
    state = state.update({ changes: { from: 2, insert: 'x' } }).state;
    state = state.update({ changes: patchTo(state.doc, 'a\nb\nc') }).state;
    expect(blameAt(state, state.doc.line(3).from)).toMatchObject({ author: 'C', edited: false });
  });
});
