/**
 * Line diffs for the git gutter, local history and Compare. Myers' O(ND) algorithm
 * on lines; identical lines at both ends are trimmed first so a small edit in a big
 * file stays cheap.
 */

/** One changed region: lines [oldFrom, oldTo) of the old text became [newFrom, newTo) of the new (0-based). */
export interface LineChange {
  kind: 'add' | 'delete' | 'modify';
  oldFrom: number;
  oldTo: number;
  newFrom: number;
  newTo: number;
}

/** Beyond this many edits the diff gives up and reports one big change. */
const MAX_EDITS = 4000;

export function splitLines(text: string): string[] {
  const lines = text.split(/\r\n|\n/);
  // A final newline ends the last line; it does not start an empty one.
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

export function diffLines(a: readonly string[], b: readonly string[]): LineChange[] {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const n = endA - start;
  const m = endB - start;
  if (n === 0 && m === 0) return [];
  if (n === 0) return [change(start, start, start, endB)];
  if (m === 0) return [change(start, endA, start, start)];

  // Myers: furthest-reaching paths per diagonal, with a trace to rebuild the edits.
  const max = n + m;
  const offset = max;
  const v = new Int32Array(2 * max + 2);
  const trace: Int32Array[] = [];
  let found = false;
  for (let d = 0; d <= max && d <= MAX_EDITS; d++) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      let x =
        k === -d || (k !== d && v[offset + k - 1]! < v[offset + k + 1]!)
          ? v[offset + k + 1]!
          : v[offset + k - 1]! + 1;
      let y = x - k;
      while (x < n && y < m && a[start + x] === b[start + y]) {
        x++;
        y++;
      }
      v[offset + k] = x;
      if (x >= n && y >= m) {
        found = true;
        break;
      }
    }
    if (found) break;
  }
  if (!found) return [change(start, endA, start, endB)];

  // Walk back through the trace, collecting matched (equal) line pairs.
  const equal: [number, number][] = [];
  let x = n;
  let y = m;
  for (let d = trace.length - 1; d >= 0 && (x > 0 || y > 0); d--) {
    const vd = trace[d]!;
    const k = x - y;
    const prevK =
      k === -d || (k !== d && vd[offset + k - 1]! < vd[offset + k + 1]!) ? k + 1 : k - 1;
    const prevX = d === 0 ? 0 : vd[offset + prevK]!;
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) {
      equal.push([x - 1, y - 1]);
      x--;
      y--;
    }
    if (d > 0) {
      x = prevX;
      y = prevY;
    }
  }
  equal.reverse();

  const changes: LineChange[] = [];
  let ai = 0;
  let bi = 0;
  for (const [ea, eb] of [...equal, [n, m] as [number, number]]) {
    if (ea > ai || eb > bi) changes.push(change(start + ai, start + ea, start + bi, start + eb));
    ai = ea + 1;
    bi = eb + 1;
  }
  return changes;
}

function change(oldFrom: number, oldTo: number, newFrom: number, newTo: number): LineChange {
  const kind = oldFrom === oldTo ? 'add' : newFrom === newTo ? 'delete' : 'modify';
  return { kind, oldFrom, oldTo, newFrom, newTo };
}

/** A row of a unified diff for display. Line numbers are 1-based; null on the side without the line. */
export interface DiffRow {
  kind: 'context' | 'add' | 'delete' | 'gap';
  oldLine: number | null;
  newLine: number | null;
  text: string;
}

/** A unified diff with `context` unchanged lines around each change; skipped stretches become one `gap` row. */
export function unifiedRows(
  a: readonly string[],
  b: readonly string[],
  changes: readonly LineChange[],
  context = 3,
): DiffRow[] {
  const rows: DiffRow[] = [];
  let ai = 0;
  let bi = 0;
  const pushContext = (from: number, to: number, isFirst: boolean, isLast: boolean) => {
    // Unchanged lines a[from..to) (and the matching b lines).
    const len = to - from;
    const keepHead = isFirst ? 0 : context;
    const keepTail = isLast ? 0 : context;
    if (len <= keepHead + keepTail) {
      for (let i = 0; i < len; i++) addContext(i);
      return;
    }
    for (let i = 0; i < keepHead; i++) addContext(i);
    rows.push({ kind: 'gap', oldLine: null, newLine: null, text: `${len - keepHead - keepTail}` });
    for (let i = len - keepTail; i < len; i++) addContext(i);
    function addContext(i: number) {
      const offsetB = bi - ai;
      rows.push({
        kind: 'context',
        oldLine: from + i + 1,
        newLine: from + i + offsetB + 1,
        text: a[from + i] ?? '',
      });
    }
  };
  changes.forEach((c, index) => {
    pushContext(ai, c.oldFrom, index === 0, false);
    for (let i = c.oldFrom; i < c.oldTo; i++)
      rows.push({ kind: 'delete', oldLine: i + 1, newLine: null, text: a[i] ?? '' });
    for (let i = c.newFrom; i < c.newTo; i++)
      rows.push({ kind: 'add', oldLine: null, newLine: i + 1, text: b[i] ?? '' });
    ai = c.oldTo;
    bi = c.newTo;
  });
  if (changes.length) pushContext(ai, a.length, false, true);
  return rows;
}
