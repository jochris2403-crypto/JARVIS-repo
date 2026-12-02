import type { ColumnInfo, DatabaseSchema, IndexKind, TableInfo } from '@jarvis/shared';
import {
  FileCode2,
  KeyRound,
  Link2,
  Pencil,
  Plus,
  ShieldCheck,
  Table2,
  Trash2,
  TextCursorInput,
} from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { dataPath } from '@/features/data/paths';
import { DefinitionPanel } from '@/features/schema/definition-panel';
import { formatCount } from '@/lib/utils';
import { selectActiveProfile, useConnectionStore } from '@/stores/connection-store';
import { structurePath } from './paths';
import {
  ColumnDialog,
  DropDialog,
  ForeignKeyDialog,
  IndexDialog,
  PrimaryKeyDialog,
  RenameColumnDialog,
} from './structure-dialogs';

type DialogState =
  | { kind: 'addColumn' }
  | { kind: 'modifyColumn'; column: ColumnInfo }
  | { kind: 'renameColumn'; column: ColumnInfo }
  | { kind: 'dropColumn'; column: ColumnInfo }
  | { kind: 'addIndex'; indexKind: IndexKind }
  | { kind: 'dropIndex'; name: string }
  | { kind: 'setPrimaryKey' }
  | { kind: 'dropPrimaryKey' }
  | { kind: 'addForeignKey' }
  | { kind: 'dropForeignKey'; name: string }
  | { kind: 'dropCheck'; name: string };

function Th({ children, className }: { children?: ReactNode; className?: string }) {
  return <th className={`px-3 py-1.5 text-left font-medium ${className ?? ''}`}>{children}</th>;
}

function Toolbar({ children }: { children: ReactNode }) {
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-border bg-surface px-3 py-1.5">
      {children}
    </div>
  );
}

function IconAction({
  label,
  onClick,
  disabled,
  danger,
  children,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  danger?: boolean;
  children: ReactNode;
}) {
  return (
    <Button
      size="icon-xs"
      variant="ghost"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className={danger ? 'hover:text-danger' : undefined}
    >
      {children}
    </Button>
  );
}

const emptyRow = (cols: number, text: string) => (
  <tr>
    <td colSpan={cols} className="px-3 py-4 text-center text-fg-muted">
      {text}
    </td>
  </tr>
);

/** One table's structure: columns, indexes and keys, foreign keys, checks and its DDL. */
export function TableStructure({ schema, table }: { schema: DatabaseSchema; table: TableInfo }) {
  const navigate = useNavigate();
  const readOnly = useConnectionStore(selectActiveProfile)?.readOnly ?? false;
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const [tab, setTab] = useState('columns');
  const close = () => setDialog(null);
  const primary = table.indexes.find((i) => i.primary);
  const incoming = schema.tables.flatMap((t) =>
    t.foreignKeys
      .filter((fk) => fk.referencedTable === table.name && fk.referencedSchema === schema.database)
      .map((fk) => ({ table: t.name, fk })),
  );
  const writeTitle = readOnly ? 'This connection is read-only' : undefined;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 border-b border-border bg-surface px-3 py-2 text-xs">
        <span className="font-mono font-semibold">{table.name}</span>
        <span className="text-fg-muted">
          <span className="font-mono text-fg">{table.columns.length}</span> columns
        </span>
        {table.engine && <span className="text-fg-muted">{table.engine}</span>}
        {table.collation && <span className="font-mono text-fg-muted">{table.collation}</span>}
        {table.rowEstimate !== null && (
          <span className="text-fg-muted">≈ {formatCount(table.rowEstimate)} rows</span>
        )}
        {table.comment && <span className="truncate text-fg-subtle">“{table.comment}”</span>}
        <div className="ml-auto flex items-center gap-1">
          <Button size="xs" variant="ghost" onClick={() => void navigate(dataPath(table.name))}>
            <Table2 /> Browse data
          </Button>
          <Button
            size="xs"
            variant="ghost"
            disabled={readOnly}
            title={writeTitle}
            onClick={() => void navigate(structurePath(table.name, 'rename'))}
          >
            <TextCursorInput /> Rename
          </Button>
          <Button
            size="xs"
            variant="ghost"
            className="hover:text-danger"
            disabled={readOnly}
            title={writeTitle}
            onClick={() => void navigate(structurePath(table.name, 'drop'))}
          >
            <Trash2 /> Drop table
          </Button>
        </div>
      </div>

      <Tabs value={tab} onValueChange={setTab} className="flex min-h-0 flex-1 flex-col">
        <TabsList className="bg-surface">
          <TabsTrigger value="columns">Columns ({table.columns.length})</TabsTrigger>
          <TabsTrigger value="indexes">
            <KeyRound /> Indexes & keys ({table.indexes.length})
          </TabsTrigger>
          <TabsTrigger value="foreign-keys">
            <Link2 /> Foreign keys ({table.foreignKeys.length})
          </TabsTrigger>
          <TabsTrigger value="checks">
            <ShieldCheck /> Checks ({table.checks.length})
          </TabsTrigger>
          <TabsTrigger value="ddl">
            <FileCode2 /> CREATE TABLE
          </TabsTrigger>
        </TabsList>

        <TabsContent value="columns" className="flex flex-col">
          <Toolbar>
            <Button
              size="sm"
              disabled={readOnly}
              title={writeTitle}
              onClick={() => setDialog({ kind: 'addColumn' })}
            >
              <Plus /> Add column
            </Button>
          </Toolbar>
          <table aria-label="Columns" className="w-full text-xs">
            <thead className="sticky top-0 bg-surface text-2xs text-fg-muted">
              <tr className="border-b border-border">
                <Th className="w-8">#</Th>
                <Th>Name</Th>
                <Th>Type</Th>
                <Th>Null</Th>
                <Th>Default</Th>
                <Th>Extra</Th>
                <Th>Comment</Th>
                <Th className="w-24" />
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {table.columns.map((c, i) => (
                <tr key={c.name} className="hover:bg-surface-hover">
                  <td className="px-3 py-1 font-mono text-fg-subtle tabular-nums">{i + 1}</td>
                  <td className="px-3 py-1 font-mono">
                    <span className="inline-flex items-center gap-1">
                      {c.isPrimaryKey && (
                        <KeyRound className="size-3 text-warning" aria-label="Primary key" />
                      )}
                      {c.name}
                    </span>
                  </td>
                  <td className="px-3 py-1 font-mono text-accent">{c.columnType}</td>
                  <td className="px-3 py-1 text-fg-muted">{c.nullable ? 'YES' : 'NO'}</td>
                  <td className="px-3 py-1 font-mono text-fg-muted">
                    {c.defaultValue ?? (
                      <span className="text-fg-subtle">{c.nullable ? 'NULL' : '—'}</span>
                    )}
                  </td>
                  <td className="px-3 py-1 text-fg-muted">{c.extra}</td>
                  <td className="max-w-64 truncate px-3 py-1 text-fg-muted" title={c.comment}>
                    {c.comment}
                  </td>
                  <td className="px-2 py-0.5 text-right whitespace-nowrap">
                    <IconAction
                      label={`Edit column ${c.name}`}
                      disabled={readOnly || c.generated}
                      onClick={() => setDialog({ kind: 'modifyColumn', column: c })}
                    >
                      <Pencil />
                    </IconAction>
                    <IconAction
                      label={`Rename column ${c.name}`}
                      disabled={readOnly}
                      onClick={() => setDialog({ kind: 'renameColumn', column: c })}
                    >
                      <TextCursorInput />
                    </IconAction>
                    <IconAction
                      label={`Drop column ${c.name}`}
                      danger
                      disabled={readOnly || table.columns.length === 1}
                      onClick={() => setDialog({ kind: 'dropColumn', column: c })}
                    >
                      <Trash2 />
                    </IconAction>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TabsContent>

        <TabsContent value="indexes" className="flex flex-col">
          <Toolbar>
            <Button
              size="sm"
              disabled={readOnly}
              title={writeTitle}
              onClick={() => setDialog({ kind: 'addIndex', indexKind: 'index' })}
            >
              <Plus /> Add index
            </Button>
            <Button
              size="sm"
              disabled={readOnly}
              title={writeTitle}
              onClick={() => setDialog({ kind: 'addIndex', indexKind: 'unique' })}
            >
              <Plus /> Add unique constraint
            </Button>
            <Button
              size="sm"
              disabled={readOnly}
              title={writeTitle}
              onClick={() => setDialog({ kind: 'setPrimaryKey' })}
            >
              <KeyRound /> {primary ? 'Change primary key' : 'Add primary key'}
            </Button>
          </Toolbar>
          <table aria-label="Indexes" className="w-full text-xs">
            <thead className="sticky top-0 bg-surface text-2xs text-fg-muted">
              <tr className="border-b border-border">
                <Th>Name</Th>
                <Th>Kind</Th>
                <Th>Columns</Th>
                <Th>Method</Th>
                <Th className="w-12" />
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {table.indexes.length === 0 && emptyRow(5, 'This table has no indexes.')}
              {table.indexes.map((index) => (
                <tr key={index.name} className="hover:bg-surface-hover">
                  <td className="px-3 py-1 font-mono">{index.name}</td>
                  <td className="px-3 py-1">
                    {index.primary ? (
                      <Badge tone="warning">Primary</Badge>
                    ) : index.type === 'FULLTEXT' ? (
                      <Badge tone="accent">Full-text</Badge>
                    ) : index.unique ? (
                      <Badge tone="accent">Unique</Badge>
                    ) : (
                      <Badge>Index</Badge>
                    )}
                  </td>
                  <td className="px-3 py-1 font-mono text-fg-muted">
                    {index.columns
                      .map((c) => (c.name ?? '(expression)') + (c.subPart ? `(${c.subPart})` : ''))
                      .join(', ')}
                  </td>
                  <td className="px-3 py-1 text-fg-muted">{index.type}</td>
                  <td className="px-2 py-0.5 text-right">
                    <IconAction
                      label={index.primary ? 'Drop primary key' : `Drop index ${index.name}`}
                      danger
                      disabled={readOnly}
                      onClick={() =>
                        setDialog(
                          index.primary
                            ? { kind: 'dropPrimaryKey' }
                            : { kind: 'dropIndex', name: index.name },
                        )
                      }
                    >
                      <Trash2 />
                    </IconAction>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TabsContent>

        <TabsContent value="foreign-keys" className="flex flex-col">
          <Toolbar>
            <Button
              size="sm"
              disabled={readOnly}
              title={writeTitle}
              onClick={() => setDialog({ kind: 'addForeignKey' })}
            >
              <Plus /> Add foreign key
            </Button>
          </Toolbar>
          <table aria-label="Foreign keys" className="w-full text-xs">
            <thead className="sticky top-0 bg-surface text-2xs text-fg-muted">
              <tr className="border-b border-border">
                <Th>Name</Th>
                <Th>Columns</Th>
                <Th>References</Th>
                <Th>On delete</Th>
                <Th>On update</Th>
                <Th className="w-12" />
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {table.foreignKeys.length === 0 &&
                emptyRow(6, 'This table references no other table.')}
              {table.foreignKeys.map((fk) => (
                <tr key={fk.name} className="hover:bg-surface-hover">
                  <td className="px-3 py-1 font-mono">{fk.name}</td>
                  <td className="px-3 py-1 font-mono text-fg-muted">{fk.columns.join(', ')}</td>
                  <td className="px-3 py-1 font-mono text-fg-muted">
                    {fk.referencedSchema !== schema.database && `${fk.referencedSchema}.`}
                    {fk.referencedTable} ({fk.referencedColumns.join(', ')})
                  </td>
                  <td className="px-3 py-1 text-fg-muted">{fk.onDelete}</td>
                  <td className="px-3 py-1 text-fg-muted">{fk.onUpdate}</td>
                  <td className="px-2 py-0.5 text-right">
                    <IconAction
                      label={`Drop foreign key ${fk.name}`}
                      danger
                      disabled={readOnly}
                      onClick={() => setDialog({ kind: 'dropForeignKey', name: fk.name })}
                    >
                      <Trash2 />
                    </IconAction>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {incoming.length > 0 && (
            <div className="border-t border-border px-3 py-2 text-xs">
              <h3 className="mb-1 text-2xs font-medium text-fg-muted">Referenced by</h3>
              <ul className="space-y-0.5">
                {incoming.map(({ table: child, fk }) => (
                  <li key={`${child}:${fk.name}`} className="font-mono text-fg-muted">
                    <button
                      type="button"
                      className="text-accent hover:underline"
                      onClick={() => void navigate(structurePath(child))}
                    >
                      {child}
                    </button>{' '}
                    ({fk.columns.join(', ')}) → ({fk.referencedColumns.join(', ')}) · {fk.name}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </TabsContent>

        <TabsContent value="checks" className="flex flex-col">
          <p className="border-b border-border bg-surface px-3 py-1.5 text-2xs text-fg-subtle">
            A CHECK condition is an SQL expression, which JARVIS does not accept from the browser
            for structural changes. Write new ones in the SQL editor; existing ones can be dropped
            here.
          </p>
          <table aria-label="Checks" className="w-full text-xs">
            <thead className="sticky top-0 bg-surface text-2xs text-fg-muted">
              <tr className="border-b border-border">
                <Th>Name</Th>
                <Th>Condition</Th>
                <Th>Enforced</Th>
                <Th className="w-12" />
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {table.checks.length === 0 && emptyRow(4, 'This table has no CHECK constraints.')}
              {table.checks.map((check) => (
                <tr key={check.name} className="hover:bg-surface-hover">
                  <td className="px-3 py-1 font-mono">{check.name}</td>
                  <td className="px-3 py-1 font-mono text-fg-muted">{check.clause}</td>
                  <td className="px-3 py-1 text-fg-muted">{check.enforced ? 'Yes' : 'No'}</td>
                  <td className="px-2 py-0.5 text-right">
                    <IconAction
                      label={`Drop check ${check.name}`}
                      danger
                      disabled={readOnly}
                      onClick={() => setDialog({ kind: 'dropCheck', name: check.name })}
                    >
                      <Trash2 />
                    </IconAction>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TabsContent>

        <TabsContent value="ddl">
          <DefinitionPanel object={{ kind: 'table', name: table.name }} />
        </TabsContent>
      </Tabs>

      {dialog?.kind === 'addColumn' && <ColumnDialog table={table} onClose={close} />}
      {dialog?.kind === 'modifyColumn' && (
        <ColumnDialog table={table} column={dialog.column} onClose={close} />
      )}
      {dialog?.kind === 'renameColumn' && (
        <RenameColumnDialog table={table} column={dialog.column} onClose={close} />
      )}
      {dialog?.kind === 'dropColumn' && (
        <DropDialog
          title={`Drop column ${dialog.column.name}`}
          change={{ kind: 'dropColumn', table: table.name, column: dialog.column.name }}
          applyLabel="Drop column"
          onClose={close}
        />
      )}
      {dialog?.kind === 'addIndex' && (
        <IndexDialog table={table} kind={dialog.indexKind} onClose={close} />
      )}
      {dialog?.kind === 'dropIndex' && (
        <DropDialog
          title={`Drop index ${dialog.name}`}
          change={{ kind: 'dropIndex', table: table.name, name: dialog.name }}
          applyLabel="Drop index"
          onClose={close}
        />
      )}
      {dialog?.kind === 'setPrimaryKey' && <PrimaryKeyDialog table={table} onClose={close} />}
      {dialog?.kind === 'dropPrimaryKey' && (
        <DropDialog
          title={`Drop the primary key of ${table.name}`}
          change={{ kind: 'dropPrimaryKey', table: table.name }}
          applyLabel="Drop primary key"
          onClose={close}
        />
      )}
      {dialog?.kind === 'addForeignKey' && (
        <ForeignKeyDialog table={table} schema={schema} onClose={close} />
      )}
      {dialog?.kind === 'dropForeignKey' && (
        <DropDialog
          title={`Drop foreign key ${dialog.name}`}
          change={{ kind: 'dropForeignKey', table: table.name, name: dialog.name }}
          applyLabel="Drop foreign key"
          onClose={close}
        />
      )}
      {dialog?.kind === 'dropCheck' && (
        <DropDialog
          title={`Drop check ${dialog.name}`}
          change={{ kind: 'dropCheck', table: table.name, name: dialog.name }}
          applyLabel="Drop check"
          onClose={close}
        />
      )}
    </div>
  );
}
