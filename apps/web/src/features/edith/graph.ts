import type { GitCommit } from '@jarvis/shared';

export interface GraphRow {
  /** Lane of this commit's dot. */
  column: number;
  /** Lanes (by index) that carry a line into the top of this row, and where each goes. */
  through: { from: number; to: number }[];
  /** Lines from this commit's dot down to its parents' lanes. */
  toParents: number[];
  /** Widest lane index used by this row, for sizing. */
  width: number;
}

/**
 * Lays out a commit graph (newest first). Each lane holds the hash of the
 * commit it is waiting for; a commit takes the lane that waits for it (merging
 * any others that do), then hands the lane to its first parent and opens
 * lanes for further parents.
 */
export function layoutGraph(commits: readonly GitCommit[]): GraphRow[] {
  const lanes: (string | null)[] = [];
  const rows: GraphRow[] = [];
  for (const commit of commits) {
    let column = lanes.indexOf(commit.hash);
    // A branch tip nobody waits for starts its lane here: no line comes in from above.
    const fresh = column < 0;
    if (fresh) {
      column = lanes.indexOf(null);
      if (column < 0) column = lanes.length;
      lanes[column] = commit.hash;
    }
    const entering = [...lanes];
    const through: GraphRow['through'] = [];
    entering.forEach((hash, j) => {
      if (hash === null || (fresh && j === column)) return;
      if (hash === commit.hash) through.push({ from: j, to: column });
      else through.push({ from: j, to: j });
    });
    // Every lane that waited for this commit ends here.
    for (let j = 0; j < lanes.length; j++) if (lanes[j] === commit.hash) lanes[j] = null;

    const toParents: number[] = [];
    commit.parents.forEach((parent, i) => {
      const existing = lanes.indexOf(parent);
      if (existing >= 0) {
        toParents.push(existing);
        return;
      }
      let slot: number;
      if (i === 0) slot = column;
      else {
        slot = lanes.indexOf(null);
        if (slot < 0 || slot === column) {
          const after = lanes.findIndex((h, k) => h === null && k !== column);
          slot = after >= 0 ? after : Math.max(lanes.length, column + 1);
        }
      }
      lanes[slot] = parent;
      toParents.push(slot);
    });
    while (lanes.length && lanes[lanes.length - 1] === null) lanes.pop();
    const width = Math.max(column, ...through.map((t) => Math.max(t.from, t.to)), ...toParents, 0);
    rows.push({ column, through, toParents, width });
  }
  return rows;
}

export const LANE_COLORS = [
  'var(--accent)',
  'var(--success)',
  'var(--warning)',
  'var(--danger)',
  '#a78bfa',
  '#f472b6',
  '#38bdf8',
  '#facc15',
];

export const laneColor = (lane: number) => LANE_COLORS[lane % LANE_COLORS.length]!;
