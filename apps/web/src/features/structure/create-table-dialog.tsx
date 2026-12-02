import {
  mysqlTypeSpec,
  mysqlWordSchema,
  newIdentifierSchema,
  type ColumnDefinition,
  type StructureApplyResult,
  type StructureChangeInput,
} from '@jarvis/shared';
import { ArrowDown, ArrowUp, KeyRound, Plus, X } from 'lucide-react';
import { useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select } from '@/components/ui/select';
import { ChangeDialog } from './change-dialog';
import {
  defaultChoices,
  draftToDefinition,
  emptyDraft,
  retype,
  sizeHint,
  type ColumnDraft,
} from './column-draft';
import { typeOptions } from './type-options';

interface Row extends ColumnDraft {
  primary: boolean;
}

const starterRows = (): Row[] => [
  {
    ...emptyDraft({
      name: 'id',
      type: 'INT',
      size: '',
      unsigned: true,
      nullable: false,
      autoIncrement: true,
    }),
    primary: true,
  },
];

/** The create-table form: a grid of columns, the primary key, engine, collation and comment. */
export function CreateTableDialog({
  onClose,
  onApplied,
}: {
  onClose: () => void;
  onApplied?: (result: StructureApplyResult) => void;
}) {
  const id = useId();
  const [name, setName] = useState('');
  const [rows, setRows] = useState<Row[]>(starterRows);
  const [engine, setEngine] = useState('InnoDB');
  const [collation, setCollation] = useState('');
  const [comment, setComment] = useState('');

  const update = (key: string, next: Partial<Row> | ((row: Row) => Row)) =>
    setRows((current) =>
      current.map((r) =>
        r.key === key ? (typeof next === 'function' ? next(r) : { ...r, ...next }) : r,
      ),
    );
  const move = (index: number, by: number) =>
    setRows((current) => {
      const next = [...current];
      const [row] = next.splice(index, 1);
      next.splice(index + by, 0, row!);
      return next;
    });

  let error: string | null = null;
  const nameCheck = newIdentifierSchema.safeParse(name);
  if (!nameCheck.success) error = `Table name: ${nameCheck.error.issues[0]!.message}`;
  const columns: ColumnDefinition[] = [];
  for (const row of rows) {
    if (error) break;
    const result = draftToDefinition(row);
    if (result.error) error = `${row.name || 'A column'}: ${result.error}`;
    else columns.push(result.definition!);
  }
  if (!error && rows.length === 0) error = 'Add at least one column.';
  for (const [label, value] of [
    ['Engine', engine],
    ['Collation', collation],
  ] as const) {
    if (!error && value.trim() && !mysqlWordSchema.safeParse(value.trim()).success) {
      error = `${label}: use letters, digits and underscores only.`;
    }
  }
  const change: StructureChangeInput | null = error
    ? null
    : {
        kind: 'createTable',
        table: name,
        columns,
        primaryKey: rows.filter((r) => r.primary).map((r) => r.name),
        engine: engine.trim() || null,
        collation: collation.trim() || null,
        comment,
      };

  return (
    <ChangeDialog
      open
      onOpenChange={(open) => !open && onClose()}
      title="Create a table"
      description="Define the columns; tick Key for the primary-key columns, in order."
      className="max-w-6xl"
      change={change}
      formError={error}
      applyLabel="Create table"
      onApplied={onApplied}
    >
      <div className="grid grid-cols-[2fr_1fr_1.5fr_2fr] gap-3">
        <div className="flex flex-col gap-1">
          <Label htmlFor={`${id}-name`} className="text-2xs text-fg-muted">
            Table name
          </Label>
          <Input
            id={`${id}-name`}
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="h-7 font-mono text-xs"
          />
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor={`${id}-engine`} className="text-2xs text-fg-muted">
            Engine
          </Label>
          <Input
            id={`${id}-engine`}
            value={engine}
            onChange={(e) => setEngine(e.target.value)}
            className="h-7 font-mono text-xs"
          />
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor={`${id}-collation`} className="text-2xs text-fg-muted">
            Collation (optional)
          </Label>
          <Input
            id={`${id}-collation`}
            placeholder="Database default"
            value={collation}
            onChange={(e) => setCollation(e.target.value)}
            className="h-7 font-mono text-xs"
          />
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor={`${id}-comment`} className="text-2xs text-fg-muted">
            Comment (optional)
          </Label>
          <Input
            id={`${id}-comment`}
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            className="h-7 text-xs"
          />
        </div>
      </div>

      <div className="overflow-x-auto rounded-md border border-border">
        <table aria-label="Columns" className="w-full min-w-[60rem] text-xs">
          <thead className="bg-surface text-left text-2xs text-fg-muted">
            <tr>
              <th className="px-2 py-1 font-medium">Name</th>
              <th className="px-2 py-1 font-medium">Type</th>
              <th className="px-2 py-1 font-medium">Size / values</th>
              <th className="px-1 py-1 text-center font-medium" title="Unsigned">
                Uns.
              </th>
              <th className="px-1 py-1 text-center font-medium">Null</th>
              <th className="px-1 py-1 text-center font-medium">Key</th>
              <th className="px-1 py-1 text-center font-medium" title="Auto increment">
                A.I.
              </th>
              <th className="px-2 py-1 font-medium">Default</th>
              <th className="px-2 py-1 font-medium">Comment</th>
              <th className="px-1 py-1" />
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {rows.map((row, i) => {
              const spec = mysqlTypeSpec(row.type);
              const hint = sizeHint(row.type);
              const n = i + 1;
              return (
                <tr key={row.key}>
                  <td className="px-2 py-1">
                    <Input
                      aria-label={`Column ${n} name`}
                      value={row.name}
                      onChange={(e) => update(row.key, { name: e.target.value })}
                      className="h-7 font-mono text-xs"
                    />
                  </td>
                  <td className="w-36 px-2 py-1">
                    <Select
                      aria-label={`Column ${n} type`}
                      value={row.type}
                      onChange={(e) =>
                        update(row.key, (r) => ({ ...r, ...retype(r, e.target.value) }))
                      }
                    >
                      {typeOptions()}
                    </Select>
                  </td>
                  <td className="px-2 py-1">
                    <Input
                      aria-label={`Column ${n} size`}
                      disabled={!hint}
                      placeholder={hint ?? '—'}
                      value={hint ? row.size : ''}
                      onChange={(e) => update(row.key, { size: e.target.value })}
                      className="h-7 font-mono text-xs"
                    />
                  </td>
                  <td className="px-1 py-1 text-center">
                    <Checkbox
                      aria-label={`Column ${n} unsigned`}
                      disabled={!spec?.numeric}
                      checked={row.unsigned}
                      onChange={(e) => update(row.key, { unsigned: e.target.checked })}
                    />
                  </td>
                  <td className="px-1 py-1 text-center">
                    <Checkbox
                      aria-label={`Column ${n} allows NULL`}
                      disabled={row.primary}
                      checked={row.nullable && !row.primary}
                      onChange={(e) =>
                        update(row.key, (r) => ({
                          ...r,
                          nullable: e.target.checked,
                          defaultChoice:
                            !e.target.checked && r.defaultChoice === 'null'
                              ? 'none'
                              : r.defaultChoice,
                        }))
                      }
                    />
                  </td>
                  <td className="px-1 py-1 text-center">
                    <Checkbox
                      aria-label={`Column ${n} in primary key`}
                      checked={row.primary}
                      onChange={(e) =>
                        update(row.key, (r) => ({
                          ...r,
                          primary: e.target.checked,
                          nullable: e.target.checked ? false : r.nullable,
                        }))
                      }
                    />
                  </td>
                  <td className="px-1 py-1 text-center">
                    <Checkbox
                      aria-label={`Column ${n} auto increment`}
                      disabled={!spec?.integer}
                      checked={row.autoIncrement}
                      onChange={(e) => update(row.key, { autoIncrement: e.target.checked })}
                    />
                  </td>
                  <td className="px-2 py-1">
                    <div className="flex gap-1">
                      <Select
                        aria-label={`Column ${n} default`}
                        className="w-32"
                        value={row.defaultChoice}
                        onChange={(e) => update(row.key, { defaultChoice: e.target.value })}
                      >
                        {defaultChoices(row.type, row.nullable && !row.primary).map(
                          ([value, label]) => (
                            <option key={value} value={value}>
                              {label}
                            </option>
                          ),
                        )}
                      </Select>
                      {row.defaultChoice === 'value' && (
                        <Input
                          aria-label={`Column ${n} default value`}
                          value={row.defaultValue}
                          onChange={(e) => update(row.key, { defaultValue: e.target.value })}
                          className="h-7 w-24 font-mono text-xs"
                        />
                      )}
                    </div>
                  </td>
                  <td className="px-2 py-1">
                    <Input
                      aria-label={`Column ${n} comment`}
                      value={row.comment}
                      onChange={(e) => update(row.key, { comment: e.target.value })}
                      className="h-7 text-xs"
                    />
                  </td>
                  <td className="px-1 py-1">
                    <div className="flex">
                      <Button
                        size="icon-xs"
                        variant="ghost"
                        aria-label={`Move column ${n} up`}
                        disabled={i === 0}
                        onClick={() => move(i, -1)}
                      >
                        <ArrowUp />
                      </Button>
                      <Button
                        size="icon-xs"
                        variant="ghost"
                        aria-label={`Move column ${n} down`}
                        disabled={i === rows.length - 1}
                        onClick={() => move(i, 1)}
                      >
                        <ArrowDown />
                      </Button>
                      <Button
                        size="icon-xs"
                        variant="ghost"
                        aria-label={`Remove column ${n}`}
                        disabled={rows.length === 1}
                        onClick={() => setRows(rows.filter((r) => r.key !== row.key))}
                      >
                        <X />
                      </Button>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="flex items-center gap-3">
        <Button size="xs" onClick={() => setRows([...rows, { ...emptyDraft(), primary: false }])}>
          <Plus /> Add column
        </Button>
        <span className="flex items-center gap-1 text-2xs text-fg-subtle">
          <KeyRound className="size-3" /> Primary key:{' '}
          <span className="font-mono">
            {rows
              .filter((r) => r.primary)
              .map((r) => r.name || '?')
              .join(', ') || 'none'}
          </span>
        </span>
      </div>
    </ChangeDialog>
  );
}
