/**
 * Git conflict markers in a file:
 *
 *   <<<<<<< HEAD            ← start
 *   our lines
 *   ||||||| base            ← only with merge.conflictStyle=diff3/zdiff3
 *   base lines
 *   =======                 ← middle
 *   their lines
 *   >>>>>>> feature         ← end
 *
 * Line indices are 0-based. Unfinished or stray markers are ignored.
 */
export interface ConflictRegion {
  start: number;
  base: number | null;
  middle: number;
  end: number;
  /** Text after the markers, e.g. "HEAD" and "feature". */
  oursLabel: string;
  theirsLabel: string;
}

export type ConflictChoice = 'ours' | 'theirs' | 'both' | 'base';

const START = /^<{7}(?:[ \t]+(.*?))?\r?$/;
const BASE = /^\|{7}(?:[ \t].*)?\r?$/;
const MIDDLE = /^={7}[ \t]*\r?$/;
const END = /^>{7}(?:[ \t]+(.*?))?\r?$/;

/** Whether a line is any of the four markers. */
export function isMarkerLine(line: string): boolean {
  return START.test(line) || BASE.test(line) || MIDDLE.test(line) || END.test(line);
}

export function findConflicts(lines: readonly string[]): ConflictRegion[] {
  const regions: ConflictRegion[] = [];
  let open: { start: number; label: string; base: number | null; middle: number | null } | null =
    null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    // Cheap pre-check: every marker starts with one of these characters.
    const c = line.charCodeAt(0);
    if (c !== 60 /* < */ && c !== 124 /* | */ && c !== 61 /* = */ && c !== 62 /* > */) continue;
    const start = START.exec(line);
    if (start) {
      open = { start: i, label: start[1] ?? '', base: null, middle: null };
      continue;
    }
    if (!open) continue;
    if (open.middle === null && open.base === null && BASE.test(line)) {
      open.base = i;
    } else if (open.middle === null && MIDDLE.test(line)) {
      open.middle = i;
    } else if (open.middle !== null) {
      const end = END.exec(line);
      if (end) {
        regions.push({
          start: open.start,
          base: open.base,
          middle: open.middle,
          end: i,
          oursLabel: open.label,
          theirsLabel: end[1] ?? '',
        });
        open = null;
      }
    }
  }
  return regions;
}

/** The lines of each side of a region. */
export function regionSides(lines: readonly string[], r: ConflictRegion) {
  return {
    ours: lines.slice(r.start + 1, r.base ?? r.middle),
    base: r.base === null ? null : lines.slice(r.base + 1, r.middle),
    theirs: lines.slice(r.middle + 1, r.end),
  };
}

/** The lines that replace the whole region (markers included) for a choice. */
export function resolveRegion(
  lines: readonly string[],
  region: ConflictRegion,
  choice: ConflictChoice,
): string[] {
  const sides = regionSides(lines, region);
  switch (choice) {
    case 'ours':
      return sides.ours;
    case 'theirs':
      return sides.theirs;
    case 'both':
      return [...sides.ours, ...sides.theirs];
    case 'base':
      return sides.base ?? [];
  }
}

/** Resolves every region of a text the same way (e.g. "accept all incoming"). */
export function resolveAll(text: string, choice: ConflictChoice): string {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  const regions = findConflicts(lines);
  if (!regions.length) return text;
  const out: string[] = [];
  let next = 0;
  for (const r of regions) {
    out.push(...lines.slice(next, r.start), ...resolveRegion(lines, r, choice));
    next = r.end + 1;
  }
  out.push(...lines.slice(next));
  return out.join(eol);
}
