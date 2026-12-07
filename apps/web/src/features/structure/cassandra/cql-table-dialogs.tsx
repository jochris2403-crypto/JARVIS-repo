import {
  CQL_COMPACTION_STRATEGIES,
  type AnyManageOperation,
  type CassandraClusterInfo,
  type CqlColumnInfo,
  type CqlKeyspaceObjects,
  type CqlTableInfo,
  type CqlTableOptions,
  type ManageApplyResult,
} from '@jarvis/shared';
import { ArrowDown, ArrowUp, Plus, X } from 'lucide-react';
import { useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Field } from '@/components/ui/label';
import { Select } from '@/components/ui/select';
import { ChangeDialog } from '@/features/manage/change-dialog';
import { CqlTypeInput } from '@/features/manage/cassandra/cql-fields';
import { cqlNameError, cqlTypeError } from '@/features/manage/cassandra/cql-helpers';

interface DialogBaseProps {
  onClose: () => void;
  onApplied?: (result: ManageApplyResult) => void;
}

/** A column's role in the table, as the key designer offers it. */
export type ColumnRole = 'partition' | 'clusteringAsc' | 'clusteringDesc' | 'static' | 'regular';

const ROLE_LABELS: Record<ColumnRole, string> = {
  partition: 'Partition key',
  clusteringAsc: 'Clustering, ascending',
  clusteringDesc: 'Clustering, descending',
  static: 'Static',
  regular: 'Regular',
};

interface ColumnDraft {
  key: number;
  name: string;
  type: string;
  role: ColumnRole;
}

const isKeyRole = (role: ColumnRole) =>
  role === 'partition' || role === 'clusteringAsc' || role === 'clusteringDesc';

/** Seconds as typed; empty means "server default" (or "unchanged"). */
const seconds = (text: string): number | null | undefined => {
  const t = text.trim();
  if (t === '') return undefined;
  return /^\d{1,10}$/.test(t) ? Number(t) : null;
};

/** Table options as a form; returns the options to send, or null while invalid. */
function useOptionsForm(initial?: CqlTableInfo) {
  const [comment, setComment] = useState(initial?.comment ?? '');
  const [ttl, setTtl] = useState(initial ? String(initial.defaultTimeToLive) : '');
  const [gcGrace, setGcGrace] = useState(initial ? String(initial.gcGraceSeconds) : '');
  const [compaction, setCompaction] = useState(initial?.compaction ?? '');
  const [compression, setCompression] = useState(initial?.compression ?? true);
  const ttlValue = seconds(ttl);
  const gcValue = seconds(gcGrace);
  const valid = ttlValue !== null && gcValue !== null;
  const options: CqlTableOptions | null = valid
    ? {
        ...(initial || comment ? { comment } : {}),
        ...(ttlValue !== undefined ? { defaultTimeToLive: ttlValue } : {}),
        ...(gcValue !== undefined ? { gcGraceSeconds: gcValue } : {}),
        ...((CQL_COMPACTION_STRATEGIES as readonly string[]).includes(compaction)
          ? { compaction: compaction as CqlTableOptions['compaction'] }
          : {}),
        ...(initial || !compression ? { compression } : {}),
      }
    : null;
  return {
    options,
    fields: (id: string, cluster: CassandraClusterInfo | null) => (
      <>
        <Field label="Comment" htmlFor={`${id}-comment`} optional>
          <Input
            id={`${id}-comment`}
            value={comment}
            onChange={(e) => setComment(e.target.value)}
          />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field
            label="Default time to live (seconds)"
            htmlFor={`${id}-ttl`}
            error={ttlValue === null ? 'Enter whole seconds' : undefined}
            hint="0: rows do not expire."
          >
            <Input
              id={`${id}-ttl`}
              value={ttl}
              inputMode="numeric"
              placeholder="0"
              className="font-mono"
              onChange={(e) => setTtl(e.target.value)}
            />
          </Field>
          <Field
            label="gc_grace_seconds"
            htmlFor={`${id}-gc`}
            error={gcValue === null ? 'Enter whole seconds' : undefined}
            hint="How long deletes are remembered (default 10 days)."
          >
            <Input
              id={`${id}-gc`}
              value={gcGrace}
              inputMode="numeric"
              placeholder="864000"
              className="font-mono"
              onChange={(e) => setGcGrace(e.target.value)}
            />
          </Field>
        </div>
        <div className="grid grid-cols-2 items-end gap-3">
          <Field label="Compaction" htmlFor={`${id}-compaction`}>
            <Select
              id={`${id}-compaction`}
              aria-label="Compaction"
              value={compaction}
              onChange={(e) => setCompaction(e.target.value)}
            >
              <option value="">{initial ? 'Unchanged' : 'Server default'}</option>
              {CQL_COMPACTION_STRATEGIES.filter(
                (c) => c !== 'UnifiedCompactionStrategy' || cluster?.saiAvailable,
              ).map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </Select>
          </Field>
          <label className="flex h-8 items-center gap-2 text-xs">
            <Checkbox checked={compression} onChange={(e) => setCompression(e.target.checked)} />
            Compress data (LZ4)
          </label>
        </div>
      </>
    ),
  };
}

/** Create a table: columns with types, the key designer and table options. */
export function CqlCreateTableDialog({
  objects,
  cluster,
  onClose,
  onApplied,
}: DialogBaseProps & { objects: CqlKeyspaceObjects; cluster: CassandraClusterInfo | null }) {
  const id = useId();
  const [name, setName] = useState('');
  const [columns, setColumns] = useState<ColumnDraft[]>([
    { key: 0, name: 'id', type: 'uuid', role: 'partition' },
    { key: 1, name: '', type: 'text', role: 'regular' },
  ]);
  const [nextKey, setNextKey] = useState(2);
  const [ifNotExists, setIfNotExists] = useState(false);
  const optionsForm = useOptionsForm();
  const udts = objects.types.map((t) => t.name);
  const nameError = cqlNameError(name);
  const hasClustering = columns.some(
    (c) => c.role === 'clusteringAsc' || c.role === 'clusteringDesc',
  );
  const issues = columns.map(
    (c) =>
      cqlNameError(c.name) ??
      cqlTypeError(c.type, isKeyRole(c.role) ? 'primaryKey' : 'column', udts) ??
      (c.role === 'static' && !hasClustering
        ? 'Static columns need at least one clustering column.'
        : undefined),
  );
  const partitionKey = columns.filter((c) => c.role === 'partition').map((c) => c.name);
  const complete =
    columns.every((c, i) => c.name && c.type.trim() && !issues[i]) && partitionKey.length > 0;
  const update = (key: number, patch: Partial<ColumnDraft>) =>
    setColumns(columns.map((c) => (c.key === key ? { ...c, ...patch } : c)));
  const move = (index: number, by: -1 | 1) => {
    const next = [...columns];
    const [item] = next.splice(index, 1);
    next.splice(index + by, 0, item!);
    setColumns(next);
  };

  const operation: AnyManageOperation | null =
    name && !nameError && complete && optionsForm.options
      ? {
          action: 'createCqlTable',
          database: objects.keyspace,
          name,
          columns: columns.map((c) => ({
            name: c.name,
            type: c.type,
            static: c.role === 'static',
          })),
          partitionKey,
          clustering: columns
            .filter((c) => c.role === 'clusteringAsc' || c.role === 'clusteringDesc')
            .map((c) => ({ column: c.name, order: c.role === 'clusteringDesc' ? 'DESC' : 'ASC' })),
          options: optionsForm.options,
          ifNotExists,
        }
      : null;

  return (
    <ChangeDialog
      title={`New table in ${objects.keyspace}`}
      description="The primary key decides how rows are spread (partition key) and sorted (clustering columns). It cannot be changed later."
      operation={operation}
      onClose={onClose}
      onApplied={onApplied}
      className="max-w-3xl"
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
        <legend className="mb-1 text-xs font-medium">Columns and primary key</legend>
        <p className="mb-1 text-2xs text-fg-subtle">
          Key columns are used in the order listed: partition key columns first, then clustering
          columns. Use the arrows to reorder.
        </p>
        {columns.map((c, i) => (
          <div key={c.key} className="flex flex-col gap-0.5">
            <div className="flex items-center gap-1.5">
              <Input
                value={c.name}
                placeholder="name"
                aria-label={`Column ${i + 1} name`}
                spellCheck={false}
                className="h-7 w-40 font-mono text-xs"
                onChange={(e) => update(c.key, { name: e.target.value })}
              />
              <div className="min-w-0 flex-1">
                <CqlTypeInput
                  id={`${id}-type-${c.key}`}
                  label={`Column ${i + 1} type`}
                  value={c.type}
                  udts={udts}
                  invalid={Boolean(issues[i])}
                  onChange={(type) => update(c.key, { type })}
                />
              </div>
              <Select
                aria-label={`Column ${i + 1} role`}
                className="h-7 w-44"
                value={c.role}
                onChange={(e) => update(c.key, { role: e.target.value as ColumnRole })}
              >
                {(Object.keys(ROLE_LABELS) as ColumnRole[]).map((role) => (
                  <option key={role} value={role}>
                    {ROLE_LABELS[role]}
                  </option>
                ))}
              </Select>
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={`Move column ${i + 1} up`}
                disabled={i === 0}
                onClick={() => move(i, -1)}
              >
                <ArrowUp />
              </Button>
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={`Move column ${i + 1} down`}
                disabled={i === columns.length - 1}
                onClick={() => move(i, 1)}
              >
                <ArrowDown />
              </Button>
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={`Remove column ${i + 1}`}
                disabled={columns.length === 1}
                onClick={() => setColumns(columns.filter((x) => x.key !== c.key))}
              >
                <X />
              </Button>
            </div>
            {issues[i] && <p className="text-2xs text-danger">{issues[i]}</p>}
          </div>
        ))}
        <div className="flex items-center gap-2">
          <Button
            size="xs"
            onClick={() => {
              setColumns([...columns, { key: nextKey, name: '', type: 'text', role: 'regular' }]);
              setNextKey(nextKey + 1);
            }}
          >
            <Plus /> Add column
          </Button>
          <span aria-live="polite" className="font-mono text-2xs text-fg-subtle">
            {partitionKey.length === 0
              ? 'Choose at least one partition key column.'
              : keyPreview(columns)}
          </span>
        </div>
      </fieldset>
      <details className="rounded-md border border-border px-3 py-2">
        <summary className="cursor-pointer text-xs font-medium">Table options</summary>
        <div className="mt-3 flex flex-col gap-3">{optionsForm.fields(id, cluster)}</div>
      </details>
      <label className="flex items-center gap-2 text-xs">
        <Checkbox checked={ifNotExists} onChange={(e) => setIfNotExists(e.target.checked)} />
        IF NOT EXISTS
      </label>
    </ChangeDialog>
  );
}

function keyPreview(columns: ColumnDraft[]): string {
  const partition = columns.filter((c) => c.role === 'partition').map((c) => c.name || '?');
  const clustering = columns
    .filter((c) => c.role === 'clusteringAsc' || c.role === 'clusteringDesc')
    .map((c) => `${c.name || '?'}${c.role === 'clusteringDesc' ? ' DESC' : ''}`);
  const pk = partition.length > 1 ? `(${partition.join(', ')})` : partition[0];
  return `PRIMARY KEY (${[pk, ...clustering].join(', ')})`;
}

/** Add one or more regular or static columns. */
export function AddColumnsDialog({
  objects,
  table,
  onClose,
  onApplied,
}: DialogBaseProps & { objects: CqlKeyspaceObjects; table: CqlTableInfo }) {
  const id = useId();
  const [columns, setColumns] = useState([{ key: 0, name: '', type: 'text', static: false }]);
  const [nextKey, setNextKey] = useState(1);
  const udts = objects.types.map((t) => t.name);
  const hasClustering = table.columns.some((c) => c.kind === 'clustering');
  const issues = columns.map(
    (c) =>
      cqlNameError(c.name) ??
      cqlTypeError(c.type, 'column', udts) ??
      (table.columns.some((x) => x.name.toLowerCase() === c.name.toLowerCase())
        ? `${table.name} already has a column named ${c.name}.`
        : undefined),
  );
  const complete = columns.every((c, i) => c.name && c.type.trim() && !issues[i]);
  const operation: AnyManageOperation | null = complete
    ? {
        action: 'addCqlColumns',
        database: objects.keyspace,
        table: table.name,
        columns: columns.map((c) => ({ name: c.name, type: c.type, static: c.static })),
      }
    : null;
  return (
    <ChangeDialog
      title={`Add columns to ${table.name}`}
      description="New columns are empty (null) in existing rows. Key columns cannot be added."
      operation={operation}
      onClose={onClose}
      onApplied={onApplied}
      className="max-w-2xl"
    >
      {columns.map((c, i) => (
        <div key={c.key} className="flex flex-col gap-0.5">
          <div className="flex items-center gap-2">
            <Input
              value={c.name}
              placeholder="name"
              aria-label={`New column ${i + 1} name`}
              spellCheck={false}
              autoFocus={i === 0}
              className="h-7 w-44 font-mono text-xs"
              onChange={(e) =>
                setColumns(
                  columns.map((x) => (x.key === c.key ? { ...x, name: e.target.value } : x)),
                )
              }
            />
            <div className="min-w-0 flex-1">
              <CqlTypeInput
                id={`${id}-type-${c.key}`}
                label={`New column ${i + 1} type`}
                value={c.type}
                udts={udts}
                invalid={Boolean(issues[i])}
                onChange={(type) =>
                  setColumns(columns.map((x) => (x.key === c.key ? { ...x, type } : x)))
                }
              />
            </div>
            {hasClustering && (
              <label className="flex items-center gap-1.5 text-xs">
                <Checkbox
                  checked={c.static}
                  onChange={(e) =>
                    setColumns(
                      columns.map((x) =>
                        x.key === c.key ? { ...x, static: e.target.checked } : x,
                      ),
                    )
                  }
                />
                Static
              </label>
            )}
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={`Remove new column ${i + 1}`}
              disabled={columns.length === 1}
              onClick={() => setColumns(columns.filter((x) => x.key !== c.key))}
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
          setColumns([...columns, { key: nextKey, name: '', type: 'text', static: false }]);
          setNextKey(nextKey + 1);
        }}
      >
        <Plus /> Another column
      </Button>
    </ChangeDialog>
  );
}

/** Cassandra renames primary-key columns only. */
export function RenameColumnDialog({
  objects,
  table,
  column,
  onClose,
  onApplied,
}: DialogBaseProps & { objects: CqlKeyspaceObjects; table: CqlTableInfo; column: CqlColumnInfo }) {
  const id = useId();
  const [name, setName] = useState(column.name);
  const error = cqlNameError(name);
  return (
    <ChangeDialog
      title={`Rename ${column.name}`}
      description="Cassandra can rename primary-key columns. Applications using the old name stop working."
      operation={
        name && !error && name !== column.name
          ? {
              action: 'renameCqlColumn',
              database: objects.keyspace,
              table: table.name,
              column: column.name,
              newName: name,
            }
          : null
      }
      onClose={onClose}
      onApplied={onApplied}
      className="max-w-lg"
    >
      <Field label="New name" htmlFor={`${id}-name`} error={error}>
        <Input
          id={`${id}-name`}
          value={name}
          autoFocus
          spellCheck={false}
          className="font-mono"
          onChange={(e) => setName(e.target.value)}
        />
      </Field>
    </ChangeDialog>
  );
}

/** Comment, TTL, gc_grace_seconds, compaction and compression of a table. */
export function TableOptionsDialog({
  objects,
  table,
  cluster,
  onClose,
  onApplied,
}: DialogBaseProps & {
  objects: CqlKeyspaceObjects;
  table: CqlTableInfo;
  cluster: CassandraClusterInfo | null;
}) {
  const id = useId();
  const form = useOptionsForm(table);
  return (
    <ChangeDialog
      title={`Options of ${table.name}`}
      description="Only the options you change are sent."
      operation={
        form.options
          ? {
              action: 'alterCqlTableOptions',
              database: objects.keyspace,
              table: table.name,
              options: form.options,
            }
          : null
      }
      onClose={onClose}
      onApplied={onApplied}
      className="max-w-xl"
    >
      {form.fields(id, cluster)}
    </ChangeDialog>
  );
}
