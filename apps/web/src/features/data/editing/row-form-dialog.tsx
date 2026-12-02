import type { Cell, ColumnInfo, TableInfo, WriteValue } from '@jarvis/shared';
import { CircleAlert, KeyRound, Link2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { executeQuery } from '@/api/query';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Spinner } from '@/components/ui/spinner';
import { errorMessage } from '@/lib/errors';
import { uuid } from '@/lib/uuid';
import { cn } from '@/lib/utils';
import { keyColumns, recordSpec } from '../spec';
import { FieldInput } from './field-input';
import { usePendingStore, type RowRef } from './pending-store';
import {
  checkDraft,
  draftForInsert,
  draftFromCell,
  draftFromWrite,
  fieldSpec,
  hasDefault,
  isRequired,
  sameDraft,
  type Draft,
} from './values';

export type RowFormTarget =
  | {
      mode: 'insert';
      /** Editing a staged insert. */ changeId?: string;
      values?: Record<string, WriteValue>;
    }
  | {
      mode: 'edit';
      row: RowRef;
      /** The row as the grid has it (may lack hidden columns). */ cells: Record<string, Cell>;
    };

/**
 * Insert or edit one row with a form generated from the column metadata. Saving stages
 * the change; nothing is written until the pending changes are reviewed and applied.
 */
export function RowFormDialog({
  open,
  onOpenChange,
  table,
  tableKey,
  connectionId,
  database,
  target,
  onReview,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  table: TableInfo;
  /** Pending-store key of the table. */
  tableKey: string;
  connectionId: string;
  database: string;
  target: RowFormTarget;
  /** Open the review of all pending changes. */
  onReview: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="top-[8%] flex max-h-[84vh] max-w-2xl flex-col">
        {open && (
          <RowForm
            table={table}
            tableKey={tableKey}
            connectionId={connectionId}
            database={database}
            target={target}
            onDone={(review) => {
              onOpenChange(false);
              if (review) onReview();
            }}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

type Loaded = { row: Record<string, Cell> } | { error: string };

function RowForm({
  table,
  tableKey,
  connectionId,
  database,
  target,
  onDone,
}: {
  table: TableInfo;
  tableKey: string;
  connectionId: string;
  database: string;
  target: RowFormTarget;
  onDone: (review: boolean) => void;
}) {
  const identity = keyColumns(table);
  const editKey = target.mode === 'edit' ? target.row.key : null;
  const pendingEdit = usePendingStore((s) =>
    target.mode === 'edit'
      ? s.byTable[tableKey]?.find(
          (c) => c.kind === 'update' && c.rowIds.length === 1 && c.rowIds[0] === target.row.rowId,
        )
      : undefined,
  );
  const [loaded, setLoaded] = useState<Loaded | null>(null);

  // The full stored row: the grid may not have every column, and only shows binary previews.
  useEffect(() => {
    if (!editKey) return;
    const controller = new AbortController();
    executeQuery(
      connectionId,
      database,
      recordSpec(table, editKey),
      uuid(),
      controller.signal,
    ).then(
      (result) => {
        const cells = result.rows[0];
        if (!cells) setLoaded({ error: 'This row no longer exists.' });
        else
          setLoaded({
            row: Object.fromEntries(result.columns.map((c, i) => [c.name, cells[i] ?? null])),
          });
      },
      (error: unknown) => {
        if (!controller.signal.aborted) setLoaded({ error: errorMessage(error) });
      },
    );
    return () => controller.abort();
    // The key identifies the row; it does not change while the form is open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const stored: Record<string, Cell> | null =
    target.mode === 'edit' ? (loaded && 'row' in loaded ? loaded.row : target.cells) : null;
  const originals = useMemo(() => {
    const map = new Map<string, Draft>();
    for (const column of table.columns) {
      map.set(
        column.name,
        stored ? draftFromCell(column, stored[column.name]) : draftForInsert(column),
      );
    }
    return map;
  }, [table, stored]);

  // Drafts the user typed, on top of the originals (and any pending values for the row).
  const [typed, setTyped] = useState<Record<string, Draft>>(() => {
    const start: Record<string, Draft> = {};
    const pending =
      target.mode === 'insert'
        ? target.values
        : pendingEdit?.kind === 'update'
          ? pendingEdit.values
          : undefined;
    for (const [name, value] of Object.entries(pending ?? {})) {
      const column = table.columns.find((c) => c.name === name);
      if (column) start[name] = draftFromWrite(column, value);
    }
    return start;
  });
  const draftOf = (column: ColumnInfo) => typed[column.name] ?? originals.get(column.name)!;
  const [showAll, setShowAll] = useState(false);
  const [touched, setTouched] = useState<Set<string>>(new Set());

  const insert = target.mode === 'insert';
  const loading = target.mode === 'edit' && loaded === null;

  /** Values to write, or errors by column. */
  const outcome = useMemo(() => {
    const values: Record<string, WriteValue> = {};
    const errors: Record<string, string> = {};
    for (const column of table.columns) {
      const spec = fieldSpec(column);
      if (spec.kind === 'readonly') continue;
      const draft = typed[column.name] ?? originals.get(column.name)!;
      if (insert) {
        // Left to MySQL: nothing to send.
        if (draft.mode === 'default' && (column.autoIncrement || column.generated)) continue;
        if (draft.mode === 'default' && isRequired(column)) {
          errors[column.name] = 'Required: this column has no default.';
          continue;
        }
      } else {
        const original = originals.get(column.name)!;
        if (draft.mode === 'keep' || sameDraft(draft, original)) continue;
      }
      const checked = checkDraft(column, draft);
      if ('error' in checked) errors[column.name] = checked.error;
      else values[column.name] = checked.value;
    }
    return { values, errors };
  }, [table, typed, originals, insert]);

  const changedCount = Object.keys(outcome.values).length;
  const errorCount = Object.keys(outcome.errors).length;
  const store = usePendingStore.getState();

  const save = (review: boolean) => {
    setShowAll(true);
    if (errorCount > 0) return;
    if (target.mode === 'insert') {
      if (target.changeId) store.updateInsert(tableKey, target.changeId, outcome.values);
      else store.insert(tableKey, outcome.values);
    } else {
      store.editRow(tableKey, target.row, outcome.values, { replace: true });
    }
    onDone(review);
  };

  const fkOf = (name: string) => table.foreignKeys.find((fk) => fk.columns.includes(name));
  const uniqueCols = new Set(
    table.indexes
      .filter((i) => i.unique && !i.primary)
      .flatMap((i) => i.columns.map((c) => c.name)),
  );

  return (
    <>
      <DialogHeader>
        <DialogTitle>
          {insert ? (target.changeId ? 'Edit new row' : 'Insert row') : 'Edit row'} ·{' '}
          <span className="font-mono">{table.name}</span>
        </DialogTitle>
        <DialogDescription>
          {insert
            ? 'Columns left at DEFAULT get their default value or the next auto-increment number.'
            : `Only fields you change are written. Row ${identity.map((k) => `${k} = ${String(editKey?.[k])}`).join(', ')}.`}{' '}
          Changes are staged; review them before they are applied.
        </DialogDescription>
      </DialogHeader>
      {loaded && 'error' in loaded && (
        <p
          role="alert"
          className="flex items-center gap-1.5 border-b border-border bg-danger-muted px-5 py-1.5 text-xs text-danger"
        >
          <CircleAlert className="size-3.5" /> Could not read the full row: {loaded.error}
        </p>
      )}
      <DialogBody className="min-h-0 flex-1 overflow-y-auto py-2">
        {loading ? (
          <div className="flex items-center gap-2 py-6 text-xs text-fg-muted">
            <Spinner className="size-3.5" /> Reading the row…
          </div>
        ) : (
          <div className="flex flex-col divide-y divide-border">
            {table.columns.map((column) => {
              const spec = fieldSpec(column);
              const draft = draftOf(column);
              const id = `field-${column.name}`;
              const error =
                showAll || touched.has(column.name) ? outcome.errors[column.name] : undefined;
              const changed =
                !insert && draft.mode !== 'keep' && !sameDraft(draft, originals.get(column.name)!);
              const fk = fkOf(column.name);
              const cell = stored?.[column.name];
              return (
                <div
                  key={column.name}
                  className="grid grid-cols-[11rem_minmax(0,1fr)] items-start gap-3 py-1.5"
                  onBlur={() =>
                    setTouched((t) => (t.has(column.name) ? t : new Set(t).add(column.name)))
                  }
                >
                  <label htmlFor={id} className="flex min-w-0 flex-col gap-0.5 pt-1">
                    <span className="flex min-w-0 items-center gap-1">
                      {identity.includes(column.name) && (
                        <KeyRound aria-label="Row key" className="size-3 shrink-0 text-warning" />
                      )}
                      {fk && (
                        <Link2 aria-label="Foreign key" className="size-3 shrink-0 text-accent" />
                      )}
                      <span
                        className={cn(
                          'truncate font-mono text-xs',
                          changed ? 'text-accent' : 'text-fg',
                        )}
                      >
                        {column.name}
                      </span>
                      {changed && <span className="text-2xs text-accent">edited</span>}
                    </span>
                    <span className="flex flex-wrap items-center gap-1 font-mono text-[0.6rem] text-fg-subtle">
                      {column.columnType}
                      {!column.nullable && <span>NOT NULL</span>}
                      {column.autoIncrement && <Badge className="px-1 py-0">AI</Badge>}
                      {uniqueCols.has(column.name) && <Badge className="px-1 py-0">UQ</Badge>}
                      {isRequired(column) && insert && (
                        <span className="text-warning">required</span>
                      )}
                    </span>
                    {fk && (
                      <span className="truncate text-[0.6rem] text-fg-subtle">
                        → {fk.referencedTable}.
                        {fk.referencedColumns[fk.columns.indexOf(column.name)]}
                      </span>
                    )}
                  </label>
                  <FieldInput
                    id={id}
                    column={column}
                    spec={spec}
                    draft={draft}
                    error={error}
                    allowDefault={
                      insert ? hasDefault(column) : hasDefault(column) && !column.autoIncrement
                    }
                    keepLabel={
                      cell && typeof cell === 'object'
                        ? `${cell.bytes.toLocaleString()} bytes, unchanged`
                        : undefined
                    }
                    onChange={(next) => setTyped((t) => ({ ...t, [column.name]: next }))}
                  />
                </div>
              );
            })}
          </div>
        )}
      </DialogBody>
      <DialogFooter>
        <span className="mr-auto text-2xs text-fg-subtle" aria-live="polite">
          {showAll && errorCount > 0
            ? `${errorCount} field${errorCount === 1 ? '' : 's'} to fix`
            : insert
              ? `${changedCount} value${changedCount === 1 ? '' : 's'} given`
              : `${changedCount} field${changedCount === 1 ? '' : 's'} changed`}
        </span>
        <Button size="sm" onClick={() => onDone(false)}>
          Cancel
        </Button>
        <Button
          size="sm"
          disabled={loading || (!insert && changedCount === 0 && !pendingEdit)}
          onClick={() => save(false)}
        >
          {insert ? 'Add to changes' : 'Stage changes'}
        </Button>
        <Button
          size="sm"
          variant="primary"
          disabled={loading || (!insert && changedCount === 0 && !pendingEdit)}
          onClick={() => save(true)}
        >
          Review &amp; apply
        </Button>
      </DialogFooter>
    </>
  );
}
