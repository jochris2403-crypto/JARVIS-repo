import { describe, expect, it } from 'vitest';
import { diffLines, splitLines, unifiedRows } from './line-diff';

const L = (s: string) => splitLines(s);

describe('diffLines', () => {
  it('finds nothing in equal texts', () => {
    expect(diffLines(L('a\nb\n'), L('a\nb\n'))).toEqual([]);
  });

  it('classifies added, deleted and modified regions', () => {
    const changes = diffLines(L('a\nb\nc\nd\ne'), L('a\nX\nc\ne\nf\ng'));
    expect(changes).toEqual([
      { kind: 'modify', oldFrom: 1, oldTo: 2, newFrom: 1, newTo: 2 },
      { kind: 'delete', oldFrom: 3, oldTo: 4, newFrom: 3, newTo: 3 },
      { kind: 'add', oldFrom: 5, oldTo: 5, newFrom: 4, newTo: 6 },
    ]);
  });

  it('handles insertions at the start and an empty old text', () => {
    expect(diffLines(L('b\nc'), L('a\nb\nc'))).toEqual([
      { kind: 'add', oldFrom: 0, oldTo: 0, newFrom: 0, newTo: 1 },
    ]);
    expect(diffLines([], ['x'])).toEqual([
      { kind: 'add', oldFrom: 0, oldTo: 0, newFrom: 0, newTo: 1 },
    ]);
  });

  it('keeps a big file with one change cheap and exact', () => {
    const a = Array.from({ length: 50_000 }, (_, i) => `line ${i}`);
    const b = [...a];
    b[25_000] = 'changed';
    expect(diffLines(a, b)).toEqual([
      { kind: 'modify', oldFrom: 25_000, oldTo: 25_001, newFrom: 25_000, newTo: 25_001 },
    ]);
  });
});

describe('unifiedRows', () => {
  it('shows context around changes and folds the rest into a gap', () => {
    const a = L('1\n2\n3\n4\n5\n6\n7\n8\n9\n10');
    const b = L('1\n2\n3\n4\n5\nsix\n7\n8\n9\n10');
    const rows = unifiedRows(a, b, diffLines(a, b), 1);
    expect(rows.map((r) => `${r.kind}:${r.text}`)).toEqual([
      'gap:4',
      'context:5',
      'delete:6',
      'add:six',
      'context:7',
      'gap:3',
    ]);
    expect(rows[3]).toMatchObject({ newLine: 6, oldLine: null });
  });
});
