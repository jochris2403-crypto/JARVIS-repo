import type { GitSearchMatch } from '@jarvis/shared';

export interface Row {
  line: number;
  text: string;
  hit: boolean;
}

export interface Block {
  match: GitSearchMatch;
  rows: Row[];
  /** Lines left out since the previous block of the file; null for its first block. */
  gap: number | null;
}

/**
 * A file's matches as blocks of lines. Context a neighbouring block already shows is
 * not repeated, so matches close together read as one piece of code, and a divider
 * marks where lines are left out between two blocks.
 */
export function layoutBlocks(matches: readonly GitSearchMatch[]): Block[] {
  const blocks: Block[] = [];
  let lastShown = -Infinity;
  matches.forEach((m, i) => {
    const next = matches[i + 1];
    const before = m.before
      .map((text, j) => ({ line: m.line - m.before.length + j, text, hit: false }))
      .filter((r) => r.line > lastShown);
    // The next match's line is its own block's; the lines before it stay here.
    const after = m.after
      .map((text, j) => ({ line: m.line + 1 + j, text, hit: false }))
      .filter((r) => !next || r.line < next.line);
    const rows = [...before, { line: m.line, text: m.text, hit: true }, ...after];
    const first = rows[0]!.line;
    blocks.push({
      match: m,
      rows,
      gap: i === 0 ? null : Math.max(0, first - lastShown - 1),
    });
    lastShown = Math.max(lastShown, rows[rows.length - 1]!.line);
  });
  return blocks;
}
