import type { GitDiffFile, GitDiffHunk } from '@jarvis/shared';
import { describe, expect, it } from 'vitest';
import { buildHunkPatch, pairLines } from './model';

const hunk: GitDiffHunk = {
  header: '@@ -1,3 +1,3 @@',
  oldStart: 1,
  oldLines: 3,
  newStart: 1,
  newLines: 3,
  lines: [
    { type: 'context', content: 'mark = 3', oldNumber: 1, newNumber: 1 },
    { type: 'del', content: 'color = red', oldNumber: 2, newNumber: null },
    { type: 'add', content: 'color = red and gold', oldNumber: null, newNumber: 2 },
    { type: 'add', content: 'arc = yes', oldNumber: null, newNumber: 3 },
    { type: 'context', content: 'weapons = repulsors', oldNumber: 3, newNumber: 4 },
  ],
};
const file: GitDiffFile = {
  oldPath: 'suit.txt',
  newPath: 'suit.txt',
  status: 'modified',
  binary: false,
  headerLines: ['diff --git a/suit.txt b/suit.txt', '--- a/suit.txt', '+++ b/suit.txt'],
  hunks: [hunk],
  additions: 2,
  deletions: 1,
};

const body = (patch: string) => patch.split('\n').slice(3).join('\n');

describe('buildHunkPatch', () => {
  it('rebuilds the whole hunk', () => {
    expect(body(buildHunkPatch(file, hunk))).toBe(
      '@@ -1,3 +1,4 @@\n mark = 3\n-color = red\n+color = red and gold\n+arc = yes\n weapons = repulsors\n',
    );
  });

  it('stages only the picked lines: unpicked deletions become context, unpicked additions vanish', () => {
    expect(body(buildHunkPatch(file, hunk, new Set([3])))).toBe(
      '@@ -1,3 +1,4 @@\n mark = 3\n color = red\n+arc = yes\n weapons = repulsors\n',
    );
  });

  it('unstages picked lines in reverse: unpicked additions stay as context', () => {
    expect(body(buildHunkPatch(file, hunk, new Set([3]), true))).toBe(
      '@@ -1,3 +1,4 @@\n mark = 3\n+color = red and gold\n+arc = yes\n weapons = repulsors\n'.replace(
        '+color = red and gold',
        ' color = red and gold',
      ),
    );
  });
});

describe('pairLines', () => {
  it('puts deletions beside the additions that replace them, context on both sides', () => {
    expect(pairLines(hunk.lines)).toEqual([
      { kind: 'pair', left: 0, right: 0 },
      { kind: 'pair', left: 1, right: 2 },
      { kind: 'pair', left: null, right: 3 },
      { kind: 'pair', left: 4, right: 4 },
    ]);
  });
});
