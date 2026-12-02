import { describe, expect, it } from 'vitest';
import { findConflicts, resolveAll, resolveRegion } from './conflict-markers';
import { fuzzyMatch, parseLocation, rankFiles } from './fuzzy';
import { matchSpan } from './match-span';
import { commandForEvent, comboText, FRIDAY_SHORTCUTS, type KeyLike } from './shortcuts';

const key = (code: string, mods: Partial<KeyLike> = {}): KeyLike => ({
  code,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  ...mods,
});

describe('shortcuts', () => {
  it('maps Mod to ⌘ on macOS and Ctrl elsewhere', () => {
    expect(commandForEvent(key('KeyR', { metaKey: true, shiftKey: true }), true)).toBe('quickOpen');
    expect(commandForEvent(key('KeyR', { ctrlKey: true, shiftKey: true }), true)).toBeNull();
    expect(commandForEvent(key('KeyR', { ctrlKey: true, shiftKey: true }), false)).toBe(
      'quickOpen',
    );
    expect(commandForEvent(key('KeyR', { metaKey: true, shiftKey: true }), false)).toBeNull();
  });

  it('keeps Ctrl+H literal on every platform (⌘H hides the app on macOS)', () => {
    expect(commandForEvent(key('KeyH', { ctrlKey: true }), true)).toBe('searchFiles');
    expect(commandForEvent(key('KeyH', { ctrlKey: true }), false)).toBe('searchFiles');
    expect(commandForEvent(key('KeyH', { metaKey: true }), true)).toBeNull();
  });

  it('accepts Ctrl+F as well as ⌘F for find on macOS', () => {
    expect(commandForEvent(key('KeyF', { metaKey: true }), true)).toBe('find');
    expect(commandForEvent(key('KeyF', { ctrlKey: true }), true)).toBe('find');
    expect(commandForEvent(key('KeyF', { ctrlKey: true }), false)).toBe('find');
    expect(commandForEvent(key('KeyF', { ctrlKey: true, shiftKey: true }), false)).toBe(
      'searchFiles',
    );
  });

  it('labels keys the way each platform writes them', () => {
    const quick = FRIDAY_SHORTCUTS.find((s) => s.id === 'quickOpen')!.combos[0]!;
    expect(comboText(quick, true)).toBe('⇧⌘R');
    expect(comboText(quick, false)).toBe('Ctrl+Shift+R');
  });

  it('gives every command key combination to one command only', () => {
    const seen = new Map<string, string>();
    for (const mac of [true, false]) {
      for (const def of FRIDAY_SHORTCUTS) {
        for (const c of def.combos) {
          if (c.platform && c.platform !== (mac ? 'mac' : 'other')) continue;
          const id = `${mac}:${def.scope ?? 'all'}:${comboText(c, mac)}`;
          expect(seen.get(id) ?? def.id, id).toBe(def.id);
          seen.set(id, def.id);
        }
      }
    }
  });
});

describe('fuzzy file matching', () => {
  const files = [
    'apps/web/src/features/friday/friday-store.ts',
    'apps/web/src/features/edith/edith-store.ts',
    'apps/server/src/services/git.service.ts',
    'README.md',
    'apps/web/src/stores/ui-store.ts',
  ];

  it('matches characters in order, case-insensitively', () => {
    expect(fuzzyMatch('gsvc', 'apps/server/src/services/git.service.ts')).not.toBeNull();
    expect(fuzzyMatch('xyz', 'README.md')).toBeNull();
  });

  it('ranks file-name and word-start matches first', () => {
    expect(rankFiles(files, 'fridaystore')[0]!.path).toBe(
      'apps/web/src/features/friday/friday-store.ts',
    );
    expect(rankFiles(files, 'readme')[0]!.path).toBe('README.md');
    expect(rankFiles(files, 'uistore')[0]!.path).toBe('apps/web/src/stores/ui-store.ts');
    expect(rankFiles(files, 'edith/store')[0]!.path).toBe(
      'apps/web/src/features/edith/edith-store.ts',
    );
  });

  it('reads a trailing :line:column', () => {
    expect(parseLocation('app.ts:42')).toEqual({ query: 'app.ts', line: 42, column: undefined });
    expect(parseLocation('app.ts:42:7')).toEqual({ query: 'app.ts', line: 42, column: 7 });
    expect(parseLocation('app.ts')).toEqual({ query: 'app.ts' });
  });
});

describe('conflict markers', () => {
  const text = [
    'top',
    '<<<<<<< HEAD',
    'ours 1',
    'ours 2',
    '=======',
    'theirs',
    '>>>>>>> feature/x',
    'middle',
    '<<<<<<< HEAD',
    'mine',
    '||||||| base',
    'original',
    '=======',
    '>>>>>>> other',
    'end',
  ];

  it('finds regions, with or without a base section', () => {
    expect(findConflicts(text)).toEqual([
      { start: 1, base: null, middle: 4, end: 6, oursLabel: 'HEAD', theirsLabel: 'feature/x' },
      { start: 8, base: 10, middle: 12, end: 13, oursLabel: 'HEAD', theirsLabel: 'other' },
    ]);
  });

  it('ignores unfinished and stray markers', () => {
    expect(findConflicts(['=======', '>>>>>>> x', '<<<<<<< a', 'no end'])).toEqual([]);
    expect(findConflicts(['<<<<<<<< eight', '=======', '>>>>>>>'])).toEqual([]);
  });

  it('resolves one region by choice', () => {
    const [first, second] = findConflicts(text);
    expect(resolveRegion(text, first!, 'ours')).toEqual(['ours 1', 'ours 2']);
    expect(resolveRegion(text, first!, 'theirs')).toEqual(['theirs']);
    expect(resolveRegion(text, first!, 'both')).toEqual(['ours 1', 'ours 2', 'theirs']);
    expect(resolveRegion(text, second!, 'base')).toEqual(['original']);
    expect(resolveRegion(text, second!, 'theirs')).toEqual([]);
  });

  it('resolves every region and keeps CRLF line endings', () => {
    const crlf = text.join('\r\n');
    expect(findConflicts(crlf.split('\n'))).toHaveLength(2);
    expect(resolveAll(crlf, 'theirs')).toBe(['top', 'theirs', 'middle', 'end'].join('\r\n'));
    expect(resolveAll(text.join('\n'), 'ours')).toBe('top\nours 1\nours 2\nmiddle\nmine\nend');
  });
});

describe('matchSpan', () => {
  const plain = { matchCase: false, word: false, regex: false };
  it('spans the query at the reported column', () => {
    expect(matchSpan('  const level = 1', 9, 'level', plain)).toEqual({ start: 8, length: 5 });
    expect(matchSpan('ab', 2, 'bcd', plain)).toEqual({ start: 1, length: 1 });
  });
  it('measures regex matches and survives invalid patterns', () => {
    const regex = { ...plain, regex: true };
    expect(matchSpan('the thunder rolls', 5, 'th(or|und)er', regex)).toEqual({
      start: 4,
      length: 7,
    });
    expect(matchSpan('x(', 1, '(', regex)).toEqual({ start: 0, length: 0 });
  });
});
