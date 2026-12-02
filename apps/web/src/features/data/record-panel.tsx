import type { Cell, DatabaseSchema, QueryResult, TableInfo } from '@jarvis/shared';
import {
  ArrowDownLeft,
  ArrowUpRight,
  ChevronDown,
  ChevronUp,
  ClipboardCopy,
  KeyRound,
  Pencil,
  Trash2,
  X,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { executeQuery } from '@/api/query';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { columnKeys, tableRelationships } from '@/features/explorer/tree-model';
import { copyText } from '@/lib/clipboard';
import { errorMessage } from '@/lib/errors';
import { notify } from '@/lib/notify';
import { uuid } from '@/lib/uuid';
import { cn } from '@/lib/utils';
import { CellValue } from './cell';
import { dataPath } from './paths';
import { recordSpec } from './spec';

export interface RecordTarget {
  /** Primary key values, when the table has a key: the full row is read by it. */
  key: Record<string, Cell> | null;
  /** The row as loaded in the grid (used directly for tables without a key). */
  cells: Cell[];
  fetched: string[];
  /** e.g. "Row 12 of 340". */
  position: string;
}

type Loaded = { id: string; row: Record<string, Cell> } | { id: string; error: string };

/** One record, all columns, with links along its foreign keys in both directions. */
export function RecordPanel({
  schema,
  table,
  target,
  connectionId,
  onClose,
  onPrevious,
  onNext,
  actions,
  reloadToken = 0,
}: {
  schema: DatabaseSchema;
  table: TableInfo;
  target: RecordTarget;
  connectionId: string;
  onClose: () => void;
  onPrevious: (() => void) | null;
  onNext: (() => void) | null;
  /** Edit and delete, when the row can be changed. */
  actions?: { onEdit: () => void; onDelete: () => void } | null;
  /** Bump to read the record again (after changes were applied). */
  reloadToken?: number;
}) {
  const navigate = useNavigate();
  const id = target.key ? JSON.stringify(target.key) : null;
  const [loaded, setLoaded] = useState<Loaded | null>(null);

  useEffect(() => {
    if (!target.key || id === null) return;
    const controller = new AbortController();
    executeQuery(
      connectionId,
      schema.database,
      recordSpec(table, target.key),
      uuid(),
      controller.signal,
    ).then(
      (result: QueryResult) => {
        const cells = result.rows[0];
        if (!cells) setLoaded({ id, error: 'This row no longer exists.' });
        else
          setLoaded({
            id,
            row: Object.fromEntries(result.columns.map((c, i) => [c.name, cells[i] ?? null])),
          });
      },
      (error: unknown) => {
        if (!controller.signal.aborted) setLoaded({ id, error: errorMessage(error) });
      },
    );
    return () => controller.abort();
    // id captures the key.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connectionId, schema.database, table, id, reloadToken]);

  const fromGrid = Object.fromEntries(
    target.fetched.map((name, i) => [name, target.cells[i] ?? null]),
  );
  const current = loaded && loaded.id === id ? loaded : null;
  const row: Record<string, Cell> = target.key
    ? current && 'row' in current
      ? current.row
      : fromGrid
    : fromGrid;
  const loading = target.key !== null && current === null;
  const keys = columnKeys(table);
  const { outgoing, incoming } = tableRelationships(schema, table.name);

  const open = (tableName: string, pairs: [string, Cell][]) =>
    void navigate(
      dataPath(
        tableName,
        pairs.map(([column, value]) =>
          value === null || typeof value === 'object'
            ? { column, operator: 'isNull' as const, value: '' }
            : { column, operator: 'eq' as const, value: String(value) },
        ),
      ),
    );

  return (
    <aside
      aria-label="Record"
      className="flex w-96 shrink-0 flex-col border-l border-border bg-surface"
    >
      <header className="flex h-9 shrink-0 items-center gap-1 border-b border-border pr-1.5 pl-3">
        <h2 className="min-w-0 flex-1 truncate text-xs font-semibold">
          <span className="font-mono">{table.name}</span>{' '}
          <span className="font-normal text-fg-subtle">{target.position}</span>
        </h2>
        {loading && <Spinner className="size-3.5" label="Reading record" />}
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label="Previous record"
          disabled={!onPrevious}
          onClick={() => onPrevious?.()}
        >
          <ChevronUp />
        </Button>
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label="Next record"
          disabled={!onNext}
          onClick={() => onNext?.()}
        >
          <ChevronDown />
        </Button>
        {actions && (
          <>
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label="Edit record"
              title="Edit in a form"
              onClick={actions.onEdit}
            >
              <Pencil />
            </Button>
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label="Delete record"
              title="Delete this row (you review it first)"
              onClick={actions.onDelete}
            >
              <Trash2 />
            </Button>
          </>
        )}
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label="Copy record as JSON"
          title="Copy as JSON"
          onClick={() =>
            void copyText(JSON.stringify(row, null, 2)).then((ok) =>
              ok ? notify('success', 'Copied record as JSON') : notify('error', 'Could not copy'),
            )
          }
        >
          <ClipboardCopy />
        </Button>
        <Button size="icon-xs" variant="ghost" aria-label="Close record" onClick={onClose}>
          <X />
        </Button>
      </header>

      {current && 'error' in current && (
        <p role="alert" className="border-b border-border px-3 py-2 text-xs text-danger">
          {current.error}
        </p>
      )}
      {!target.key && (
        <p className="border-b border-border px-3 py-2 text-2xs text-fg-subtle">
          This {table.type} has no primary key, so the record is shown as loaded in the grid (hidden
          columns are not included).
        </p>
      )}

      <dl className="min-h-0 flex-1 overflow-y-auto">
        {table.columns
          .filter((c) => c.name in row)
          .map((column) => {
            const value = row[column.name] ?? null;
            const fk = outgoing.find(
              (r) => r.fromColumns.includes(column.name) && r.toSchema === schema.database,
            );
            return (
              <div key={column.name} className="border-b border-border px-3 py-1.5">
                <dt className="flex items-center gap-1.5 text-2xs text-fg-subtle">
                  {keys.get(column.name)?.includes('PK') && (
                    <KeyRound className="size-3 text-warning" />
                  )}
                  <span className="font-mono text-fg-muted">{column.name}</span>
                  <span className="font-mono">{column.columnType}</span>
                </dt>
                <dd
                  className={cn(
                    'mt-0.5 max-h-48 overflow-y-auto font-mono text-xs break-words whitespace-pre-wrap text-fg',
                  )}
                >
                  <CellValue value={value} />
                  {typeof value === 'object' &&
                    value !== null &&
                    value.bytes * 2 > value.binary.length && (
                      <span className="ml-1 text-2xs text-fg-subtle">
                        first {value.binary.length / 2} of {value.bytes} bytes
                      </span>
                    )}
                </dd>
                {fk && value !== null && typeof value !== 'object' && (
                  <button
                    type="button"
                    onClick={() =>
                      open(
                        fk.toTable,
                        fk.fromColumns.map((c, i) => [fk.toColumns[i]!, row[c] ?? null]),
                      )
                    }
                    className="mt-0.5 inline-flex items-center gap-1 rounded-sm text-2xs text-accent hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                  >
                    <ArrowUpRight className="size-3" /> Open {fk.toTable} row
                  </button>
                )}
              </div>
            );
          })}
      </dl>

      {incoming.length > 0 && target.key && (
        <section aria-label="Referenced by" className="shrink-0 border-t border-border px-3 py-2">
          <h3 className="mb-1 text-2xs font-medium tracking-wide text-fg-subtle uppercase">
            Referenced by
          </h3>
          <ul className="flex flex-col gap-0.5">
            {incoming.map((r) => (
              <li key={r.id}>
                <button
                  type="button"
                  onClick={() =>
                    open(
                      r.fromTable,
                      r.fromColumns.map((c, i) => [c, row[r.toColumns[i]!] ?? null]),
                    )
                  }
                  className="inline-flex items-center gap-1 rounded-sm text-xs text-accent hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                >
                  <ArrowDownLeft className="size-3" />
                  <span className="font-mono">{r.fromTable}</span>
                  <span className="text-fg-subtle">rows with this {r.fromColumns.join(', ')}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </aside>
  );
}
