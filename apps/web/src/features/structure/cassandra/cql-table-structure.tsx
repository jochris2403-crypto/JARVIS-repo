import type {
  AnyManageOperation,
  CassandraClusterInfo,
  CqlColumnInfo,
  CqlKeyspaceObjects,
  CqlTableInfo,
} from '@jarvis/shared';
import { KeyRound, ListTree, PencilLine, Plus, Settings2, Trash2, Eye } from 'lucide-react';
import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Tooltip } from '@/components/ui/tooltip';
import { ChangeDialog } from '@/features/manage/change-dialog';
import { IndexDialog } from '@/features/manage/cassandra/cql-forms';
import { indexableColumns, keyRole } from '@/features/manage/cassandra/cql-helpers';
import { selectActiveProfile, useConnectionStore } from '@/stores/connection-store';
import {
  openTableName,
  parseStructureAction,
  STRUCTURE_ACTION_PARAM,
  structurePath,
} from '../paths';
import {
  AddColumnsDialog,
  CqlCreateTableDialog,
  RenameColumnDialog,
  TableOptionsDialog,
} from './cql-table-dialogs';

const duration = (s: number) =>
  s === 0
    ? 'none'
    : s % 86400 === 0
      ? `${s / 86400} d`
      : s % 3600 === 0
        ? `${s / 3600} h`
        : `${s} s`;

/**
 * Table-level dialogs of Schematics for Cassandra, opened from the URL like the SQL
 * ones: `?action=create`, and `&action=drop|truncate` for the open table.
 */
export function CqlTableActionDialogs({
  objects,
  cluster,
  onChanged,
}: {
  objects: CqlKeyspaceObjects;
  cluster: CassandraClusterInfo | null;
  onChanged: () => void;
}) {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const readOnly = useConnectionStore(selectActiveProfile)?.readOnly ?? false;
  const action = parseStructureAction(params.get(STRUCTURE_ACTION_PARAM));
  const tableName = openTableName(params);
  const table = objects.tables.find((t) => t.name === tableName);
  if (!action || readOnly || objects.system) return null;
  const closeAction = () => void navigate(structurePath(table?.name ?? null), { replace: true });

  if (action === 'create') {
    return (
      <CqlCreateTableDialog
        objects={objects}
        cluster={cluster}
        onClose={closeAction}
        onApplied={(result) => {
          onChanged();
          void navigate(structurePath(result.name), { replace: true });
        }}
      />
    );
  }
  if (!table) return null;
  if (action === 'drop') {
    return (
      <ChangeDialog
        title={`Drop table ${table.name}`}
        operation={{ action: 'dropCqlTable', database: objects.keyspace, table: table.name }}
        onClose={closeAction}
        onApplied={() => {
          onChanged();
          void navigate(structurePath(null), { replace: true });
        }}
        className="max-w-xl"
      />
    );
  }
  if (action === 'truncate') {
    return (
      <ChangeDialog
        title={`Truncate table ${table.name}`}
        operation={{ action: 'truncateCqlTable', database: objects.keyspace, table: table.name }}
        onClose={closeAction}
        onApplied={onChanged}
        className="max-w-xl"
      />
    );
  }
  return null;
}

type DialogState =
  | { kind: 'change'; title: string; operation: AnyManageOperation }
  | { kind: 'addColumns' }
  | { kind: 'rename'; column: CqlColumnInfo }
  | { kind: 'options' }
  | { kind: 'index'; column?: string };

/** A Cassandra table's columns and key roles, indexes, materialized views and options. */
export function CqlTableStructure({
  objects,
  table,
  cluster,
  readOnly,
  onChanged,
}: {
  objects: CqlKeyspaceObjects;
  table: CqlTableInfo;
  cluster: CassandraClusterInfo | null;
  readOnly: boolean;
  onChanged: () => void;
}) {
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const keyspace = objects.keyspace;
  const locked = readOnly || objects.system;
  const indexes = objects.indexes.filter((i) => i.table === table.name);
  const views = objects.views.filter((v) => v.baseTable === table.name);
  const indexable = new Set(indexableColumns(table).map((c) => c.name));
  const close = () => setDialog(null);
  const change = (title: string, operation: AnyManageOperation) =>
    setDialog({ kind: 'change', title, operation });

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      {!locked && (
        <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-border bg-surface px-4 py-1.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <Button size="xs" onClick={() => setDialog({ kind: 'addColumns' })}>
              <Plus /> Add columns
            </Button>
            <Button size="xs" onClick={() => setDialog({ kind: 'index' })}>
              <ListTree /> Add index
            </Button>
            <Button size="xs" onClick={() => setDialog({ kind: 'options' })}>
              <Settings2 /> Options
            </Button>
          </div>
        </div>
      )}

      <div className="mx-auto flex w-full max-w-5xl flex-col gap-5 px-6 py-5">
        <section>
          <h3 className="mb-2 text-xs font-semibold">Columns</h3>
          <table
            aria-label="Columns"
            className="w-full overflow-hidden rounded-lg border border-border bg-surface text-left text-xs"
          >
            <thead>
              <tr className="border-b border-border text-2xs tracking-wide text-fg-subtle uppercase">
                <th scope="col" className="px-3 py-1.5 font-medium">
                  Name
                </th>
                <th scope="col" className="px-3 py-1.5 font-medium">
                  Type
                </th>
                <th scope="col" className="px-3 py-1.5 font-medium">
                  Key
                </th>
                <th scope="col" className="w-28 px-3 py-1.5">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {table.columns.map((c) => {
                const role = keyRole(c);
                const key = c.kind === 'partition_key' || c.kind === 'clustering';
                const indexed = indexes.find((i) => i.column === c.name);
                return (
                  <tr key={c.name} className="hover:bg-surface-hover">
                    <th scope="row" className="px-3 py-1.5 font-mono font-normal text-fg">
                      <span className="flex items-center gap-1.5">
                        {key && <KeyRound className="size-3 text-accent" />}
                        {c.name}
                      </span>
                    </th>
                    <td className="px-3 py-1.5 font-mono text-fg-muted">{c.type}</td>
                    <td className="px-3 py-1.5">
                      <span className="flex flex-wrap gap-1">
                        {role && <Badge tone={role.tone}>{role.label}</Badge>}
                        {indexed && <Badge>Indexed</Badge>}
                      </span>
                    </td>
                    <td className="px-2 py-1 text-right">
                      {!locked && (
                        <span className="inline-flex gap-0.5">
                          {key ? (
                            <Tooltip content="Rename">
                              <Button
                                variant="ghost"
                                size="icon-xs"
                                aria-label={`Rename ${c.name}`}
                                onClick={() => setDialog({ kind: 'rename', column: c })}
                              >
                                <PencilLine />
                              </Button>
                            </Tooltip>
                          ) : (
                            <Tooltip content="Drop column">
                              <Button
                                variant="ghost"
                                size="icon-xs"
                                aria-label={`Drop ${c.name}`}
                                className="hover:text-danger"
                                onClick={() =>
                                  change(`Drop column ${c.name}`, {
                                    action: 'dropCqlColumns',
                                    database: keyspace,
                                    table: table.name,
                                    columns: [c.name],
                                  })
                                }
                              >
                                <Trash2 />
                              </Button>
                            </Tooltip>
                          )}
                          {indexable.has(c.name) && !indexed && (
                            <Tooltip content="Add index">
                              <Button
                                variant="ghost"
                                size="icon-xs"
                                aria-label={`Index ${c.name}`}
                                onClick={() => setDialog({ kind: 'index', column: c.name })}
                              >
                                <ListTree />
                              </Button>
                            </Tooltip>
                          )}
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <p className="mt-1.5 text-2xs text-fg-subtle">
            Cassandra cannot change a primary key or a column's type. Key columns can only be
            renamed; regular and static columns can be added and dropped.
          </p>
        </section>

        <section>
          <h3 className="mb-2 text-xs font-semibold">Indexes</h3>
          {indexes.length === 0 ? (
            <p className="text-xs text-fg-muted">No secondary indexes.</p>
          ) : (
            <ul
              aria-label="Indexes"
              className="divide-y divide-border rounded-lg border border-border bg-surface"
            >
              {indexes.map((i) => (
                <li key={i.name} className="flex items-center gap-2 px-3 py-1.5 text-xs">
                  <ListTree className="size-3.5 text-fg-subtle" />
                  <span className="font-mono">{i.name}</span>
                  <span className="font-mono text-2xs text-fg-muted">
                    {i.target === 'value' ? i.column : `${i.target}(${i.column})`}
                    {i.className ? ` · ${i.className}` : ''}
                  </span>
                  {!locked && (
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      className="ml-auto hover:text-danger"
                      aria-label={`Drop index ${i.name}`}
                      onClick={() =>
                        change(`Drop index ${i.name}`, {
                          action: 'dropIndex',
                          database: keyspace,
                          name: i.name,
                        })
                      }
                    >
                      <Trash2 />
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>

        {views.length > 0 && (
          <section>
            <h3 className="mb-2 text-xs font-semibold">Materialized views</h3>
            <ul
              aria-label="Materialized views"
              className="divide-y divide-border rounded-lg border border-border bg-surface"
            >
              {views.map((v) => (
                <li key={v.name} className="flex items-center gap-2 px-3 py-1.5 text-xs">
                  <Eye className="size-3.5 text-fg-subtle" />
                  <span className="font-mono">{v.name}</span>
                  <span className="truncate font-mono text-2xs text-fg-muted">{v.whereClause}</span>
                </li>
              ))}
            </ul>
            <p className="mt-1.5 text-2xs text-fg-subtle">
              While views exist, Cassandra does not drop or rename this table's columns, nor drop
              the table.
            </p>
          </section>
        )}

        <section>
          <h3 className="mb-2 text-xs font-semibold">Options</h3>
          <dl
            aria-label="Options"
            className="grid grid-cols-[max-content_1fr] gap-x-6 gap-y-1 text-xs"
          >
            <dt className="text-fg-muted">Default time to live</dt>
            <dd className="font-mono">{duration(table.defaultTimeToLive)}</dd>
            <dt className="text-fg-muted">gc_grace_seconds</dt>
            <dd className="font-mono">
              {table.gcGraceSeconds} ({duration(table.gcGraceSeconds)})
            </dd>
            <dt className="text-fg-muted">Compaction</dt>
            <dd className="font-mono">{table.compaction ?? 'default'}</dd>
            <dt className="text-fg-muted">Compression</dt>
            <dd className="font-mono">{table.compression ? 'on' : 'off'}</dd>
          </dl>
        </section>
      </div>

      {dialog?.kind === 'change' && (
        <ChangeDialog
          title={dialog.title}
          operation={dialog.operation}
          onClose={close}
          onApplied={onChanged}
          className="max-w-xl"
        />
      )}
      {dialog?.kind === 'addColumns' && (
        <AddColumnsDialog objects={objects} table={table} onClose={close} onApplied={onChanged} />
      )}
      {dialog?.kind === 'rename' && (
        <RenameColumnDialog
          objects={objects}
          table={table}
          column={dialog.column}
          onClose={close}
          onApplied={onChanged}
        />
      )}
      {dialog?.kind === 'options' && (
        <TableOptionsDialog
          objects={objects}
          table={table}
          cluster={cluster}
          onClose={close}
          onApplied={onChanged}
        />
      )}
      {dialog?.kind === 'index' && (
        <IndexDialog
          objects={objects}
          cluster={cluster}
          initialTable={table.name}
          initialColumn={dialog.column}
          onClose={close}
          onApplied={onChanged}
        />
      )}
    </div>
  );
}
