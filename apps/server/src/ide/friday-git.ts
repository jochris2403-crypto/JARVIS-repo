import type { FridayBlameLine } from '@jarvis/shared';

/**
 * Parses `git blame --porcelain`: each line starts with a header
 * `<sha> <orig-line> <final-line> [<group-size>]`, followed by commit fields the
 * first time a commit appears (author, author-time, summary…), then the line itself
 * prefixed by a tab. Commit fields are remembered and reused for later lines.
 */
export function parseBlamePorcelain(output: string): FridayBlameLine[] {
  const commits = new Map<string, { author: string; time: number; summary: string }>();
  const lines: FridayBlameLine[] = [];
  let current: string | null = null;
  let fields: { author: string; time: number; summary: string } | null = null;
  for (const raw of output.split('\n')) {
    if (raw.startsWith('\t')) {
      if (current) {
        const info = commits.get(current) ?? fields ?? { author: '', time: 0, summary: '' };
        const uncommitted = /^0+$/.test(current);
        lines.push({
          hash: uncommitted ? null : current,
          author: uncommitted ? 'You' : info.author,
          time: info.time,
          summary: uncommitted ? 'Not committed yet' : info.summary,
        });
      }
      current = null;
      fields = null;
      continue;
    }
    const header = /^([0-9a-f]{40,64}) \d+ \d+/.exec(raw);
    if (header) {
      current = header[1]!;
      fields = commits.get(current) ?? null;
      if (!fields) {
        fields = { author: '', time: 0, summary: '' };
        commits.set(current, fields);
      }
      continue;
    }
    if (!fields) continue;
    const space = raw.indexOf(' ');
    const key = space < 0 ? raw : raw.slice(0, space);
    const value = space < 0 ? '' : raw.slice(space + 1);
    if (key === 'author') fields.author = value;
    else if (key === 'author-time') fields.time = Number(value) || 0;
    else if (key === 'summary') fields.summary = value;
  }
  return lines;
}
