import type { Cell, DatabaseSchema, QueryResult, QuerySpec } from '@jarvis/shared';

/** Polling intervals offered by Live mode. */
export const LIVE_INTERVALS_MS = [1000, 2000, 5000, 10_000, 30_000] as const;
export const DEFAULT_LIVE_INTERVAL_MS = 2000;

/** What changed between two runs of the same query, in terms of the newer result. */
export interface ResultChanges {
  /** `row:column` of cells whose value changed (row index in the new result). */
  cells: ReadonlySet<string>;
  /** Rows in the new result that were not in the old one. */
  added: ReadonlySet<number>;
  /** Rows of the old result that are gone. */
  removed: number;
  /** How rows were matched: by the main table's primary key, or by position. */
  matchedBy: 'key' | 'position';
}

/**
 * Columns of the result that hold the FROM table's primary key, when all of them are
 * present in a single-table query. Rows can then be matched across runs even
 * if they moved, were inserted before or deleted. Otherwise null: match by position.
 */
export function keyColumns(
  result: QueryResult,
  spec: QuerySpec,
  schema: DatabaseSchema,
): number[] | null {
  // With joins (one main row → several result rows) or grouping, the key is not unique.
  if (spec.distinct || spec.groupBy.length > 0 || spec.joins.length > 0) return null;
  // UNION mixes rows of other queries; a WITH query has no primary key of its own.
  if (spec.union?.length || spec.with?.some((cte) => cte.name === spec.from.table)) return null;
  const table = schema.tables.find((t) => t.name === spec.from.table);
  if (!table || table.primaryKey.length === 0) return null;
  const indexes: number[] = [];
  for (const name of table.primaryKey) {
    const index = result.columns.findIndex(
      (c) => c.name === name && (c.table === spec.from.alias || c.table === null),
    );
    if (index === -1) return null;
    indexes.push(index);
  }
  return indexes;
}

const cellKey = (cell: Cell) =>
  cell !== null && typeof cell === 'object' ? JSON.stringify(cell) : cell;
const same = (a: Cell | undefined, b: Cell | undefined) =>
  cellKey(a ?? null) === cellKey(b ?? null);

/** Compares two results of the same query. */
export function diffResults(
  previous: QueryResult,
  next: QueryResult,
  keys: number[] | null,
): ResultChanges {
  const cells = new Set<string>();
  const added = new Set<number>();

  if (keys) {
    const id = (row: Cell[]) => JSON.stringify(keys.map((k) => cellKey(row[k] ?? null)));
    const before = new Map(previous.rows.map((row) => [id(row), row]));
    let kept = 0;
    next.rows.forEach((row, r) => {
      const old = before.get(id(row));
      if (!old) {
        added.add(r);
        return;
      }
      kept++;
      row.forEach((cell, c) => {
        if (!same(cell, old[c])) cells.add(`${r}:${c}`);
      });
    });
    return { cells, added, removed: previous.rows.length - kept, matchedBy: 'key' };
  }

  next.rows.forEach((row, r) => {
    const old = previous.rows[r];
    if (!old) {
      added.add(r);
      return;
    }
    row.forEach((cell, c) => {
      if (!same(cell, old[c])) cells.add(`${r}:${c}`);
    });
  });
  return {
    cells,
    added,
    removed: Math.max(0, previous.rows.length - next.rows.length),
    matchedBy: 'position',
  };
}

export const changeCount = (changes: ResultChanges | null) =>
  changes ? changes.cells.size + changes.added.size + changes.removed : 0;
