import {
  ROW_CHANGE_MAX_KEYS,
  type RowChangesApplyResult,
  type RowChange,
  type RowKey,
  type WriteValue,
} from '@jarvis/shared';
import { create } from 'zustand';
import { newId } from '@/features/query/model';

/*
 * Changes staged in the Data Explorer, per table, until they are reviewed and applied in
 * one transaction. They live in memory only (not persisted): reloading the page drops them.
 */

/** A row the user picked: its grid id and identifying key. */
export interface RowRef {
  rowId: string;
  key: RowKey;
}

export type PendingChange =
  | { id: string; kind: 'insert'; values: Record<string, WriteValue> }
  | {
      id: string;
      kind: 'update';
      rowIds: string[];
      keys: RowKey[];
      values: Record<string, WriteValue>;
    }
  | { id: string; kind: 'delete'; rowIds: string[]; keys: RowKey[] };

interface PendingState {
  byTable: Record<string, PendingChange[]>;
  /** Stage a new row. */
  insert: (table: string, values: Record<string, WriteValue>) => void;
  /** Replace an insert's values. */
  updateInsert: (table: string, changeId: string, values: Record<string, WriteValue>) => void;
  /**
   * Set values on one row, merged into that row's pending edit. `replace` swaps the whole
   * edit (the form passes every changed field); otherwise the values are added to it.
   */
  editRow: (
    table: string,
    row: RowRef,
    values: Record<string, WriteValue>,
    options?: { replace?: boolean },
  ) => void;
  /** Undo one column of a row's pending edit. */
  revertCell: (table: string, rowId: string, column: string) => void;
  /** Stage deletes; pending edits of those rows are dropped. */
  deleteRows: (table: string, rows: RowRef[]) => void;
  /** Stage "set column(s) to value" on many rows. */
  bulkSet: (table: string, rows: RowRef[], values: Record<string, WriteValue>) => void;
  remove: (table: string, changeId: string) => void;
  clear: (table: string) => void;
}

const chunks = <T>(items: T[], size: number): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
};

const isRowEdit = (c: PendingChange, rowId: string) =>
  c.kind === 'update' && c.rowIds.length === 1 && c.rowIds[0] === rowId;

export const usePendingStore = create<PendingState>()((set) => {
  const change = (table: string, fn: (list: PendingChange[]) => PendingChange[]) =>
    set((s) => {
      const next = fn(s.byTable[table] ?? []);
      const { [table]: _old, ...rest } = s.byTable;
      return { byTable: next.length > 0 ? { ...rest, [table]: next } : rest };
    });

  return {
    byTable: {},
    insert: (table, values) =>
      change(table, (list) => [...list, { id: newId('c'), kind: 'insert', values }]),
    updateInsert: (table, changeId, values) =>
      change(table, (list) =>
        list.map((c) => (c.id === changeId && c.kind === 'insert' ? { ...c, values } : c)),
      ),
    editRow: (table, row, values, options = {}) =>
      change(table, (list) => {
        const existing = list.find((c) => isRowEdit(c, row.rowId));
        if (existing && existing.kind === 'update') {
          const merged = options.replace ? values : { ...existing.values, ...values };
          if (Object.keys(merged).length === 0) return list.filter((c) => c !== existing);
          return list.map((c) => (c === existing ? { ...existing, values: merged } : c));
        }
        if (Object.keys(values).length === 0) return list;
        return [
          ...list,
          { id: newId('c'), kind: 'update', rowIds: [row.rowId], keys: [row.key], values },
        ];
      }),
    revertCell: (table, rowId, column) =>
      change(table, (list) =>
        list.flatMap((c) => {
          if (!isRowEdit(c, rowId) || c.kind !== 'update') return [c];
          const { [column]: _gone, ...values } = c.values;
          return Object.keys(values).length > 0 ? [{ ...c, values }] : [];
        }),
      ),
    deleteRows: (table, rows) =>
      change(table, (list) => {
        const ids = new Set(rows.map((r) => r.rowId));
        const kept = list.filter(
          (c) => !(c.kind === 'update' && c.rowIds.length === 1 && ids.has(c.rowIds[0]!)),
        );
        // Rows already staged for deletion are not deleted twice.
        const already = new Set(kept.flatMap((c) => (c.kind === 'delete' ? c.rowIds : [])));
        const fresh = rows.filter((r) => !already.has(r.rowId));
        return [
          ...kept,
          ...chunks(fresh, ROW_CHANGE_MAX_KEYS).map((part): PendingChange => ({
            id: newId('c'),
            kind: 'delete',
            rowIds: part.map((r) => r.rowId),
            keys: part.map((r) => r.key),
          })),
        ];
      }),
    bulkSet: (table, rows, values) =>
      change(table, (list) => [
        ...list,
        ...chunks(rows, ROW_CHANGE_MAX_KEYS).map((part): PendingChange => ({
          id: newId('c'),
          kind: 'update',
          rowIds: part.map((r) => r.rowId),
          keys: part.map((r) => r.key),
          values,
        })),
      ]),
    remove: (table, changeId) => change(table, (list) => list.filter((c) => c.id !== changeId)),
    clear: (table) => change(table, () => []),
  };
});

/** The request form of staged changes. */
export function toRequest(changes: PendingChange[]): RowChange[] {
  return changes.map((c) =>
    c.kind === 'insert'
      ? { kind: 'insert', id: c.id, values: c.values }
      : c.kind === 'update'
        ? { kind: 'update', id: c.id, keys: c.keys, values: c.values }
        : { kind: 'delete', id: c.id, keys: c.keys },
  );
}

/** What is pending for each row on screen: new values by column, or deletion. */
export interface RowOverlay {
  values: Record<string, WriteValue>;
  deleted: boolean;
}

export function overlayByRow(changes: PendingChange[]): Map<string, RowOverlay> {
  const map = new Map<string, RowOverlay>();
  const get = (rowId: string) => {
    let entry = map.get(rowId);
    if (!entry) map.set(rowId, (entry = { values: {}, deleted: false }));
    return entry;
  };
  for (const c of changes) {
    if (c.kind === 'insert') continue;
    for (const rowId of c.rowIds) {
      const entry = get(rowId);
      if (c.kind === 'delete') entry.deleted = true;
      else Object.assign(entry.values, c.values);
    }
  }
  return map;
}

/** "1 row to insert · 5 rows to update". */
export function summarise(changes: PendingChange[]): string {
  const rows = (kind: PendingChange['kind']) =>
    changes
      .filter((c) => c.kind === kind)
      .reduce((n, c) => n + (c.kind === 'insert' ? 1 : c.rowIds.length), 0);
  const parts = [
    [rows('insert'), 'to insert'],
    [rows('update'), 'to update'],
    [rows('delete'), 'to delete'],
  ] as const;
  return parts
    .filter(([n]) => n > 0)
    .map(([n, what]) => `${n} row${n === 1 ? '' : 's'} ${what}`)
    .join(' · ');
}

export function resetPendingStore(): void {
  usePendingStore.setState({ byTable: {} });
}

/** "2 rows inserted · 1 row updated". */
export function describeResult(result: RowChangesApplyResult): string {
  const rows = (n: number) => `${n.toLocaleString()} row${n === 1 ? '' : 's'}`;
  const total = (kind: 'insert' | 'update' | 'delete') =>
    result.results.filter((r) => r.kind === kind).reduce((n, r) => n + r.affectedRows, 0);
  const parts: string[] = [];
  const inserted = total('insert');
  const updated = total('update');
  const deleted = total('delete');
  if (inserted) parts.push(`${rows(inserted)} inserted`);
  if (updated) parts.push(`${rows(updated)} updated`);
  if (deleted) parts.push(`${rows(deleted)} deleted`);
  return parts.length > 0 ? parts.join(' · ') : 'No rows were affected';
}
