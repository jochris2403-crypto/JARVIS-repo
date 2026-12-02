import type { TableInfo, WriteValue } from '@jarvis/shared';
import { useState } from 'react';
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
import { Select } from '@/components/ui/select';
import { formatCount } from '@/lib/utils';
import { keyColumns } from '../spec';
import { FieldInput } from './field-input';
import { checkDraft, fieldSpec, hasDefault, type Draft } from './values';

/** "Set a column to one value" on the selected rows. */
export function BulkSetDialog({
  open,
  onOpenChange,
  table,
  rowCount,
  onStage,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  table: TableInfo;
  rowCount: number;
  /** Stage the update and open the review. */
  onStage: (values: Record<string, WriteValue>) => void;
}) {
  const identity = keyColumns(table);
  // Key columns are left out: one value on many rows would collide.
  const columns = table.columns.filter(
    (c) => !identity.includes(c.name) && fieldSpec(c).kind !== 'readonly',
  );
  const [name, setName] = useState('');
  const [draft, setDraft] = useState<Draft>({ mode: 'value', text: '' });
  const [tried, setTried] = useState(false);
  const column = columns.find((c) => c.name === name);
  const checked = column ? checkDraft(column, draft) : null;
  const error = !column
    ? 'Choose a column.'
    : checked && 'error' in checked
      ? checked.error
      : undefined;

  const reset = () => {
    setName('');
    setDraft({ mode: 'value', text: '' });
    setTried(false);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) reset();
        onOpenChange(next);
      }}
    >
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Set a column on {formatCount(rowCount)} selected rows</DialogTitle>
          <DialogDescription>
            Every selected row gets the same value. The change is staged; you review the statement
            and the rows it affects before anything is saved.
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-3">
          <label className="flex flex-col gap-1 text-xs">
            <span className="text-fg-muted">Column</span>
            <Select
              aria-label="Column to set"
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                setDraft({ mode: 'value', text: '' });
              }}
            >
              <option value="">Choose a column…</option>
              {columns.map((c) => (
                <option key={c.name} value={c.name}>
                  {c.name} · {c.columnType}
                </option>
              ))}
            </Select>
          </label>
          {column && (
            <div className="flex flex-col gap-1 text-xs">
              <span className="text-fg-muted">New value</span>
              <FieldInput
                id="bulk-value"
                column={column}
                spec={fieldSpec(column)}
                draft={draft}
                onChange={setDraft}
                allowDefault={hasDefault(column) && !column.autoIncrement}
                error={tried ? error : undefined}
              />
            </div>
          )}
        </DialogBody>
        <DialogFooter>
          <Button size="sm" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            size="sm"
            variant="primary"
            onClick={() => {
              setTried(true);
              if (!column || !checked || 'error' in checked) return;
              onStage({ [column.name]: checked.value });
              reset();
            }}
          >
            Review
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
