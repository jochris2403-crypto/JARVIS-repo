import { Pencil, RotateCcw, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { summarise, usePendingStore, type PendingChange } from './pending-store';

const describe = (c: PendingChange) =>
  c.kind === 'insert'
    ? `Insert (${Object.keys(c.values).length} values)`
    : c.kind === 'update'
      ? `Update ${Object.keys(c.values).join(', ')} on ${c.rowIds.length === 1 ? '1 row' : `${c.rowIds.length} rows`}`
      : `Delete ${c.rowIds.length === 1 ? '1 row' : `${c.rowIds.length} rows`}`;

/** "N changes · Review · Discard", shown while changes are staged. */
export function PendingBar({
  tableKey,
  onReview,
  onEditInsert,
}: {
  tableKey: string;
  onReview: () => void;
  /** Reopen a staged insert in the form. */
  onEditInsert: (change: Extract<PendingChange, { kind: 'insert' }>) => void;
}) {
  const changes = usePendingStore((s) => s.byTable[tableKey]);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  if (!changes || changes.length === 0) return null;
  const store = usePendingStore.getState();

  return (
    <div
      role="region"
      aria-label="Pending changes"
      className="flex shrink-0 items-center gap-2 border-b border-border bg-accent-muted px-3 py-1 text-xs"
    >
      <Pencil className="size-3.5 text-accent" />
      <Popover>
        <PopoverTrigger asChild>
          <button type="button" className="font-medium text-fg hover:underline">
            {changes.length} pending change{changes.length === 1 ? '' : 's'}
          </button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-96 p-1">
          <ul aria-label="Pending changes list" className="flex max-h-72 flex-col overflow-y-auto">
            {changes.map((c, i) => (
              <li
                key={c.id}
                className="flex items-center gap-2 rounded-sm px-2 py-1 text-xs hover:bg-surface-hover"
              >
                <span className="font-mono text-2xs text-fg-subtle">{i + 1}</span>
                <span className="min-w-0 flex-1 truncate">{describe(c)}</span>
                {c.kind === 'insert' && (
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    aria-label={`Edit change ${i + 1}`}
                    onClick={() => onEditInsert(c)}
                  >
                    <Pencil />
                  </Button>
                )}
                <Button
                  size="icon-xs"
                  variant="ghost"
                  aria-label={`Undo change ${i + 1}`}
                  onClick={() => store.remove(tableKey, c.id)}
                >
                  <Trash2 />
                </Button>
              </li>
            ))}
          </ul>
        </PopoverContent>
      </Popover>
      <span className="text-fg-muted">{summarise(changes)}</span>
      <span className="text-2xs text-fg-subtle">Not saved yet</span>
      <div className="ml-auto flex items-center gap-1">
        <Button size="xs" variant="ghost" onClick={() => setConfirmDiscard(true)}>
          <RotateCcw /> Discard
        </Button>
        <Button size="xs" variant="primary" onClick={onReview}>
          Review
        </Button>
      </div>
      <ConfirmDialog
        open={confirmDiscard}
        onOpenChange={setConfirmDiscard}
        title="Discard pending changes?"
        description={`The ${changes.length} staged change${changes.length === 1 ? '' : 's'} will be thrown away. Nothing has been written to the database.`}
        confirmLabel="Discard"
        destructive
        onConfirm={() => store.clear(tableKey)}
      />
    </div>
  );
}
