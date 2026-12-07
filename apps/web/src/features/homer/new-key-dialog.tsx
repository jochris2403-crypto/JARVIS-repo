import type { RedisCreateType } from '@jarvis/shared';
import { Plus, X } from 'lucide-react';
import { useRef, useState, type FormEvent } from 'react';
import { editRedis } from '@/api/homer';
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
import { Input } from '@/components/ui/input';
import { Field } from '@/components/ui/label';
import { Select } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { errorMessage } from '@/lib/errors';
import { notify } from '@/lib/notify';
import {
  buildCreateEdit,
  editorFor,
  NEW_KEY_TYPES,
  type DraftErrors,
  type DraftRow,
  type NewKeyDraft,
} from './new-key-model';

/** Creates a key of any type, with a value editor that fits the type. */
export function NewKeyDialog({
  open,
  connectionId,
  db,
  onClose,
  onCreated,
}: {
  open: boolean;
  connectionId: string;
  db: number;
  onClose: () => void;
  onCreated: (key: string) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="top-[10%] max-w-xl" onInteractOutside={(e) => e.preventDefault()}>
        {open && (
          <NewKeyForm connectionId={connectionId} db={db} onClose={onClose} onCreated={onCreated} />
        )}
      </DialogContent>
    </Dialog>
  );
}

const COLUMNS: Record<
  'fields' | 'items' | 'scored' | 'geo',
  { name: string; value?: string; extra?: string; add: string }
> = {
  fields: { name: 'Field', value: 'Value', add: 'Add field' },
  items: { name: 'Item', add: 'Add item' },
  scored: { name: 'Member', value: 'Score', add: 'Add member' },
  geo: { name: 'Place', value: 'Longitude', extra: 'Latitude', add: 'Add place' },
};

function NewKeyForm({
  connectionId,
  db,
  onClose,
  onCreated,
}: {
  connectionId: string;
  db: number;
  onClose: () => void;
  onCreated: (key: string) => void;
}) {
  const nextId = useRef(1);
  const blankRow = (): DraftRow => ({ id: nextId.current++, name: '', value: '', extra: '' });
  const [draft, setDraft] = useState<NewKeyDraft>(() => ({
    key: '',
    type: 'string',
    text: '',
    rows: [blankRow()],
    ttl: '',
  }));
  const [errors, setErrors] = useState<DraftErrors>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const editor = editorFor(draft.type);
  const type = NEW_KEY_TYPES.find((t) => t.value === draft.type)!;

  const update = (patch: Partial<NewKeyDraft>, clear: keyof DraftErrors) => {
    setDraft((d) => ({ ...d, ...patch }));
    setErrors((e) => ({ ...e, [clear]: undefined }));
  };
  const updateRow = (id: number, patch: Partial<DraftRow>) => {
    setDraft((d) => ({ ...d, rows: d.rows.map((r) => (r.id === id ? { ...r, ...patch } : r)) }));
    setErrors((e) => ({
      ...e,
      rows: undefined,
      row: e.row
        ? Object.fromEntries(Object.entries(e.row).filter(([k]) => Number(k) !== id))
        : e.row,
    }));
  };
  const addRow = () => setDraft((d) => ({ ...d, rows: [...d.rows, blankRow()] }));
  const removeRow = (id: number) =>
    setDraft((d) => {
      const rows = d.rows.filter((r) => r.id !== id);
      return { ...d, rows: rows.length ? rows : [blankRow()] };
    });

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const built = buildCreateEdit(draft, db);
    if ('errors' in built) {
      setErrors(built.errors);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await editRedis(connectionId, built.edit);
      notify('success', `Created ${draft.key}`);
      onCreated(draft.key);
      onClose();
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  };

  const formatJson = () => {
    try {
      update({ text: JSON.stringify(JSON.parse(draft.text), null, 2) }, 'text');
    } catch (e) {
      setErrors((x) => ({ ...x, text: `Not valid JSON: ${(e as Error).message}` }));
    }
  };

  const submitOnModEnter = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      e.currentTarget.form?.requestSubmit();
    }
  };

  return (
    <form onSubmit={(e) => void submit(e)} noValidate aria-label="New key">
      <DialogHeader>
        <DialogTitle>New key</DialogTitle>
        <DialogDescription>Database {db}. The key must not exist yet.</DialogDescription>
      </DialogHeader>
      <DialogBody className="flex max-h-[65vh] flex-col gap-3.5 overflow-y-auto">
        <div className="grid grid-cols-[1fr_12rem] gap-3">
          <Field label="Key name" htmlFor="new-key-name" error={errors.key}>
            <Input
              id="new-key-name"
              autoFocus
              value={draft.key}
              placeholder="user:42:profile"
              spellCheck={false}
              disabled={busy}
              aria-invalid={errors.key ? true : undefined}
              className="font-mono"
              onChange={(e) => update({ key: e.target.value }, 'key')}
            />
          </Field>
          <Field label="Type" htmlFor="new-key-type">
            <Select
              id="new-key-type"
              aria-label="Type"
              value={draft.type}
              disabled={busy}
              onChange={(e) => {
                setDraft((d) => ({ ...d, type: e.target.value as RedisCreateType }));
                setErrors({});
              }}
            >
              {NEW_KEY_TYPES.map((t) => (
                <option key={t.value} value={t.value}>
                  {t.label}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <p className="-mt-2 text-2xs text-fg-subtle">{type.description}</p>

        {(editor === 'text' || editor === 'json') && (
          <Field
            label={editor === 'json' ? 'Document' : 'Value'}
            htmlFor="new-key-text"
            error={errors.text}
            hint={
              editor === 'json' ? 'Any JSON value: an object, array, string or number.' : undefined
            }
          >
            <Textarea
              id="new-key-text"
              rows={editor === 'json' ? 8 : 5}
              value={draft.text}
              spellCheck={false}
              disabled={busy}
              placeholder={editor === 'json' ? '{\n  "name": "Tony"\n}' : undefined}
              aria-invalid={errors.text ? true : undefined}
              className="font-mono text-xs"
              onChange={(e) => update({ text: e.target.value }, 'text')}
              onKeyDown={submitOnModEnter}
            />
            {editor === 'json' && (
              <Button
                type="button"
                size="xs"
                variant="ghost"
                className="self-start"
                onClick={formatJson}
              >
                Format
              </Button>
            )}
          </Field>
        )}

        {editor !== 'text' && editor !== 'json' && (
          <RowsEditor
            columns={COLUMNS[editor]}
            rows={draft.rows}
            errors={errors}
            busy={busy}
            onChange={updateRow}
            onAdd={addRow}
            onRemove={removeRow}
          />
        )}

        <Field
          label="TTL in seconds"
          htmlFor="new-key-ttl"
          optional
          error={errors.ttl}
          hint="Leave empty for no expiry."
        >
          <Input
            id="new-key-ttl"
            value={draft.ttl}
            inputMode="numeric"
            placeholder="No expiry"
            disabled={busy}
            aria-invalid={errors.ttl ? true : undefined}
            className="w-40 font-mono"
            onChange={(e) => update({ ttl: e.target.value }, 'ttl')}
          />
        </Field>

        {error && (
          <p role="alert" className="rounded-md bg-danger-muted px-3 py-2 text-xs text-danger">
            {error}
          </p>
        )}
      </DialogBody>
      <DialogFooter>
        <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" disabled={busy}>
          {busy ? 'Creating…' : 'Create key'}
        </Button>
      </DialogFooter>
    </form>
  );
}

function RowsEditor({
  columns,
  rows,
  errors,
  busy,
  onChange,
  onAdd,
  onRemove,
}: {
  columns: { name: string; value?: string; extra?: string; add: string };
  rows: DraftRow[];
  errors: DraftErrors;
  busy: boolean;
  onChange: (id: number, patch: Partial<DraftRow>) => void;
  onAdd: () => void;
  onRemove: (id: number) => void;
}) {
  const grid = columns.extra
    ? 'grid-cols-[1fr_7rem_7rem_auto]'
    : columns.value
      ? 'grid-cols-[1fr_1fr_auto]'
      : 'grid-cols-[1fr_auto]';
  const cell = 'h-7 font-mono text-xs';
  return (
    <fieldset className="flex flex-col gap-1.5" aria-label={`${columns.name}s`}>
      <div className={`grid ${grid} gap-1.5 text-2xs font-medium text-fg-muted`}>
        <span>{columns.name}</span>
        {columns.value && <span>{columns.value}</span>}
        {columns.extra && <span>{columns.extra}</span>}
        <span className="w-6" />
      </div>
      {rows.map((r, i) => {
        const problem = errors.row?.[r.id];
        return (
          <div key={r.id} className="flex flex-col gap-0.5">
            <div className={`grid ${grid} items-center gap-1.5`}>
              <Input
                aria-label={`${columns.name} ${i + 1}`}
                value={r.name}
                disabled={busy}
                spellCheck={false}
                aria-invalid={problem ? true : undefined}
                className={cell}
                onChange={(e) => onChange(r.id, { name: e.target.value })}
                onKeyDown={(e) => {
                  // Enter in the last row starts the next one.
                  if (e.key === 'Enter' && !columns.value && i === rows.length - 1 && r.name) {
                    e.preventDefault();
                    onAdd();
                  }
                }}
              />
              {columns.value && (
                <Input
                  aria-label={`${columns.value} ${i + 1}`}
                  value={r.value}
                  disabled={busy}
                  spellCheck={false}
                  inputMode={columns.value === 'Value' ? undefined : 'decimal'}
                  aria-invalid={problem ? true : undefined}
                  className={cell}
                  onChange={(e) => onChange(r.id, { value: e.target.value })}
                />
              )}
              {columns.extra && (
                <Input
                  aria-label={`${columns.extra} ${i + 1}`}
                  value={r.extra}
                  disabled={busy}
                  inputMode="decimal"
                  aria-invalid={problem ? true : undefined}
                  className={cell}
                  onChange={(e) => onChange(r.id, { extra: e.target.value })}
                />
              )}
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                aria-label={`Remove ${columns.name.toLowerCase()} ${i + 1}`}
                disabled={busy}
                onClick={() => onRemove(r.id)}
              >
                <X />
              </Button>
            </div>
            {problem && (
              <p role="alert" className="text-2xs text-danger">
                {problem}
              </p>
            )}
          </div>
        );
      })}
      {errors.rows && (
        <p role="alert" className="text-2xs text-danger">
          {errors.rows}
        </p>
      )}
      <Button
        type="button"
        size="xs"
        variant="ghost"
        className="self-start"
        disabled={busy}
        onClick={onAdd}
      >
        <Plus /> {columns.add}
      </Button>
    </fieldset>
  );
}
