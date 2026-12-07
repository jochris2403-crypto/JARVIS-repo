import type {
  AnyManageOperation,
  CassandraClusterInfo,
  CqlKeyspaceObjects,
  CqlTypeInfo,
} from '@jarvis/shared';
import {
  Boxes,
  ChevronDown,
  Eraser,
  Eye,
  FileCode2,
  ListTree,
  MoreHorizontal,
  PencilLine,
  Plus,
  Search,
  Sigma,
  SquareFunction,
  Table2,
  Trash2,
  type LucideIcon,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { DefinitionPanel } from '@/features/schema/definition-panel';
import { schemaObjectPath } from '@/app/paths';
import { structurePath } from '@/features/structure/paths';
import { cn } from '@/lib/utils';
import { ChangeDialog } from '../change-dialog';
import { AlterTypeDialog, IndexDialog, MaterializedViewDialog, TypeDialog } from './cql-forms';

export type CqlObjectKind = 'table' | 'view' | 'index' | 'type' | 'function' | 'aggregate';

const KINDS: readonly CqlObjectKind[] = ['table', 'view', 'index', 'type', 'function', 'aggregate'];
const LABELS: Record<CqlObjectKind, { one: string; many: string; icon: LucideIcon }> = {
  table: { one: 'Table', many: 'Tables', icon: Table2 },
  view: { one: 'Materialized view', many: 'Views', icon: Eye },
  index: { one: 'Index', many: 'Indexes', icon: ListTree },
  type: { one: 'Type', many: 'Types', icon: Boxes },
  function: { one: 'Function', many: 'Functions', icon: SquareFunction },
  aggregate: { one: 'Aggregate', many: 'Aggregates', icon: Sigma },
};

interface Row {
  kind: CqlObjectKind;
  name: string;
  detail: string;
  /** Overloads of functions and aggregates differ by these. */
  argumentTypes?: string[];
  table?: string;
}

const key = (r: Row) => `${r.kind}:${r.name}:${r.argumentTypes?.join(',') ?? ''}`;

function rows(o: CqlKeyspaceObjects): Row[] {
  const keyOf = (columns: { name: string; kind: string }[]) => {
    const partition = columns.filter((c) => c.kind === 'partition_key').map((c) => c.name);
    const clustering = columns.filter((c) => c.kind === 'clustering').map((c) => c.name);
    const pk = partition.length > 1 ? `(${partition.join(', ')})` : (partition[0] ?? '');
    return `PRIMARY KEY (${[pk, ...clustering].join(', ')})`;
  };
  return [
    ...o.tables.map((t) => ({
      kind: 'table' as const,
      name: t.name,
      detail: `${t.columns.length} columns · ${keyOf(t.columns)}`,
    })),
    ...o.views.map((v) => ({
      kind: 'view' as const,
      name: v.name,
      detail: `of ${v.baseTable} · ${keyOf(v.columns)}`,
      table: v.baseTable,
    })),
    ...o.indexes.map((i) => ({
      kind: 'index' as const,
      name: i.name,
      detail: `on ${i.table} (${i.target === 'value' ? i.column : `${i.target}(${i.column})`})${i.className ? ` · ${i.className}` : ''}`,
      table: i.table,
    })),
    ...o.types.map((t) => ({
      kind: 'type' as const,
      name: t.name,
      detail: t.fields.map((f) => `${f.name} ${f.type}`).join(', '),
    })),
    ...o.functions.map((f) => ({
      kind: 'function' as const,
      name: f.name,
      detail: `(${f.argumentTypes.join(', ')}) → ${f.returnType} · ${f.language}`,
      argumentTypes: f.argumentTypes,
    })),
    ...o.aggregates.map((f) => ({
      kind: 'aggregate' as const,
      name: f.name,
      detail: `(${f.argumentTypes.join(', ')}) → ${f.returnType}`,
      argumentTypes: f.argumentTypes,
    })),
  ];
}

type DialogState =
  | { kind: 'change'; title: string; operation: AnyManageOperation }
  | { kind: 'index'; table?: string }
  | { kind: 'view'; table?: string }
  | { kind: 'type' }
  | { kind: 'alterType'; udt: CqlTypeInfo }
  | { kind: 'definition'; object: { kind: 'table' | 'view'; name: string } };

/** Every object of a Cassandra keyspace, searchable and filterable, with its actions. */
export function CqlObjectsPanel({
  objects,
  cluster,
  readOnly,
  onChanged,
}: {
  objects: CqlKeyspaceObjects;
  cluster: CassandraClusterInfo | null;
  readOnly: boolean;
  onChanged: () => void;
}) {
  const navigate = useNavigate();
  const [search, setSearch] = useState('');
  const [kind, setKind] = useState<CqlObjectKind | 'all'>('all');
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const keyspace = objects.keyspace;
  const all = useMemo(() => rows(objects), [objects]);
  const visible = all.filter(
    (r) =>
      (kind === 'all' || r.kind === kind) &&
      (!search.trim() ||
        `${r.name} ${r.detail}`.toLowerCase().includes(search.trim().toLowerCase())),
  );
  const close = () => setDialog(null);
  const change = (title: string, operation: AnyManageOperation) =>
    setDialog({ kind: 'change', title, operation });

  return (
    <section
      aria-label={`Objects in ${keyspace}`}
      className="flex min-w-0 flex-1 flex-col bg-surface"
    >
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border px-3 py-2">
        <div className="relative w-64">
          <Search className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-fg-subtle" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search names and definitions"
            aria-label="Search objects"
            className="h-7 pl-7 text-xs"
          />
        </div>
        <div role="radiogroup" aria-label="Object kind" className="flex flex-wrap gap-1">
          {(['all', ...KINDS] as const).map((k) => {
            const selected = kind === k;
            const count = k === 'all' ? all.length : all.filter((r) => r.kind === k).length;
            return (
              <button
                key={k}
                type="button"
                role="radio"
                aria-checked={selected}
                onClick={() => setKind(k)}
                className={cn(
                  'inline-flex h-6 items-center gap-1 rounded-sm border px-2 text-xs transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
                  selected
                    ? 'border-accent/40 bg-accent-muted text-accent'
                    : 'border-border text-fg-muted hover:text-fg',
                )}
              >
                {k === 'all' ? 'All' : LABELS[k].many}
                <span className="font-mono text-2xs tabular-nums opacity-80">{count}</span>
              </button>
            );
          })}
        </div>
        {!readOnly && !objects.system && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button size="xs" variant="primary" className="ml-auto">
                <Plus /> Create <ChevronDown />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={() => void navigate(structurePath(null, 'create'))}>
                <Table2 /> Table…
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={objects.tables.length === 0}
                onSelect={() => setDialog({ kind: 'index' })}
              >
                <ListTree /> Secondary index…
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={objects.tables.length === 0}
                onSelect={() => setDialog({ kind: 'view' })}
              >
                <Eye /> Materialized view…
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setDialog({ kind: 'type' })}>
                <Boxes /> User-defined type…
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-auto">
        {visible.length === 0 ? (
          <p className="px-4 py-8 text-center text-xs text-fg-muted">
            {all.length === 0
              ? `${keyspace} has no tables, views, indexes or types yet.`
              : 'No objects match the search and filter.'}
          </p>
        ) : (
          <table aria-label="Keyspace objects" className="w-full text-left text-xs">
            <thead className="sticky top-0 z-10 bg-surface">
              <tr className="border-b border-border text-2xs tracking-wide text-fg-subtle uppercase">
                <th scope="col" className="px-3 py-1.5 pl-4 font-medium">
                  Name
                </th>
                <th scope="col" className="px-3 py-1.5 font-medium">
                  Kind
                </th>
                <th scope="col" className="px-3 py-1.5 font-medium">
                  Details
                </th>
                <th scope="col" className="w-10 px-3 py-1.5">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {visible.map((row) => {
                const Icon = LABELS[row.kind].icon;
                return (
                  <tr key={key(row)} className="hover:bg-surface-hover">
                    <th scope="row" className="max-w-64 px-3 py-1.5 pl-4 font-normal">
                      {row.kind === 'table' || row.kind === 'view' ? (
                        // Tables and materialized views open in Schematics.
                        <button
                          type="button"
                          onClick={() =>
                            void navigate(
                              schemaObjectPath({
                                kind: row.kind === 'table' ? 'table' : 'view',
                                name: row.name,
                              }),
                            )
                          }
                          className="flex max-w-full items-center gap-2 font-mono text-fg hover:text-accent hover:underline"
                        >
                          <Icon className="size-3.5 shrink-0 text-fg-subtle" />
                          <span className="truncate">{row.name}</span>
                        </button>
                      ) : (
                        <span className="flex items-center gap-2 font-mono text-fg">
                          <Icon className="size-3.5 shrink-0 text-fg-subtle" />
                          <span className="truncate">{row.name}</span>
                        </span>
                      )}
                    </th>
                    <td className="px-3 py-1.5">
                      <Badge tone={row.kind === 'table' ? 'neutral' : 'accent'}>
                        {LABELS[row.kind].one}
                      </Badge>
                    </td>
                    <td className="max-w-[36rem] truncate px-3 py-1.5 font-mono text-2xs text-fg-muted">
                      {row.detail}
                    </td>
                    <td className="px-2 py-1">
                      <RowActions
                        row={row}
                        readOnly={readOnly || objects.system}
                        keyspace={keyspace}
                        onNavigate={(path) => void navigate(path)}
                        onDialog={setDialog}
                        onChange={change}
                        types={objects.types}
                      />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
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
      {dialog?.kind === 'index' && (
        <IndexDialog
          objects={objects}
          cluster={cluster}
          initialTable={dialog.table}
          onClose={close}
          onApplied={onChanged}
        />
      )}
      {dialog?.kind === 'view' && (
        <MaterializedViewDialog
          objects={objects}
          cluster={cluster}
          initialTable={dialog.table}
          onClose={close}
          onApplied={onChanged}
        />
      )}
      {dialog?.kind === 'type' && (
        <TypeDialog objects={objects} onClose={close} onApplied={onChanged} />
      )}
      {dialog?.kind === 'alterType' && (
        <AlterTypeDialog objects={objects} udt={dialog.udt} onClose={close} onApplied={onChanged} />
      )}
      {dialog?.kind === 'definition' && (
        <Dialog open onOpenChange={(open) => !open && close()}>
          <DialogContent className="top-[8%] max-w-3xl">
            <DialogHeader>
              <DialogTitle className="font-mono">{dialog.object.name}</DialogTitle>
              <DialogDescription>Definition rebuilt from system_schema.</DialogDescription>
            </DialogHeader>
            <div className="max-h-[65vh] overflow-auto">
              <DefinitionPanel object={dialog.object} />
            </div>
          </DialogContent>
        </Dialog>
      )}
    </section>
  );
}

function RowActions({
  row,
  readOnly,
  keyspace,
  types,
  onNavigate,
  onDialog,
  onChange,
}: {
  row: Row;
  readOnly: boolean;
  keyspace: string;
  types: CqlTypeInfo[];
  onNavigate: (path: string) => void;
  onDialog: (dialog: DialogState) => void;
  onChange: (title: string, operation: AnyManageOperation) => void;
}) {
  const { kind, name } = row;
  const database = keyspace;
  const signature = row.argumentTypes ? `(${row.argumentTypes.join(', ')})` : '';
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon-xs" aria-label={`Actions for ${name}${signature}`}>
          <MoreHorizontal />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-52">
        <DropdownMenuLabel className="font-mono">
          {name}
          {signature}
        </DropdownMenuLabel>
        {kind === 'table' && (
          <>
            <DropdownMenuItem onSelect={() => onNavigate(structurePath(name))}>
              <Table2 /> Open
            </DropdownMenuItem>
            <DropdownMenuItem
              onSelect={() => onDialog({ kind: 'definition', object: { kind: 'table', name } })}
            >
              <FileCode2 /> Show CREATE TABLE
            </DropdownMenuItem>
            {!readOnly && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={() => onDialog({ kind: 'index', table: name })}>
                  <ListTree /> Add index…
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => onDialog({ kind: 'view', table: name })}>
                  <Eye /> Add materialized view…
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  destructive
                  onSelect={() =>
                    onChange(`Truncate table ${name}`, {
                      action: 'truncateCqlTable',
                      database,
                      table: name,
                    })
                  }
                >
                  <Eraser /> Truncate…
                </DropdownMenuItem>
                <DropdownMenuItem
                  destructive
                  onSelect={() =>
                    onChange(`Drop table ${name}`, {
                      action: 'dropCqlTable',
                      database,
                      table: name,
                    })
                  }
                >
                  <Trash2 /> Drop…
                </DropdownMenuItem>
              </>
            )}
          </>
        )}
        {kind === 'view' && (
          <>
            <DropdownMenuItem
              onSelect={() => onDialog({ kind: 'definition', object: { kind: 'view', name } })}
            >
              <FileCode2 /> Show definition
            </DropdownMenuItem>
            {!readOnly && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  destructive
                  onSelect={() =>
                    onChange(`Drop materialized view ${name}`, {
                      action: 'dropMaterializedView',
                      database,
                      name,
                    })
                  }
                >
                  <Trash2 /> Drop…
                </DropdownMenuItem>
              </>
            )}
          </>
        )}
        {kind === 'index' && (
          <>
            {row.table && (
              <DropdownMenuItem onSelect={() => onNavigate(structurePath(row.table!))}>
                <Table2 /> Open table structure
              </DropdownMenuItem>
            )}
            {!readOnly && (
              <DropdownMenuItem
                destructive
                onSelect={() =>
                  onChange(`Drop index ${name}`, { action: 'dropIndex', database, name })
                }
              >
                <Trash2 /> Drop…
              </DropdownMenuItem>
            )}
          </>
        )}
        {kind === 'type' && !readOnly && (
          <>
            <DropdownMenuItem
              onSelect={() => {
                const udt = types.find((t) => t.name === name);
                if (udt) onDialog({ kind: 'alterType', udt });
              }}
            >
              <PencilLine /> Add or rename a field…
            </DropdownMenuItem>
            <DropdownMenuItem
              destructive
              onSelect={() => onChange(`Drop type ${name}`, { action: 'dropType', database, name })}
            >
              <Trash2 /> Drop…
            </DropdownMenuItem>
          </>
        )}
        {(kind === 'function' || kind === 'aggregate') && !readOnly && (
          <DropdownMenuItem
            destructive
            onSelect={() =>
              onChange(`Drop ${kind} ${name}${signature}`, {
                action: kind === 'function' ? 'dropFunction' : 'dropAggregate',
                database,
                name,
                argumentTypes: row.argumentTypes,
              })
            }
          >
            <Trash2 /> Drop…
          </DropdownMenuItem>
        )}
        {(kind === 'type' || kind === 'function' || kind === 'aggregate') && readOnly && (
          <DropdownMenuItem disabled>Read-only: no actions</DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
