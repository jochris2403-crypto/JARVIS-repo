import type { DatabaseSchema, ManageOperation, SchemaObjectKind } from '@jarvis/shared';
import {
  ChevronDown,
  Copy,
  Eraser,
  Eye,
  FileCode2,
  MoreHorizontal,
  PencilLine,
  Plus,
  Search,
  SquareFunction,
  Table2,
  Trash2,
  Workflow,
  Zap,
  type LucideIcon,
  ArrowDown,
  ArrowUp,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router';
import { schemaObjectPath } from '@/app/paths';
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
import { KIND_LABELS } from '@/features/explorer/tree-model';
import { DefinitionPanel } from '@/features/schema/definition-panel';
import { cn, formatBytes, formatCount } from '@/lib/utils';
import { ChangeDialog } from './change-dialog';
import { NameDialog, RoutineDialog, TriggerDialog, ViewDialog } from './forms';
import { objectRows, type ObjectRow } from './object-rows';
import { structurePaths } from './paths';

const KIND_ICONS: Record<SchemaObjectKind, LucideIcon> = {
  table: Table2,
  view: Eye,
  procedure: Workflow,
  function: SquareFunction,
  trigger: Zap,
};

const KINDS: readonly SchemaObjectKind[] = ['table', 'view', 'procedure', 'function', 'trigger'];

type SortKey = 'name' | 'kind' | 'rows' | 'size';

function sortValue(row: ObjectRow, key: SortKey): string | number {
  if (key === 'name') return row.name.toLowerCase();
  if (key === 'kind') return KINDS.indexOf(row.kind);
  if (key === 'rows') return row.rows ?? -1;
  return row.size ?? -1;
}

/** A column header that sorts the list; numbers sort largest first on the first click. */
function SortHeader({
  label,
  sortKey,
  sort,
  onSort,
  numeric,
  className,
}: {
  label: string;
  sortKey: SortKey;
  sort: { key: SortKey; descending: boolean };
  onSort: (key: SortKey) => void;
  numeric?: boolean;
  className?: string;
}) {
  const active = sort.key === sortKey;
  const Arrow = sort.descending ? ArrowDown : ArrowUp;
  return (
    <th
      scope="col"
      aria-sort={active ? (sort.descending ? 'descending' : 'ascending') : 'none'}
      className={cn('px-3 py-1.5 font-medium', numeric && 'text-right', className)}
    >
      <button
        type="button"
        onClick={() => onSort(sortKey)}
        className={cn(
          'inline-flex items-center gap-1 tracking-wide uppercase hover:text-fg',
          active && 'text-fg',
        )}
      >
        {label}
        {active && <Arrow className="size-3" />}
      </button>
    </th>
  );
}

type DialogState =
  | { kind: 'change'; title: string; operation: ManageOperation }
  | { kind: 'createView' }
  | { kind: 'createRoutine'; routine: 'procedure' | 'function' }
  | { kind: 'createTrigger'; table?: string }
  | { kind: 'renameView'; name: string }
  | { kind: 'copyTable'; name: string }
  | { kind: 'definition'; object: { kind: SchemaObjectKind; name: string } };

/** Every object in the active database (schema), searchable, filterable and sortable, with its actions. */
export function ObjectsPanel({ schema, readOnly }: { schema: DatabaseSchema; readOnly: boolean }) {
  const navigate = useNavigate();
  const [search, setSearch] = useState('');
  const [kind, setKind] = useState<SchemaObjectKind | 'all'>('all');
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const [sort, setSort] = useState<{ key: SortKey; descending: boolean }>({
    key: 'name',
    descending: false,
  });
  const database = schema.database;

  const all = useMemo(() => objectRows(schema), [schema]);
  const counts = useMemo(() => {
    const result = Object.fromEntries(KINDS.map((k) => [k, 0])) as Record<SchemaObjectKind, number>;
    for (const row of all) result[row.kind] += 1;
    return result;
  }, [all]);
  const visible = useMemo(() => {
    const needle = search.trim().toLowerCase();
    const direction = sort.descending ? -1 : 1;
    return all
      .filter(
        (r) =>
          (kind === 'all' || r.kind === kind) &&
          (!needle ||
            r.name.toLowerCase().includes(needle) ||
            r.extra.toLowerCase().includes(needle)),
      )
      .sort((a, b) => {
        const x = sortValue(a, sort.key);
        const y = sortValue(b, sort.key);
        if (x < y) return -direction;
        if (x > y) return direction;
        return a.name.localeCompare(b.name);
      });
  }, [all, kind, search, sort]);
  const toggleSort = (key: SortKey) =>
    setSort((s) => ({
      key,
      descending: s.key === key ? !s.descending : key === 'rows' || key === 'size',
    }));

  const close = () => setDialog(null);
  const change = (title: string, operation: ManageOperation) =>
    setDialog({ kind: 'change', title, operation });

  return (
    <section
      aria-label={`Objects in ${database}`}
      className="flex min-w-0 flex-1 flex-col bg-surface"
    >
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border px-3 py-2">
        <div className="relative w-64">
          <Search className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-fg-subtle" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search names, columns, comments"
            aria-label="Search objects"
            className="h-7 pl-7 text-xs"
          />
        </div>
        <div role="radiogroup" aria-label="Object kind" className="flex flex-wrap gap-1">
          {(['all', ...KINDS] as const).map((k) => {
            const selected = kind === k;
            const count = k === 'all' ? all.length : counts[k];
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
                {k === 'all'
                  ? 'All'
                  : KIND_LABELS[k].many.replace('Stored procedures', 'Procedures')}
                <span className="font-mono text-2xs tabular-nums opacity-80">{count}</span>
              </button>
            );
          })}
        </div>
        {!readOnly && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button size="xs" variant="primary" className="ml-auto">
                <Plus /> Create <ChevronDown />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={() => void navigate(structurePaths.create())}>
                <Table2 /> Table…
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setDialog({ kind: 'createView' })}>
                <Eye /> View…
              </DropdownMenuItem>
              <DropdownMenuItem
                onSelect={() => setDialog({ kind: 'createRoutine', routine: 'procedure' })}
              >
                <Workflow /> Stored procedure…
              </DropdownMenuItem>
              <DropdownMenuItem
                onSelect={() => setDialog({ kind: 'createRoutine', routine: 'function' })}
              >
                <SquareFunction /> Function…
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={counts.table === 0}
                onSelect={() => setDialog({ kind: 'createTrigger' })}
              >
                <Zap /> Trigger…
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-auto">
        {visible.length === 0 ? (
          <p className="px-4 py-8 text-center text-xs text-fg-muted">
            {all.length === 0
              ? `${database} has no tables, views, routines or triggers yet.`
              : 'No objects match the search and filter.'}
          </p>
        ) : (
          <table aria-label="Objects" className="w-full text-left text-xs">
            <thead className="sticky top-0 z-10 bg-surface">
              <tr className="border-b border-border text-2xs tracking-wide text-fg-subtle uppercase">
                <SortHeader
                  label="Name"
                  sortKey="name"
                  sort={sort}
                  onSort={toggleSort}
                  className="pl-4"
                />
                <SortHeader label="Kind" sortKey="kind" sort={sort} onSort={toggleSort} />
                <th scope="col" className="px-3 py-1.5 font-medium">
                  Details
                </th>
                <SortHeader
                  label="Rows (est.)"
                  sortKey="rows"
                  sort={sort}
                  onSort={toggleSort}
                  numeric
                />
                <SortHeader label="Size" sortKey="size" sort={sort} onSort={toggleSort} numeric />
                <th scope="col" className="w-10 px-3 py-1.5">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {visible.map((row) => {
                const Icon = KIND_ICONS[row.kind];
                return (
                  <tr key={`${row.kind}:${row.name}`} className="hover:bg-surface-hover">
                    <th scope="row" className="max-w-64 px-3 py-1.5 pl-4 font-normal">
                      <button
                        type="button"
                        onClick={() =>
                          void navigate(schemaObjectPath({ kind: row.kind, name: row.name }))
                        }
                        className="flex max-w-full items-center gap-2 font-mono text-fg hover:text-accent hover:underline"
                      >
                        <Icon className="size-3.5 shrink-0 text-fg-subtle" />
                        <span className="truncate">{row.name}</span>
                      </button>
                    </th>
                    <td className="px-3 py-1.5">
                      <Badge tone={row.kind === 'table' ? 'neutral' : 'accent'}>
                        {KIND_LABELS[row.kind].one.replace('Stored procedure', 'Procedure')}
                      </Badge>
                    </td>
                    <td className="max-w-96 truncate px-3 py-1.5 font-mono text-2xs text-fg-muted">
                      {row.detail}
                    </td>
                    <td className="px-3 py-1.5 text-right font-mono text-fg-muted tabular-nums">
                      {row.rows === null ? '' : `~${formatCount(row.rows)}`}
                    </td>
                    <td className="px-3 py-1.5 text-right font-mono text-fg-muted tabular-nums">
                      {row.size === null ? '' : formatBytes(row.size)}
                    </td>
                    <td className="px-2 py-1">
                      <RowActions
                        row={row}
                        readOnly={readOnly}
                        onNavigate={(path) => void navigate(path)}
                        onDialog={setDialog}
                        onChange={change}
                        database={database}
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
          className="max-w-xl"
        />
      )}
      {dialog?.kind === 'createView' && <ViewDialog database={database} onClose={close} />}
      {dialog?.kind === 'createRoutine' && (
        <RoutineDialog database={database} kind={dialog.routine} onClose={close} />
      )}
      {dialog?.kind === 'createTrigger' && (
        <TriggerDialog schema={schema} initialTable={dialog.table} onClose={close} />
      )}
      {dialog?.kind === 'renameView' && (
        <NameDialog
          title={`Rename view ${dialog.name}`}
          description="RENAME TABLE keeps the view's definition under the new name."
          label="New name"
          initial={dialog.name}
          build={(newName) => ({ action: 'renameView', database, name: dialog.name, newName })}
          onClose={close}
        />
      )}
      {dialog?.kind === 'copyTable' && (
        <NameDialog
          title={`Copy structure of ${dialog.name}`}
          description="CREATE TABLE … LIKE: an empty table with the same columns, indexes and options."
          label="New table name"
          initial={`${dialog.name}_copy`.slice(0, 64)}
          build={(newName) => ({ action: 'copyTable', database, table: dialog.name, newName })}
          onClose={close}
        />
      )}
      {dialog?.kind === 'definition' && (
        <Dialog open onOpenChange={(open) => !open && close()}>
          <DialogContent className="top-[8%] max-w-3xl">
            <DialogHeader>
              <DialogTitle className="font-mono">{dialog.object.name}</DialogTitle>
              <DialogDescription>
                {KIND_LABELS[dialog.object.kind].one} definition, read live from MySQL.
              </DialogDescription>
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
  database,
  onNavigate,
  onDialog,
  onChange,
}: {
  row: ObjectRow;
  readOnly: boolean;
  database: string;
  onNavigate: (path: string) => void;
  onDialog: (dialog: DialogState) => void;
  onChange: (title: string, operation: ManageOperation) => void;
}) {
  const { kind, name } = row;
  const definition = () => onDialog({ kind: 'definition', object: { kind, name } });
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon-xs" aria-label={`Actions for ${name}`}>
          <MoreHorizontal />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-52">
        <DropdownMenuLabel className="font-mono">{name}</DropdownMenuLabel>
        {kind === 'table' && (
          <>
            <DropdownMenuItem onSelect={() => onNavigate(structurePaths.open(name))}>
              <Table2 /> Open
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={definition}>
              <FileCode2 /> Show CREATE TABLE
            </DropdownMenuItem>
            {!readOnly && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={() => onNavigate(structurePaths.rename(name))}>
                  <PencilLine /> Rename…
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => onDialog({ kind: 'copyTable', name })}>
                  <Copy /> Copy structure…
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => onDialog({ kind: 'createTrigger', table: name })}>
                  <Zap /> Add trigger…
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  destructive
                  onSelect={() =>
                    onChange(`Truncate table ${name}`, {
                      action: 'truncateTable',
                      database,
                      table: name,
                    })
                  }
                >
                  <Eraser /> Truncate…
                </DropdownMenuItem>
                <DropdownMenuItem
                  destructive
                  onSelect={() => onNavigate(structurePaths.drop(name))}
                >
                  <Trash2 /> Drop…
                </DropdownMenuItem>
              </>
            )}
          </>
        )}
        {kind !== 'table' && (
          <DropdownMenuItem onSelect={definition}>
            <FileCode2 /> Show definition
          </DropdownMenuItem>
        )}
        {kind === 'view' && !readOnly && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => onDialog({ kind: 'renameView', name })}>
              <PencilLine /> Rename…
            </DropdownMenuItem>
            <DropdownMenuItem
              destructive
              onSelect={() => onChange(`Drop view ${name}`, { action: 'dropView', database, name })}
            >
              <Trash2 /> Drop…
            </DropdownMenuItem>
          </>
        )}
        {(kind === 'procedure' || kind === 'function') && !readOnly && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              destructive
              onSelect={() =>
                onChange(`Drop ${kind} ${name}`, { action: 'dropRoutine', database, kind, name })
              }
            >
              <Trash2 /> Drop…
            </DropdownMenuItem>
          </>
        )}
        {kind === 'trigger' && !readOnly && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              destructive
              onSelect={() =>
                onChange(`Drop trigger ${name}`, { action: 'dropTrigger', database, name })
              }
            >
              <Trash2 /> Drop…
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
