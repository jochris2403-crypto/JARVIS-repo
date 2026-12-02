import type { Cell, ColumnInfo, WriteValue } from '@jarvis/shared';
import { useRef, useState } from 'react';
import { cn } from '@/lib/utils';
import { checkDraft, draftFromCell, draftFromWrite, sameDraft, type Draft } from './values';

export type CellEdit = { kind: 'set'; value: WriteValue } | { kind: 'revert' } | { kind: 'cancel' };

/**
 * Typing into one grid cell. Enter or leaving the cell keeps the value (staged, not
 * saved), Escape cancels. A value equal to the stored one undoes the cell's edit.
 */
export function CellEditor({
  column,
  stored,
  pending,
  onDone,
}: {
  column: ColumnInfo;
  /** The value as loaded from the database. */
  stored: Cell;
  /** A staged value for this cell, if any. */
  pending: WriteValue | undefined;
  onDone: (edit: CellEdit) => void;
}) {
  const original = draftFromCell(column, stored);
  const [draft, setDraft] = useState<Draft>(() => {
    const start = pending !== undefined ? draftFromWrite(column, pending) : original;
    // NULL / DEFAULT start as an empty box to type into.
    return start.mode === 'value' ? start : { mode: 'value', text: '' };
  });
  const checked = checkDraft(column, draft);
  const error = 'error' in checked ? checked.error : undefined;

  const done = useRef(false);
  const finish = (next: Draft = draft) => {
    if (done.current) return;
    done.current = true;
    if (sameDraft(next, original))
      return onDone(pending !== undefined ? { kind: 'revert' } : { kind: 'cancel' });
    const result = checkDraft(column, next);
    if ('error' in result) return onDone({ kind: 'cancel' });
    onDone({ kind: 'set', value: result.value });
  };

  return (
    <div
      className="flex h-full w-full min-w-0 items-center gap-0.5"
      // The grid would take focus (and selection) on mousedown; the editor keeps it.
      onMouseDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <input
        // The user asked to edit this cell.
        autoFocus
        aria-label={`Edit ${column.name}`}
        aria-invalid={error ? true : undefined}
        title={error ?? 'Enter to keep, Escape to cancel'}
        value={draft.text}
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => setDraft({ mode: 'value', text: e.target.value })}
        onBlur={() => finish()}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Enter') {
            e.preventDefault();
            if (!error || sameDraft(draft, original)) finish();
          } else if (e.key === 'Escape') {
            e.preventDefault();
            done.current = true;
            onDone({ kind: 'cancel' });
          }
        }}
        className={cn(
          'h-[calc(100%-0.25rem)] w-full min-w-0 rounded-sm border border-accent bg-surface-raised px-1 font-mono text-xs text-fg outline-none',
          error && 'border-danger bg-danger-muted',
        )}
      />
      {column.nullable && (
        <button
          type="button"
          title="Set to NULL"
          aria-label={`Set ${column.name} to NULL`}
          onMouseDown={(e) => {
            // Before the input's blur commits what was typed.
            e.preventDefault();
            finish({ mode: 'null', text: '' });
          }}
          className="h-5 shrink-0 rounded-sm border border-border-strong bg-surface-raised px-1 font-mono text-[0.6rem] text-fg-subtle hover:text-fg"
        >
          NULL
        </button>
      )}
    </div>
  );
}
