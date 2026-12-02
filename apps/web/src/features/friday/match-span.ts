export interface SearchOptions {
  matchCase: boolean;
  word: boolean;
  regex: boolean;
}

/** Where the match sits on its line, so it can be highlighted and selected. */
export function matchSpan(
  text: string,
  column: number,
  query: string,
  opts: SearchOptions,
): { start: number; length: number } {
  const start = Math.max(0, column - 1);
  if (opts.regex) {
    try {
      const re = new RegExp(query, opts.matchCase ? 'g' : 'gi');
      re.lastIndex = start;
      const m = re.exec(text);
      if (m && m.index === start) return { start, length: m[0].length };
    } catch {
      // git's extended regex and JavaScript's differ; fall back to no length.
    }
    return { start, length: 0 };
  }
  return { start, length: Math.min(query.length, text.length - start) };
}
