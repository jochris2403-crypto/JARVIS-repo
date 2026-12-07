import {
  type AnyManageOperation,
  type CassandraClusterInfo,
  type CqlIndexTarget,
  type CqlKeyspaceObjects,
  type CqlTableInfo,
  type CqlTypeInfo,
  type ManageApplyResult,
} from '@jarvis/shared';
import { Info, Plus, X } from 'lucide-react';
import { useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Field } from '@/components/ui/label';
import { Select } from '@/components/ui/select';
import { ChangeDialog } from '../change-dialog';
import { CqlTypeInput } from './cql-fields';
import { cqlNameError, cqlTypeError, indexableColumns, indexTargets } from './cql-helpers';

interface DialogBaseProps {
  onClose: () => void;
  onApplied?: (result: ManageApplyResult) => void;
}

const TARGET_LABELS: Record<CqlIndexTarget, string> = {
  value: 'The column',
  values: 'Its values',
  keys: 'Its keys',
  entries: 'Its entries (key and value)',
  full: 'The whole frozen value',
};

export function IndexDialog({
  objects,
  cluster,
  initialTable,
  initialColumn,
  onClose,
  onApplied,
}: DialogBaseProps & {
  objects: CqlKeyspaceObjects;
  cluster: CassandraClusterInfo | null;
  initialTable?: string;
  initialColumn?: string;
}) {
  const id = useId();
  const [tableName, setTableName] = useState(initialTable ?? objects.tables[0]?.name ?? '');
  const table = objects.tables.find((t) => t.name === tableName);
  const columns = table ? indexableColumns(table) : [];
  const [columnName, setColumnName] = useState(initialColumn ?? '');
  const column = columns.find((c) => c.name === columnName);
  const targets = column ? indexTargets(column.type) : [];
  const [chosenTarget, setTarget] = useState<CqlIndexTarget | ''>('');
  const target = chosenTarget && targets.includes(chosenTarget) ? chosenTarget : targets[0];
  const [name, setName] = useState('');
  const [using, setUsing] = useState<'legacy' | 'sai'>('legacy');
  const [ifNotExists, setIfNotExists] = useState(false);
  const nameError = cqlNameError(name);

  const operation: AnyManageOperation | null =
    table && column && target && !nameError
      ? {
          action: 'createIndex',
          database: objects.keyspace,
          table: table.name,
          column: column.name,
          name: name || null,
          target,
          using,
          ifNotExists,
        }
      : null;

  return (
    <ChangeDialog
      title="New secondary index"
      description="Lets queries filter on a column that is not part of the primary key."
      operation={operation}
      onClose={onClose}
      onApplied={onApplied}
      className="max-w-lg"
    >
      <div className="grid grid-cols-2 gap-3">
        <Field label="Table" htmlFor={`${id}-table`}>
          <Select
            id={`${id}-table`}
            aria-label="Table"
            value={tableName}
            onChange={(e) => {
              setTableName(e.target.value);
              setColumnName('');
            }}
          >
            {objects.tables.map((t) => (
              <option key={t.name} value={t.name}>
                {t.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Column" htmlFor={`${id}-column`}>
          <Select
            id={`${id}-column`}
            aria-label="Column"
            value={columnName}
            onChange={(e) => setColumnName(e.target.value)}
          >
            <option value="">Choose a column…</option>
            {columns.map((c) => (
              <option key={c.name} value={c.name}>
                {`${c.name} (${c.type})`}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      {targets.length > 1 && (
        <Field label="Index" htmlFor={`${id}-target`}>
          <Select
            id={`${id}-target`}
            aria-label="Index target"
            value={target ?? ''}
            onChange={(e) => setTarget(e.target.value as CqlIndexTarget)}
          >
            {targets.map((t) => (
              <option key={t} value={t}>
                {TARGET_LABELS[t]}
              </option>
            ))}
          </Select>
        </Field>
      )}
      <Field
        label="Name"
        htmlFor={`${id}-name`}
        optional
        error={nameError}
        hint={table && column ? `Default: ${table.name}_${column.name}_idx` : undefined}
      >
        <Input
          id={`${id}-name`}
          value={name}
          spellCheck={false}
          className="font-mono"
          onChange={(e) => setName(e.target.value)}
        />
      </Field>
      <Field label="Kind" htmlFor={`${id}-using`}>
        <Select
          id={`${id}-using`}
          aria-label="Index kind"
          value={using}
          onChange={(e) => setUsing(e.target.value as 'legacy' | 'sai')}
        >
          <option value="legacy">Secondary index (built in)</option>
          {cluster?.saiAvailable && <option value="sai">Storage-Attached Index (SAI)</option>}
        </Select>
      </Field>
      <label className="flex items-center gap-2 text-xs">
        <Checkbox checked={ifNotExists} onChange={(e) => setIfNotExists(e.target.checked)} />
        IF NOT EXISTS
      </label>
    </ChangeDialog>
  );
}

type ViewRole = '' | 'partition' | 'asc' | 'desc' | 'include';

export function MaterializedViewDialog({
  objects,
  cluster,
  initialTable,
  onClose,
  onApplied,
}: DialogBaseProps & {
  objects: CqlKeyspaceObjects;
  cluster: CassandraClusterInfo | null;
  initialTable?: string;
}) {
  const id = useId();
  const [baseName, setBaseName] = useState(initialTable ?? objects.tables[0]?.name ?? '');
  const base = objects.tables.find((t) => t.name === baseName);
  const prefill = (table: CqlTableInfo | undefined): Record<string, ViewRole> =>
    Object.fromEntries(
      (table?.columns ?? []).map((c) => [
        c.name,
        c.kind === 'partition_key'
          ? 'partition'
          : c.kind === 'clustering'
            ? c.order === 'DESC'
              ? 'desc'
              : 'asc'
            : '',
      ]),
    );
  const [roles, setRoles] = useState<Record<string, ViewRole>>(() => prefill(base));
  const [name, setName] = useState('');
  const [comment, setComment] = useState('');
  const nameError = cqlNameError(name);
  const columns = (base?.columns ?? []).filter((c) => c.kind !== 'static');
  const partitionKey = columns.filter((c) => roles[c.name] === 'partition').map((c) => c.name);
  const clustering = columns
    .filter((c) => roles[c.name] === 'asc' || roles[c.name] === 'desc')
    .map((c) => ({ column: c.name, order: roles[c.name] === 'desc' ? 'DESC' : 'ASC' }) as const);
  const included = columns.filter((c) => roles[c.name] === 'include').map((c) => c.name);

  const operation: AnyManageOperation | null =
    base && name && !nameError && partitionKey.length > 0
      ? {
          action: 'createMaterializedView',
          database: objects.keyspace,
          name,
          baseTable: base.name,
          partitionKey,
          clustering,
          columns: included,
          comment,
        }
      : null;

  return (
    <ChangeDialog
      title="New materialized view"
      description="A copy of a table kept up to date by Cassandra, with a different primary key."
      operation={operation}
      onClose={onClose}
      onApplied={onApplied}
      className="max-w-2xl"
    >
      {cluster?.materializedViewsEnabled === false && (
        <p className="flex items-start gap-2 rounded-md border border-warning/40 bg-warning-muted px-3 py-2 text-xs text-fg">
          <Info className="mt-px size-3.5 shrink-0 text-warning" />
          Materialized views are disabled on this server (materialized_views_enabled: false in
          cassandra.yaml), so Cassandra will refuse to create one.
        </p>
      )}
      <div className="grid grid-cols-2 gap-3">
        <Field label="Name" htmlFor={`${id}-name`} error={nameError}>
          <Input
            id={`${id}-name`}
            value={name}
            autoFocus
            spellCheck={false}
            className="font-mono"
            onChange={(e) => setName(e.target.value)}
          />
        </Field>
        <Field label="Base table" htmlFor={`${id}-base`}>
          <Select
            id={`${id}-base`}
            aria-label="Base table"
            value={baseName}
            onChange={(e) => {
              setBaseName(e.target.value);
              setRoles(prefill(objects.tables.find((t) => t.name === e.target.value)));
            }}
          >
            {objects.tables.map((t) => (
              <option key={t.name} value={t.name}>
                {t.name}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      <div>
        <p className="mb-1 text-xs font-medium">Columns and key</p>
        <p className="mb-2 text-2xs text-fg-subtle">
          The view's key must contain every key column of the table, plus at most one other column.
          Key columns keep the table's order. Static columns cannot be used.
        </p>
        <ul className="flex flex-col gap-1">
          {columns.map((c) => (
            <li key={c.name} className="flex items-center gap-2 text-xs">
              <span className="w-40 truncate font-mono">{c.name}</span>
              <span className="w-32 truncate font-mono text-2xs text-fg-subtle">{c.type}</span>
              <Select
                aria-label={`Role of ${c.name}`}
                className="h-7 w-44"
                value={roles[c.name] ?? ''}
                onChange={(e) => setRoles({ ...roles, [c.name]: e.target.value as ViewRole })}
              >
                <option value="">Not in the view</option>
                <option value="partition">Partition key</option>
                <option value="asc">Clustering, ascending</option>
                <option value="desc">Clustering, descending</option>
                {c.kind === 'regular' && <option value="include">Included</option>}
              </Select>
            </li>
          ))}
        </ul>
      </div>
      <Field label="Comment" htmlFor={`${id}-comment`} optional>
        <Input id={`${id}-comment`} value={comment} onChange={(e) => setComment(e.target.value)} />
      </Field>
    </ChangeDialog>
  );
}

interface FieldDraft {
  key: number;
  name: string;
  type: string;
}

export function TypeDialog({
  objects,
  onClose,
  onApplied,
}: DialogBaseProps & { objects: CqlKeyspaceObjects }) {
  const id = useId();
  const [name, setName] = useState('');
  const [fields, setFields] = useState<FieldDraft[]>([{ key: 0, name: '', type: 'text' }]);
  const [nextKey, setNextKey] = useState(1);
  const [ifNotExists, setIfNotExists] = useState(false);
  const udts = objects.types.map((t) => t.name);
  const nameError = cqlNameError(name);
  const issues = fields.map((f) => cqlNameError(f.name) ?? cqlTypeError(f.type, 'field', udts));
  const complete = fields.every((f, i) => f.name && f.type.trim() && !issues[i]);

  const operation: AnyManageOperation | null =
    name && !nameError && complete
      ? {
          action: 'createType',
          database: objects.keyspace,
          name,
          fields: fields.map((f) => ({ name: f.name, type: f.type })),
          ifNotExists,
        }
      : null;

  return (
    <ChangeDialog
      title="New user-defined type"
      description="A named group of fields that columns can use, such as an address."
      operation={operation}
      onClose={onClose}
      onApplied={onApplied}
      className="max-w-xl"
    >
      <Field label="Name" htmlFor={`${id}-name`} error={nameError}>
        <Input
          id={`${id}-name`}
          value={name}
          autoFocus
          spellCheck={false}
          className="font-mono"
          onChange={(e) => setName(e.target.value)}
        />
      </Field>
      <fieldset className="flex flex-col gap-1.5">
        <legend className="mb-1 text-xs font-medium">Fields</legend>
        {fields.map((f, i) => (
          <div key={f.key} className="flex flex-col gap-0.5">
            <div className="flex items-center gap-2">
              <Input
                value={f.name}
                placeholder="name"
                aria-label={`Field ${i + 1} name`}
                spellCheck={false}
                className="h-7 w-40 font-mono text-xs"
                onChange={(e) =>
                  setFields(
                    fields.map((x) => (x.key === f.key ? { ...x, name: e.target.value } : x)),
                  )
                }
              />
              <div className="flex-1">
                <CqlTypeInput
                  id={`${id}-type-${f.key}`}
                  label={`Field ${i + 1} type`}
                  value={f.type}
                  udts={udts}
                  invalid={Boolean(issues[i])}
                  onChange={(type) =>
                    setFields(fields.map((x) => (x.key === f.key ? { ...x, type } : x)))
                  }
                />
              </div>
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={`Remove field ${i + 1}`}
                disabled={fields.length === 1}
                onClick={() => setFields(fields.filter((x) => x.key !== f.key))}
              >
                <X />
              </Button>
            </div>
            {issues[i] && <p className="text-2xs text-danger">{issues[i]}</p>}
          </div>
        ))}
        <Button
          size="xs"
          className="self-start"
          onClick={() => {
            setFields([...fields, { key: nextKey, name: '', type: 'text' }]);
            setNextKey(nextKey + 1);
          }}
        >
          <Plus /> Add field
        </Button>
      </fieldset>
      <label className="flex items-center gap-2 text-xs">
        <Checkbox checked={ifNotExists} onChange={(e) => setIfNotExists(e.target.checked)} />
        IF NOT EXISTS
      </label>
    </ChangeDialog>
  );
}

export function AlterTypeDialog({
  objects,
  udt,
  onClose,
  onApplied,
}: DialogBaseProps & { objects: CqlKeyspaceObjects; udt: CqlTypeInfo }) {
  const id = useId();
  const [mode, setMode] = useState<'addField' | 'renameField'>('addField');
  const [fieldName, setFieldName] = useState('');
  const [fieldType, setFieldType] = useState('text');
  const [renameFrom, setRenameFrom] = useState(udt.fields[0]?.name ?? '');
  const [renameTo, setRenameTo] = useState('');
  const udts = objects.types.map((t) => t.name);
  const nameError = cqlNameError(mode === 'addField' ? fieldName : renameTo);
  const typeError = mode === 'addField' ? cqlTypeError(fieldType, 'field', udts) : undefined;

  let operation: AnyManageOperation | null = null;
  if (mode === 'addField' && fieldName && fieldType.trim() && !nameError && !typeError) {
    operation = {
      action: 'alterType',
      database: objects.keyspace,
      name: udt.name,
      change: { kind: 'addField', field: { name: fieldName, type: fieldType } },
    };
  } else if (mode === 'renameField' && renameFrom && renameTo && !nameError) {
    operation = {
      action: 'alterType',
      database: objects.keyspace,
      name: udt.name,
      change: { kind: 'renameField', field: renameFrom, newName: renameTo },
    };
  }

  return (
    <ChangeDialog
      title={`Alter type ${udt.name}`}
      description="Cassandra can add fields to a type and rename them; it cannot remove a field."
      operation={operation}
      onClose={onClose}
      onApplied={onApplied}
      className="max-w-lg"
    >
      <Field label="Change" htmlFor={`${id}-mode`}>
        <Select
          id={`${id}-mode`}
          aria-label="Change"
          value={mode}
          onChange={(e) => setMode(e.target.value as 'addField' | 'renameField')}
        >
          <option value="addField">Add a field</option>
          <option value="renameField">Rename a field</option>
        </Select>
      </Field>
      {mode === 'addField' ? (
        <div className="grid grid-cols-2 gap-3">
          <Field label="Field name" htmlFor={`${id}-field`} error={nameError}>
            <Input
              id={`${id}-field`}
              value={fieldName}
              spellCheck={false}
              className="font-mono"
              onChange={(e) => setFieldName(e.target.value)}
            />
          </Field>
          <Field label="Type" htmlFor={`${id}-type`} error={typeError}>
            <CqlTypeInput
              id={`${id}-type`}
              label="Type"
              value={fieldType}
              udts={udts.filter((n) => n !== udt.name)}
              invalid={Boolean(typeError)}
              onChange={setFieldType}
            />
          </Field>
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-3">
          <Field label="Field" htmlFor={`${id}-from`}>
            <Select
              id={`${id}-from`}
              aria-label="Field"
              value={renameFrom}
              onChange={(e) => setRenameFrom(e.target.value)}
            >
              {udt.fields.map((f) => (
                <option key={f.name} value={f.name}>
                  {f.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="New name" htmlFor={`${id}-to`} error={nameError}>
            <Input
              id={`${id}-to`}
              value={renameTo}
              spellCheck={false}
              className="font-mono"
              onChange={(e) => setRenameTo(e.target.value)}
            />
          </Field>
        </div>
      )}
    </ChangeDialog>
  );
}
