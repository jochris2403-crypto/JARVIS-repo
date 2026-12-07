import type { GitSearchMatch } from '@jarvis/shared';
import { describe, expect, it } from 'vitest';
import { layoutBlocks } from './search-blocks';

/** A match on `line` of a file whose line n reads `Ln`, with `ctx` lines around it. */
const hit = (line: number, ctx = 2, column = 1): GitSearchMatch =>
  ({
    path: 'a.ts',
    line,
    column,
    text: `L${line}`,
    before: Array.from({ length: Math.min(ctx, line - 1) }, (_, i) => `L${line - ctx + i}`),
    after: Array.from({ length: ctx }, (_, i) => `L${line + 1 + i}`),
  }) as GitSearchMatch;

const lines = (b: ReturnType<typeof layoutBlocks>[number]) =>
  b.rows.map((r) => (r.hit ? `*${r.line}` : `${r.line}`));

describe('search result blocks', () => {
  it('shares context between nearby matches instead of repeating it', () => {
    const blocks = layoutBlocks([hit(10), hit(12)]);
    expect(blocks.map(lines)).toEqual([
      ['8', '9', '*10', '11'],
      ['*12', '13', '14'],
    ]);
    expect(blocks.map((b) => b.gap)).toEqual([null, 0]);
  });

  it('counts the lines left out between distant matches', () => {
    const blocks = layoutBlocks([hit(10), hit(30)]);
    expect(blocks[1]!.gap).toBe(30 - 2 - 12 - 1);
  });

  it('keeps two matches on one line as two blocks without repeated context', () => {
    const blocks = layoutBlocks([hit(5, 2, 1), hit(5, 2, 8)]);
    expect(blocks.map(lines)).toEqual([
      ['3', '4', '*5'],
      ['*5', '6', '7'],
    ]);
  });

  it('marks gaps between single lines when context is off', () => {
    const blocks = layoutBlocks([hit(3, 0), hit(4, 0), hit(9, 0)]);
    expect(blocks.map((b) => b.gap)).toEqual([null, 0, 4]);
  });
});
