/**
 * Fuzzy file matching for quick open. Characters of the query must appear in
 * order; matches at the start of a word or path segment, in the file name, and
 * in unbroken runs score higher; shorter paths win ties.
 */

export interface FuzzyMatch {
  score: number;
  /** Indices into the target that matched, for highlighting. */
  positions: number[];
}

const SEPARATORS = new Set(['/', '\\', '_', '-', '.', ' ']);

function isBoundary(target: string, i: number): boolean {
  if (i === 0) return true;
  const prev = target[i - 1]!;
  if (SEPARATORS.has(prev)) return true;
  const ch = target[i]!;
  // camelCase hump: lower followed by upper.
  return prev === prev.toLowerCase() && ch !== ch.toLowerCase();
}

/** Picks, for each query character, the best position after the previous one (boundary > anything). */
function matchFrom(q: string, target: string, lower: string, start: number): number[] | null {
  const positions: number[] = [];
  let from = start;
  for (let k = 0; k < q.length; k++) {
    const ch = q[k]!;
    let first = -1;
    let boundary = -1;
    for (let i = from; i < lower.length; i++) {
      if (lower[i] !== ch) continue;
      if (first < 0) first = i;
      // Stay adjacent when the previous character matched just before.
      if (positions.length && i === positions[positions.length - 1]! + 1) {
        boundary = i;
        break;
      }
      if (isBoundary(target, i)) {
        boundary = i;
        break;
      }
    }
    const pick = boundary >= 0 ? boundary : first;
    if (pick < 0) return null;
    positions.push(pick);
    from = pick + 1;
  }
  return positions;
}

export function fuzzyMatch(query: string, target: string): FuzzyMatch | null {
  const q = query.replace(/\s+/g, '').toLowerCase();
  if (!q) return { score: 0, positions: [] };
  const lower = target.toLowerCase();
  const nameStart = Math.max(lower.lastIndexOf('/'), lower.lastIndexOf('\\')) + 1;

  // Prefer a match inside the file name when the query has no path separator.
  let positions: number[] | null = null;
  if (!q.includes('/')) positions = matchFrom(q, target, lower, nameStart);
  positions ??= matchFrom(q, target, lower, 0);
  if (!positions) return null;

  let score = 0;
  positions.forEach((p, k) => {
    score += 1;
    if (isBoundary(target, p)) score += 8;
    if (k > 0 && p === positions![k - 1]! + 1) score += 6;
    if (p >= nameStart) score += 4;
    if (target[p] === query.replace(/\s+/g, '')[k]) score += 0.5; // exact case
  });
  const name = lower.slice(nameStart);
  if (name.startsWith(q)) score += 20;
  if (name === q || name.replace(/\.[^.]*$/, '') === q) score += 40;
  score -= (positions[positions.length - 1]! - positions[0]!) * 0.15;
  score -= target.length * 0.02;
  return { score, positions };
}

export interface RankedFile extends FuzzyMatch {
  path: string;
}

/** The best `limit` matches, best first. */
export function rankFiles(files: readonly string[], query: string, limit = 60): RankedFile[] {
  const out: RankedFile[] = [];
  for (const path of files) {
    const m = fuzzyMatch(query, path);
    if (m) out.push({ path, ...m });
  }
  out.sort(
    (a, b) => b.score - a.score || a.path.length - b.path.length || a.path.localeCompare(b.path),
  );
  return out.slice(0, limit);
}

/** Splits "src/app.ts:42:7" into the query and an optional line and column. */
export function parseLocation(input: string): { query: string; line?: number; column?: number } {
  const m = /^(.*?):(\d+)(?::(\d+))?\s*$/.exec(input);
  if (!m) return { query: input };
  return {
    query: m[1]!,
    line: Number(m[2]),
    column: m[3] ? Number(m[3]) : undefined,
  };
}
