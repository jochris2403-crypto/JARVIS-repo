import {
  FK_ACTIONS,
  mysqlTypeSpec,
  newIdentifierSchema,
  type ColumnInfo,
  type ColumnPosition,
  type DatabaseSchema,
  type FkAction,
  type IndexKind,
  type StructureApplyResult,
  type StructureChangeInput,
  type TableInfo,
} from '@jarvis/shared';
import { Plus, X } from 'lucide-react';
import { useId, useMemo, useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select } from '@/components/ui/select';
import { ChangeDialog } from './change-dialog';
import { draftFromInfo, draftToDefinition, emptyDraft, type ColumnDraft } from './column-draft';
import { ColumnFields, type PositionChoice } from './column-fields';

interface BaseProps {
  table: TableInfo;
  onClose: () => void;
  onApplied?: (result: StructureApplyResult) => void;
}

const nameError = (value: string, optional = false): string | null => {
  if (optional && value === '') return null;
  const result = newIdentifierSchema.safeParse(value);
  return result.success ? null : result.error.issues[0]!.message;
};

function toPosition(choice: PositionChoice): ColumnPosition {
  if (choice === 'first') return { kind: 'first' };
  if (choice.startsWith('after:')) return { kind: 'after', column: choice.slice(6) };
  return { kind: 'default' };
}

function Field({
  label,
  htmlFor,
  children,
}: {
  label: string;
  htmlFor?: string;
  children: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <Label htmlFor={htmlFor} className="text-2xs text-fg-muted">
        {label}
      </Label>
      {children}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Columns
// ---------------------------------------------------------------------------

/** Add a column, or edit one (type, nullability, default, flags, comment, position, name). */
export function ColumnDialog({ table, column, onClose }: BaseProps & { column?: ColumnInfo }) {
  const initial = useMemo(
    () => (column ? draftFromInfo(column) : { draft: emptyDraft(), warnings: [] }),
    [column],
  );
  const [draft, setDraft] = useState<ColumnDraft>(initial.draft);
  const [position, setPosition] = useState<PositionChoice>('default');
  const { definition, error } = draftToDefinition(draft);
  const change: StructureChangeInput | null = !definition
    ? null
    : column
      ? {
          kind: 'modifyColumn',
          table: table.name,
          column: column.name,
          definition,
          position: toPosition(position),
        }
      : {
          kind: 'addColumn',
          table: table.name,
          column: definition,
          position: toPosition(position),
        };

  return (
    <ChangeDialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={column ? `Edit column ${column.name}` : `Add a column to ${table.name}`}
      description={
        column
          ? 'MySQL rewrites the whole column definition: everything below is kept as shown.'
          : undefined
      }
      className="max-w-2xl"
      change={change}
      formError={error}
      applyLabel={column ? 'Save column' : 'Add column'}
    >
      {initial.warnings.map((w) => (
        <p key={w} className="rounded-md bg-warning-muted px-2.5 py-1.5 text-xs text-warning">
          {w}
        </p>
      ))}
      <ColumnFields
        draft={draft}
        onChange={setDraft}
        table={table}
        position={position}
        onPositionChange={setPosition}
        positionDefaultLabel={column ? 'Keep its position' : 'At the end'}
        exclude={column?.name}
      />
    </ChangeDialog>
  );
}

export function RenameColumnDialog({ table, column, onClose }: BaseProps & { column: ColumnInfo }) {
  const [name, setName] = useState(column.name);
  const id = useId();
  const error = nameError(name) ?? (name === column.name ? 'Enter a new name.' : null);
  return (
    <ChangeDialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={`Rename column ${column.name}`}
      change={
        error
          ? null
          : { kind: 'renameColumn', table: table.name, column: column.name, newName: name }
      }
      formError={error}
      applyLabel="Rename column"
    >
      <Field label="New name" htmlFor={id}>
        <Input
          id={id}
          autoFocus
          value={name}
          onChange={(e) => setName(e.target.value)}
          className="h-7 font-mono text-xs"
        />
      </Field>
    </ChangeDialog>
  );
}

// ---------------------------------------------------------------------------
// Fixed changes: drops
// ---------------------------------------------------------------------------

/** A change with no form: the dialog opens on the review step. */
export function DropDialog({
  title,
  change,
  applyLabel,
  onClose,
  onApplied,
  confirmText,
  description,
}: {
  title: string;
  change: StructureChangeInput;
  applyLabel: string;
  onClose: () => void;
  onApplied?: (result: StructureApplyResult) => void;
  confirmText?: string;
  description?: ReactNode;
}) {
  return (
    <ChangeDialog
      open
      reviewOnly
      onOpenChange={(open) => !open && onClose()}
      title={title}
      description={description}
      change={change}
      applyLabel={applyLabel}
      confirmText={confirmText}
      onApplied={onApplied}
    />
  );
}

// ---------------------------------------------------------------------------
// Indexes and keys
// ---------------------------------------------------------------------------

interface PartDraft {
  key: number;
  column: string;
  length: string;
}

function PartsEditor({
  table,
  parts,
  onChange,
  allowPrefix,
}: {
  table: TableInfo;
  parts: PartDraft[];
  onChange: (parts: PartDraft[]) => void;
  allowPrefix: boolean;
}) {
  const update = (key: number, patch: Partial<PartDraft>) =>
    onChange(parts.map((p) => (p.key === key ? { ...p, ...patch } : p)));
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-2xs font-medium text-fg-muted">Columns, in key order</span>
      {parts.map((part, i) => {
        const column = table.columns.find((c) => c.name === part.column);
        const prefixable = allowPrefix && !!column && !!mysqlTypeSpec(column.dataType)?.prefixable;
        return (
          <div key={part.key} className="flex items-center gap-2">
            <span className="w-4 text-right font-mono text-2xs text-fg-subtle">{i + 1}</span>
            <Select
              aria-label={`Column ${i + 1}`}
              className="flex-1"
              value={part.column}
              onChange={(e) => update(part.key, { column: e.target.value })}
            >
              <option value="">Choose a column…</option>
              {table.columns.map((c) => (
                <option key={c.name} value={c.name}>
                  {c.name} · {c.columnType}
                </option>
              ))}
            </Select>
            {allowPrefix && (
              <Input
                aria-label={`Prefix length ${i + 1}`}
                placeholder="Prefix"
                disabled={!prefixable}
                value={prefixable ? part.length : ''}
                onChange={(e) => update(part.key, { length: e.target.value })}
                className="h-7 w-20 font-mono text-xs"
              />
            )}
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label={`Remove column ${i + 1}`}
              disabled={parts.length === 1}
              onClick={() => onChange(parts.filter((p) => p.key !== part.key))}
            >
              <X />
            </Button>
          </div>
        );
      })}
      <Button
        size="xs"
        variant="ghost"
        className="self-start"
        disabled={parts.length >= 16}
        onClick={() =>
          onChange([...parts, { key: Date.now() + parts.length, column: '', length: '' }])
        }
      >
        <Plus /> Add column
      </Button>
    </div>
  );
}

function partsToChange(parts: PartDraft[]): {
  columns: { column: string; length: number | null }[] | null;
  error: string | null;
} {
  if (parts.some((p) => p.column === ''))
    return { columns: null, error: 'Choose a column for every row.' };
  const columns = [];
  for (const part of parts) {
    const text = part.length.trim();
    if (text !== '' && !/^[1-9]\d*$/.test(text))
      return { columns: null, error: 'Prefix lengths are whole numbers.' };
    columns.push({ column: part.column, length: text === '' ? null : Number(text) });
  }
  return { columns, error: null };
}

const KIND_LABEL: Record<IndexKind, string> = {
  index: 'Index',
  unique: 'Unique',
  fulltext: 'Full-text',
};

export function IndexDialog({
  table,
  kind: initialKind,
  onClose,
}: BaseProps & { kind: IndexKind }) {
  const id = useId();
  const [kind, setKind] = useState<IndexKind>(initialKind);
  const [name, setName] = useState('');
  const [parts, setParts] = useState<PartDraft[]>([{ key: 0, column: '', length: '' }]);
  const { columns, error: partsError } = partsToChange(parts);
  const error = nameError(name, true) ?? partsError;
  return (
    <ChangeDialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={
        kind === 'unique'
          ? `Add a unique constraint to ${table.name}`
          : `Add an index to ${table.name}`
      }
      change={
        error || !columns
          ? null
          : { kind: 'addIndex', table: table.name, name: name || null, indexKind: kind, columns }
      }
      formError={error}
      applyLabel={kind === 'unique' ? 'Add unique constraint' : 'Add index'}
    >
      <div className="grid grid-cols-2 gap-3">
        <Field label="Name (optional)" htmlFor={id}>
          <Input
            id={id}
            autoFocus
            placeholder="Named by MySQL"
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="h-7 font-mono text-xs"
          />
        </Field>
        <Field label="Kind">
          <Select
            aria-label="Kind"
            value={kind}
            onChange={(e) => setKind(e.target.value as IndexKind)}
          >
            {(Object.keys(KIND_LABEL) as IndexKind[]).map((k) => (
              <option key={k} value={k}>
                {KIND_LABEL[k]}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      <PartsEditor
        table={table}
        parts={parts}
        onChange={setParts}
        allowPrefix={kind !== 'fulltext'}
      />
    </ChangeDialog>
  );
}

export function PrimaryKeyDialog({ table, onClose }: BaseProps) {
  const current = table.indexes.find((i) => i.primary);
  const [parts, setParts] = useState<PartDraft[]>(
    current
      ? current.columns.map((c, i) => ({
          key: i,
          column: c.name ?? '',
          length: c.subPart ? String(c.subPart) : '',
        }))
      : [{ key: 0, column: '', length: '' }],
  );
  const { columns, error } = partsToChange(parts);
  return (
    <ChangeDialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={
        current ? `Change the primary key of ${table.name}` : `Add a primary key to ${table.name}`
      }
      description="The primary key identifies each row: its values must be unique and not NULL."
      change={columns ? { kind: 'setPrimaryKey', table: table.name, columns } : null}
      formError={error}
      applyLabel={current ? 'Replace primary key' : 'Add primary key'}
    >
      <PartsEditor table={table} parts={parts} onChange={setParts} allowPrefix />
    </ChangeDialog>
  );
}

// ---------------------------------------------------------------------------
// Foreign keys
// ---------------------------------------------------------------------------

export function ForeignKeyDialog({
  table,
  schema,
  onClose,
}: BaseProps & { schema: DatabaseSchema }) {
  const id = useId();
  const tables = schema.tables.filter((t) => t.type === 'table');
  const [name, setName] = useState('');
  const [parent, setParent] = useState('');
  const [pairs, setPairs] = useState<{ key: number; column: string; referenced: string }[]>([
    { key: 0, column: '', referenced: '' },
  ]);
  const [onDelete, setOnDelete] = useState<FkAction>('RESTRICT');
  const [onUpdate, setOnUpdate] = useState<FkAction>('RESTRICT');
  const parentTable = tables.find((t) => t.name === parent);

  const chooseParent = (value: string) => {
    setParent(value);
    // Most foreign keys point at the primary key: pair it up straight away.
    const key = tables.find((t) => t.name === value)?.primaryKey ?? [];
    if (key.length > 0) {
      setPairs(
        key.map((referenced, i) => ({ key: i, column: pairs[i]?.column ?? '', referenced })),
      );
    }
  };

  const error =
    nameError(name, true) ??
    (!parentTable
      ? 'Choose the referenced table.'
      : pairs.some((p) => !p.column || !p.referenced)
        ? 'Choose a column on both sides of every row.'
        : null);
  const change: StructureChangeInput | null = error
    ? null
    : {
        kind: 'addForeignKey',
        table: table.name,
        name: name || null,
        columns: pairs.map((p) => p.column),
        referencedTable: parent,
        referencedColumns: pairs.map((p) => p.referenced),
        onDelete,
        onUpdate,
      };

  return (
    <ChangeDialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={`Add a foreign key to ${table.name}`}
      description="Each row of this table must then match a row of the referenced table."
      className="max-w-2xl"
      change={change}
      formError={error}
      applyLabel="Add foreign key"
    >
      <div className="grid grid-cols-2 gap-3">
        <Field label="Constraint name (optional)" htmlFor={id}>
          <Input
            id={id}
            placeholder="Named by MySQL"
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="h-7 font-mono text-xs"
          />
        </Field>
        <Field label="Referenced table">
          <Select
            aria-label="Referenced table"
            value={parent}
            onChange={(e) => chooseParent(e.target.value)}
          >
            <option value="">Choose a table…</option>
            {tables.map((t) => (
              <option key={t.name} value={t.name}>
                {t.name}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      <div className="flex flex-col gap-1.5">
        <span className="text-2xs font-medium text-fg-muted">
          Columns of {table.name} → columns of {parent || 'the referenced table'}
        </span>
        {pairs.map((pair, i) => (
          <div key={pair.key} className="flex items-center gap-2">
            <Select
              aria-label={`Column ${i + 1}`}
              className="flex-1"
              value={pair.column}
              onChange={(e) =>
                setPairs(
                  pairs.map((p) => (p.key === pair.key ? { ...p, column: e.target.value } : p)),
                )
              }
            >
              <option value="">Choose a column…</option>
              {table.columns.map((c) => (
                <option key={c.name} value={c.name}>
                  {c.name} · {c.columnType}
                </option>
              ))}
            </Select>
            <span className="text-fg-subtle">→</span>
            <Select
              aria-label={`Referenced column ${i + 1}`}
              className="flex-1"
              disabled={!parentTable}
              value={pair.referenced}
              onChange={(e) =>
                setPairs(
                  pairs.map((p) => (p.key === pair.key ? { ...p, referenced: e.target.value } : p)),
                )
              }
            >
              <option value="">Choose a column…</option>
              {(parentTable?.columns ?? []).map((c) => (
                <option key={c.name} value={c.name}>
                  {c.name} · {c.columnType}
                </option>
              ))}
            </Select>
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label={`Remove pair ${i + 1}`}
              disabled={pairs.length === 1}
              onClick={() => setPairs(pairs.filter((p) => p.key !== pair.key))}
            >
              <X />
            </Button>
          </div>
        ))}
        <Button
          size="xs"
          variant="ghost"
          className="self-start"
          disabled={pairs.length >= 16}
          onClick={() => setPairs([...pairs, { key: Date.now(), column: '', referenced: '' }])}
        >
          <Plus /> Add column pair
        </Button>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <Field label="On delete">
          <Select
            aria-label="On delete"
            value={onDelete}
            onChange={(e) => setOnDelete(e.target.value as FkAction)}
          >
            {FK_ACTIONS.map((a) => (
              <option key={a} value={a}>
                {a}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="On update">
          <Select
            aria-label="On update"
            value={onUpdate}
            onChange={(e) => setOnUpdate(e.target.value as FkAction)}
          >
            {FK_ACTIONS.map((a) => (
              <option key={a} value={a}>
                {a}
              </option>
            ))}
          </Select>
        </Field>
      </div>
    </ChangeDialog>
  );
}

// ---------------------------------------------------------------------------
// Tables
// ---------------------------------------------------------------------------

export function RenameTableDialog({ table, onClose, onApplied }: BaseProps) {
  const id = useId();
  const [name, setName] = useState(table.name);
  const error = nameError(name) ?? (name === table.name ? 'Enter a new name.' : null);
  return (
    <ChangeDialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={`Rename table ${table.name}`}
      change={error ? null : { kind: 'renameTable', table: table.name, newName: name }}
      formError={error}
      applyLabel="Rename table"
      onApplied={onApplied}
    >
      <Field label="New name" htmlFor={id}>
        <Input
          id={id}
          autoFocus
          value={name}
          onChange={(e) => setName(e.target.value)}
          className="h-7 font-mono text-xs"
        />
      </Field>
    </ChangeDialog>
  );
}

export function DropTableDialog({ table, onClose, onApplied }: BaseProps) {
  return (
    <DropDialog
      title={`Drop table ${table.name}`}
      description="The table and every row in it are deleted permanently."
      change={{ kind: 'dropTable', table: table.name }}
      applyLabel="Drop table"
      confirmText={table.name}
      onClose={onClose}
      onApplied={onApplied}
    />
  );
}
