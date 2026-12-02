/** A file reference found in terminal output, e.g. `src/app.ts:12:5` or `(Main.java:42)`. */
export interface FileLink {
  /** Character offsets in the line, end exclusive. */
  start: number;
  end: number;
  /** Path relative to the repository. */
  path: string;
  line?: number;
  column?: number;
}

/*
 * A path with an extension, optionally followed by a position:
 *   file.ts:12  file.ts:12:5  file.ts(12,5)  file.ts line 12  Main.java:42)
 */
const CANDIDATE =
  /(?:[A-Za-z]:)?(?:\.{1,2}[\\/]|[\\/])?[\w@~+-][\w.@~+-]*(?:[\\/][\w.@~+-]+)*\.[A-Za-z][\w]{0,9}(?:(?::(\d+)(?::(\d+))?)|(?:\((\d+)(?:,\s*(\d+))?\))|(?:,? line (\d+)))?/g;

/** Looks a candidate path up among the repository's files. */
export function createResolver(files: readonly string[], root: string | null) {
  const exact = new Set(files);
  const byName = new Map<string, string[]>();
  for (const file of files) {
    const name = file.slice(file.lastIndexOf('/') + 1);
    const list = byName.get(name);
    if (list) list.push(file);
    else byName.set(name, [file]);
  }
  const rootPrefix = root ? root.replace(/[\\/]+$/, '') + '/' : null;
  return (raw: string): string | null => {
    let candidate = raw.replace(/\\/g, '/');
    if (rootPrefix && candidate.startsWith(rootPrefix))
      candidate = candidate.slice(rootPrefix.length);
    candidate = candidate.replace(/^(\.\/)+/, '');
    if (exact.has(candidate)) return candidate;
    if (candidate.startsWith('/') || candidate.startsWith('../')) return null;
    const name = candidate.slice(candidate.lastIndexOf('/') + 1);
    const sameName = byName.get(name) ?? [];
    // `Main.java` alone, or a path relative to a sub-folder: accept a single match.
    const matches = candidate.includes('/')
      ? sameName.filter((f) => f.endsWith('/' + candidate))
      : sameName;
    return matches.length === 1 ? matches[0]! : null;
  };
}

/** File references in one line of output that exist in the repository. */
export function findFileLinks(
  text: string,
  resolve: (candidate: string) => string | null,
): FileLink[] {
  const links: FileLink[] = [];
  CANDIDATE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = CANDIDATE.exec(text))) {
    const full = m[0];
    // The path ends where the position suffix starts.
    const suffix = full.search(/(?::\d|\(\d|,? line \d)/);
    const rawPath = suffix > 0 ? full.slice(0, suffix) : full;
    // Plain domain-ish words (example.com) and version numbers are not files.
    if (/^\d+(\.\d+)+$/.test(rawPath)) continue;
    const path = resolve(rawPath);
    if (!path) continue;
    const lineText = m[1] ?? m[3] ?? m[5];
    const colText = m[2] ?? m[4];
    links.push({
      start: m.index,
      end: m.index + full.length,
      path,
      ...(lineText ? { line: Number(lineText) } : {}),
      ...(colText ? { column: Number(colText) } : {}),
    });
  }
  return links;
}

/** Quotes a path for a POSIX shell when it needs it. */
export function shellQuote(path: string): string {
  return /^[\w@%+=:,./-]+$/.test(path) ? path : `'${path.replace(/'/g, `'\\''`)}'`;
}
