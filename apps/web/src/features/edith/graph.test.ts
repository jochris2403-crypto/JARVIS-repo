import type { GitCommit } from '@jarvis/shared';
import { describe, expect, it } from 'vitest';
import { layoutGraph } from './graph';

const commit = (hash: string, ...parents: string[]): GitCommit => ({
  hash,
  parents,
  authorName: 'Tony Stark',
  authorEmail: 'tony@stark.test',
  authorDate: '2026-01-01T00:00:00Z',
  committerName: 'Tony Stark',
  committerDate: '2026-01-01T00:00:00Z',
  subject: hash,
  body: '',
  refs: [],
});

describe('layoutGraph', () => {
  it('keeps linear history in one lane, with no line above the tip', () => {
    const rows = layoutGraph([commit('c', 'b'), commit('b', 'a'), commit('a')]);
    expect(rows.map((r) => r.column)).toEqual([0, 0, 0]);
    expect(rows[0]!.through).toEqual([]);
    expect(rows[1]!.through).toEqual([{ from: 0, to: 0 }]);
    expect(rows[2]!.toParents).toEqual([]);
  });

  it('opens a second lane for a side branch and joins it at the fork point', () => {
    // feature (f2 -> f1) and main (m1) both grew from base.
    const rows = layoutGraph([
      commit('f2', 'f1'),
      commit('m1', 'base'),
      commit('f1', 'base'),
      commit('base'),
    ]);
    expect(rows.map((r) => r.column)).toEqual([0, 1, 0, 1]);
    // The main tip starts its own lane: nothing enters it from above.
    expect(rows[1]!.through).toEqual([{ from: 0, to: 0 }]);
    // f1's parent is already awaited in lane 1, so it joins that lane and lane 0 ends.
    expect(rows[2]!.toParents).toEqual([1]);
    expect(rows[3]!.through).toEqual([{ from: 1, to: 1 }]);
  });

  it('draws a merge commit with a line to each parent', () => {
    const rows = layoutGraph([
      commit('m', 'a', 'b'),
      commit('b', 'base'),
      commit('a', 'base'),
      commit('base'),
    ]);
    expect(rows[0]!.toParents).toEqual([0, 1]);
    expect(rows[1]!.column).toBe(1);
    expect(rows[2]!.column).toBe(0);
  });
});
