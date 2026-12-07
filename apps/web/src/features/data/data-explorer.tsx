import {
  getEngine,
  type Cell,
  type DatabaseSchema,
  type ExportFormat,
  type TableInfo,
} from '@jarvis/shared';
import {
  ChevronFirst,
  ChevronLast,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  Eye,
  FilterX,
  Hash,
  ListTree,
  Lock,
  Plus,
  RefreshCw,
  Search,
  SquarePen,
  Table2,
  Trash2,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { prepareExport } from '@/api/query';
import { schemaObjectPath } from '@/app/paths';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Select } from '@/components/ui/select';
import { Spinner } from '@/components/ui/spinner';
import { useExplorerStore } from '@/features/explorer/explorer-store';
import { countRowsExactly } from '@/features/explorer/use-object-actions';
import { newId } from '@/features/query/model';
import { errorMessage } from '@/lib/errors';
import { notify } from '@/lib/notify';
import { cn, formatCount } from '@/lib/utils';
import { useConnectionStore } from '@/stores/connection-store';
import { DataGrid, type GridEditing } from './data-grid';
import { BulkSetDialog } from './editing/bulk-set-dialog';
import { PendingBar } from './editing/pending-bar';
import { overlayByRow, usePendingStore, type RowRef } from './editing/pending-store';
import { ReviewDialog } from './editing/review-dialog';
import { RowFormDialog, type RowFormTarget } from './editing/row-form-dialog';
import { editableInline, toRowKey } from './editing/values';
import { arrangeColumns, emptyBrowse, emptyLayout, useDataStore } from './data-store';
import { DATA_TABLE_PARAM, DATA_WHERE_PARAM, dataPath, parseWhere } from './paths';
import { RecordPanel } from './record-panel';
import {
  buildWhere,
  exportSpec,
  hasStableOrder,
  keyColumns,
  keyId,
  PAGE_SIZES,
  rowKey,
  type DataView,
  type ExportScope,
} from './spec';
import { ColumnChooser, ExportMenu, FilterBuilder } from './toolbar';
import { useTableData } from './use-table-data';
import { CassandraBrowser } from './cassandra-browser';
import { ElasticBrowser } from './elastic-browser';
import { useActiveEngine } from '@/hooks/use-module-nav';
import { ModeSwitch } from '@/features/query/mode-switch';

/**
 * The Workshop's Browse mode (PROMPT.md §9): a table's rows with server-side paging,
 * sorting, filtering and search. The table (and any filters handed over by a
 * foreign-key link) live in the URL.
 */
export function DataExplorer({ schema }: { schema: DatabaseSchema }) {
  const [params] = useSearchParams();
  const tableName = params.get(DATA_TABLE_PARAM);
  const table = tableName ? schema.tables.find((t) => t.name === tableName) : undefined;
  const engine = useActiveEngine();
  const nouns = getEngine(engine);

  return (
    <div className="flex h-full flex-col bg-bg">
      <header className="flex h-11 shrink-0 items-center gap-2 border-b border-border bg-surface px-3">
        <ModeSwitch />
        <Badge tone="accent" className="font-mono">
          {schema.database}
        </Badge>
        <TableSwitcher schema={schema} current={table?.name ?? null} />
        {engine && !getEngine(engine).editRows && (
          <Badge tone="warning" className="ml-1">
            <Lock className="size-2.5" /> Read-only
          </Badge>
        )}
      </header>
      {table && engine === 'cassandra' ? (
        <CassandraBrowser
          key={`${schema.database}:${table.name}`}
          keyspace={schema.database}
          table={table}
        />
      ) : table && engine === 'elasticsearch' ? (
        <ElasticBrowser
          key={`${schema.database}:${table.name}`}
          cluster={schema.database}
          table={table}
        />
      ) : table ? (
        // Keyed: a different table starts with fresh selection, record and page state.
        <TableBrowser key={`${schema.database}:${table.name}`} schema={schema} table={table} />
      ) : tableName ? (
        <div className="flex flex-1 items-center justify-center">
          <EmptyState
            icon={CircleAlert}
            title={`${capitalize(nouns.tableNoun)} not found`}
            description={
              <>
                <span className="font-mono text-fg">{tableName}</span> is not in{' '}
                <span className="font-mono text-fg">{schema.database}</span>.
              </>
            }
          />
        </div>
      ) : (
        <TablePicker schema={schema} />
      )}
    </div>
  );
}

function TableSwitcher({ schema, current }: { schema: DatabaseSchema; current: string | null }) {
  const navigate = useNavigate();
  const engine = getEngine(useActiveEngine());
  return (
    <Select
      aria-label={capitalize(engine.tableNoun)}
      className="ml-2 w-56"
      value={current ?? ''}
      onChange={(e) => void navigate(dataPath(e.target.value || null))}
    >
      <option value="">Choose {article(engine.tableNoun)}…</option>
      {schema.tables.map((t) => (
        <option key={t.name} value={t.name}>
          {t.name}
          {t.type === 'view' ? ` (${engine.id === 'elasticsearch' ? 'alias' : 'view'})` : ''}
        </option>
      ))}
    </Select>
  );
}

function TablePicker({ schema }: { schema: DatabaseSchema }) {
  const navigate = useNavigate();
  const engine = getEngine(useActiveEngine());
  const elastic = engine.id === 'elasticsearch';
  const viewLabel = elastic ? 'Alias' : 'View';
  const [filter, setFilter] = useState('');
  const shown = schema.tables.filter((t) =>
    t.name.toLowerCase().includes(filter.trim().toLowerCase()),
  );
  if (schema.tables.length === 0) {
    return (
      <div className="flex flex-1 items-center justify-center">
        <EmptyState
          icon={Table2}
          title={`No ${engine.tableNounPlural}`}
          description={`${schema.database} has no ${engine.tableNounPlural} to browse.`}
        />
      </div>
    );
  }
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-3 overflow-y-auto px-6 py-6">
      <div>
        <h2 className="text-sm font-semibold">
          Choose {article(engine.tableNoun)} to {elastic ? 'search' : 'browse'}
        </h2>
        <p className="text-xs text-fg-muted">
          {elastic
            ? 'Documents are searched a page at a time with the Lucene query syntax; sorting runs on the cluster.'
            : `${capitalize(engine.rowNounPlural)} are read a page at a time; filters, sorting and search run on the server.`}
        </p>
      </div>
      <div className="relative">
        <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-fg-subtle" />
        <input
          type="search"
          aria-label={`Find ${article(engine.tableNoun)}`}
          placeholder={`Find ${article(engine.tableNoun)}`}
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          className="h-8 w-full rounded-md border border-border-strong bg-surface-raised pr-3 pl-8 text-sm placeholder:text-fg-subtle focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        />
      </div>
      <ul
        aria-label={capitalize(engine.tableNounPlural)}
        className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-surface"
      >
        {shown.map((t) => {
          const RowIcon = t.type === 'view' ? Eye : Table2;
          return (
            <li key={t.name}>
              <button
                type="button"
                onClick={() => void navigate(dataPath(t.name))}
                className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs hover:bg-surface-hover focus-visible:bg-surface-hover focus-visible:outline-none"
              >
                <RowIcon className="size-3.5 text-fg-subtle" />
                <span className="font-mono text-fg">{t.name}</span>
                {t.type === 'view' && <Badge>{viewLabel}</Badge>}
                {elastic && t.engine === 'data stream' && <Badge>Data stream</Badge>}
                <span className="ml-auto font-mono text-fg-subtle tabular-nums">
                  {t.rowEstimate === null
                    ? ''
                    : `≈ ${formatCount(t.rowEstimate)} ${engine.rowNounPlural} · `}
                  {t.columns.length} {engine.columnNounPlural}
                </span>
              </button>
            </li>
          );
        })}
        {shown.length === 0 && (
          <li className="px-3 py-4 text-xs text-fg-muted">
            No {engine.tableNoun} matches “{filter}”.
          </li>
        )}
      </ul>
    </div>
  );
}

function TableBrowser({ schema, table }: { schema: DatabaseSchema; table: TableInfo }) {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const connectionId = useConnectionStore((s) => s.activeId)!;
  const contextKey = `${connectionId}:${schema.database}`;
  const key = `${contextKey}:${table.name}`;

  const browse = useDataStore((s) => s.browse[key]) ?? emptyBrowse();
  const layout = useDataStore((s) => s.layouts[key]) ?? emptyLayout();
  const updateBrowse = useDataStore((s) => s.updateBrowse);
  const updateLayout = useDataStore((s) => s.updateLayout);
  const resetLayout = useDataStore((s) => s.resetLayout);
  const exact = useExplorerStore((s) => s.counts[contextKey]?.[table.name]);
  const counting = useExplorerStore((s) => s.counting[`${contextKey}|${table.name}`] === true);

  // Filters handed over in the URL (foreign-key links) replace the current ones.
  const whereParam = params.get(DATA_WHERE_PARAM);
  // A schema refresh makes a new table object; only a different table or URL re-applies.
  const columnNames = table.columns.map((c) => c.name).join(',');
  useEffect(() => {
    const names = new Set(table.columns.map((c) => c.name));
    const links = parseWhere(whereParam).filter((f) => names.has(f.column));
    if (links.length === 0) return;
    useDataStore.getState().updateBrowse(key, {
      search: '',
      columnFilters: {},
      filters: {
        op: 'and',
        rules: links.map((f) => ({
          id: newId('f'),
          column: f.column,
          operator: f.operator,
          value: f.value,
          value2: '',
          list: '',
        })),
      },
    });
    // Keyed on the column names, not the table object (see above).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [whereParam, key, columnNames]);

  const { ordered, visible } = useMemo(() => arrangeColumns(table, layout), [table, layout]);
  const hidden = useMemo(() => new Set(layout.hidden), [layout.hidden]);
  // "Hide all columns" keeps the primary key (or the first column) so the grid has one.
  const keptColumns = useMemo(() => {
    const keys = ordered.filter((c) => table.primaryKey.includes(c));
    return keys.length > 0 ? keys : ordered.slice(0, 1);
  }, [ordered, table.primaryKey]);
  const view = useMemo<DataView>(
    () => ({ ...browse, columns: visible, pageSize: layout.pageSize }),
    [browse, visible, layout.pageSize],
  );
  const [reloadToken, setReloadToken] = useState(0);
  const { page, count } = useTableData(connectionId, schema.database, table, view, reloadToken);
  const { issues, where } = useMemo(() => buildWhere(table, view), [table, view]);
  const filterErrors = Object.fromEntries(
    issues.filter((i) => i.source.startsWith('column:')).map((i) => [i.source.slice(7), i.message]),
  );
  // Rows are narrowed only by complete filters; unfinished ones still count as input to clear.
  const filtered = where !== null;
  const hasFilterInput =
    view.search.trim() !== '' ||
    Object.values(view.columnFilters).some((v) => v.trim() !== '') ||
    view.filters.rules.length > 0;

  // ── Search box (debounced) ──
  const [searchDraft, setSearchDraft] = useState(browse.search);
  const [searchCommitted, setSearchCommitted] = useState(browse.search);
  if (browse.search !== searchCommitted) {
    setSearchCommitted(browse.search);
    setSearchDraft(browse.search);
  }
  useEffect(() => {
    if (searchDraft === browse.search) return;
    const timer = setTimeout(() => updateBrowse(key, { search: searchDraft }), 300);
    return () => clearTimeout(timer);
  }, [searchDraft, browse.search, key, updateBrowse]);

  // ── Rows, ids and selection ──
  const rows = useMemo(() => page.result?.rows ?? [], [page.result]);
  const fetched = page.fetched;
  const stable = hasStableOrder(table);
  const keys = useMemo(() => rows.map((r) => rowKey(table, fetched, r)), [rows, table, fetched]);
  // Rows can be addressed by key (selection across pages, export of a selection) only when
  // every key value is usable: binary/BIT keys arrive as previews.
  const binaryKey = stable && keys.some((k) => k === null);
  const addressable = stable && !binaryKey;
  const rowIds = useMemo(
    () => keys.map((k, i) => (k ? keyId(k) : `p${view.page}:${i}`)),
    [keys, view.page],
  );
  const [selection, setSelection] = useState<Map<string, Record<string, Cell> | null>>(new Map());
  const [lastToggled, setLastToggled] = useState<number | null>(null);
  const selectedIds = useMemo(() => new Set(selection.keys()), [selection]);
  const toggleRow = useCallback(
    (index: number, extend: boolean) => {
      setSelection((current) => {
        const next = new Map(current);
        const id = rowIds[index];
        if (id === undefined) return current;
        const select = !current.has(id);
        const [from, to] =
          extend && lastToggled !== null
            ? [Math.min(lastToggled, index), Math.max(lastToggled, index)]
            : [index, index];
        for (let i = from; i <= to; i++) {
          const rowId = rowIds[i]!;
          if (select) next.set(rowId, keys[i] ?? null);
          else next.delete(rowId);
        }
        return next;
      });
      setLastToggled(index);
    },
    [rowIds, keys, lastToggled],
  );
  const toggleAll = (select: boolean) =>
    setSelection((current) => {
      const next = new Map(current);
      rowIds.forEach((id, i) => (select ? next.set(id, keys[i] ?? null) : next.delete(id)));
      return next;
    });
  // Without a key, row ids are page positions: a new page means a new selection.
  const [selectionPage, setSelectionPage] = useState(view.page);
  if (!addressable && selectionPage !== view.page) {
    setSelectionPage(view.page);
    setSelection(new Map());
  }

  // ── Record view ──
  const [recordIndex, setRecordIndex] = useState<number | null>(null);
  const [recordPage, setRecordPage] = useState(view.page);
  if (recordPage !== view.page) {
    setRecordPage(view.page);
    setRecordIndex(null);
  }
  const recordCells = recordIndex !== null ? rows[recordIndex] : undefined;

  // ── Totals and paging ──
  // A page shorter than the page size is the last one, which pins down the exact total.
  const knownFromPage =
    page.result && !page.loading && page.result.rows.length < view.pageSize
      ? view.page * view.pageSize + page.result.rows.length
      : null;
  const total: { value: number | string; exact: boolean } | null =
    knownFromPage !== null && (view.page === 0 || page.result!.rows.length > 0)
      ? { value: knownFromPage, exact: true }
      : filtered
        ? count.rows !== null
          ? { value: count.rows, exact: true }
          : null
        : exact
          ? { value: exact.rows, exact: true }
          : table.rowEstimate !== null
            ? { value: table.rowEstimate, exact: false }
            : null;
  const totalNumber = total && typeof total.value === 'number' ? total.value : null;
  const firstRow = view.page * view.pageSize + 1;
  const lastPageByCount =
    totalNumber !== null && total?.exact
      ? Math.max(0, Math.ceil(totalNumber / view.pageSize) - 1)
      : null;
  const pageFull = rows.length === view.pageSize;
  const hasNext = page.result
    ? lastPageByCount !== null
      ? view.page < lastPageByCount
      : pageFull
    : false;
  const setPage = (n: number) => updateBrowse(key, { page: Math.max(0, n) });

  // ── Export ──
  const [exporting, setExporting] = useState(false);
  const runExport = async (scope: ExportScope, format: ExportFormat) => {
    setExporting(true);
    try {
      const selectedKeys = [...selection.values()].filter(
        (k): k is Record<string, Cell> => k !== null,
      );
      const ticket = await prepareExport(connectionId, schema.database, {
        query: exportSpec(table, view, scope, selectedKeys),
        format,
        scope: scope === 'page' ? 'page' : 'all',
        fileName:
          scope === 'page'
            ? `${table.name} page ${view.page + 1}`
            : scope === 'selected'
              ? `${table.name} selection`
              : table.name,
      });
      // The server streams the file; the browser saves it without holding it in memory.
      const link = document.createElement('a');
      link.href = ticket.url;
      link.download = '';
      document.body.appendChild(link);
      link.click();
      link.remove();
    } catch (error) {
      notify('error', 'Export failed', { description: errorMessage(error) });
    } finally {
      setExporting(false);
    }
  };

  // ── Editing (PROMPT.md §10) ──
  const readOnlyConnection = useConnectionStore(
    (s) => s.profiles.find((p) => p.id === connectionId)?.readOnly === true,
  );
  const identity = keyColumns(table);
  const engine = getEngine(useActiveEngine());
  const lockReason = !engine.editRows
    ? `Editing rows is not available for ${engine.label} connections yet; its data is read-only here. Use the ${engine.language} editor to change it.`
    : readOnlyConnection
      ? 'This connection is read-only. Edit the connection to allow changes.'
      : table.type === 'view'
        ? 'Views are read-only here: edit the rows of the underlying table.'
        : null;
  const canInsert = lockReason === null;
  const canEditRows = canInsert && addressable;
  const rowsLockReason =
    lockReason ??
    (!stable
      ? `${table.name} has no primary key or NOT NULL unique key, so rows cannot be told apart to edit or delete them. Inserting works.`
      : binaryKey
        ? `${table.name}'s key is binary, so rows cannot be addressed here to edit or delete them. Inserting works.`
        : null);
  const pending = usePendingStore((s) => s.byTable[key]);
  const overlay = useMemo(() => overlayByRow(pending ?? []), [pending]);
  const inlineColumns = useMemo(
    () => new Set(table.columns.filter((c) => editableInline(c, identity)).map((c) => c.name)),
    // identity derives from the table.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [table],
  );
  const [form, setForm] = useState<RowFormTarget | null>(null);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [bulkSetOpen, setBulkSetOpen] = useState(false);
  const [recordReload, setRecordReload] = useState(0);
  const refOf = (index: number): RowRef | null => {
    const rowKeyValues = toRowKey(keys[index]);
    const rowId = rowIds[index];
    return rowKeyValues && rowId ? { rowId, key: rowKeyValues } : null;
  };
  const selectedRefs = (): RowRef[] =>
    [...selection.entries()].flatMap(([rowId, k]) => {
      const rowKeyValues = toRowKey(k);
      return rowKeyValues ? [{ rowId, key: rowKeyValues }] : [];
    });
  const editing: GridEditing | undefined = canEditRows
    ? {
        overlay,
        inline: inlineColumns,
        onCellEdit: (index, column, edit) => {
          const ref = refOf(index);
          if (!ref || edit.kind === 'cancel') return;
          const store = usePendingStore.getState();
          if (edit.kind === 'revert') store.revertCell(key, ref.rowId, column);
          else store.editRow(key, ref, { [column]: edit.value });
        },
      }
    : undefined;
  const recordRef = recordIndex !== null ? refOf(recordIndex) : null;

  const fks = table.foreignKeys.length;
  const describeTotal = total
    ? `${total.exact ? '' : '≈ '}${typeof total.value === 'number' ? formatCount(total.value) : total.value}`
    : null;

  return (
    <div className="flex min-h-0 flex-1">
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Table facts */}
        <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 border-b border-border bg-surface px-3 py-2 text-xs">
          <span className="flex items-center gap-1.5">
            <span className="font-mono font-semibold">{table.name}</span>
            {table.type === 'view' && <Badge>View</Badge>}
          </span>
          <span className="text-fg-muted">
            {filtered ? 'Matching ' : 'Rows '}
            {count.loading && filtered ? (
              <Spinner className="inline size-3" label="Counting" />
            ) : count.error && filtered ? (
              <span className="text-warning" title={count.error}>
                not counted
              </span>
            ) : (
              <span
                className="font-mono text-fg tabular-nums"
                title={
                  total?.exact
                    ? 'Exact count'
                    : engine.id === 'postgres'
                      ? 'Planner estimate'
                      : 'InnoDB estimate'
                }
              >
                {describeTotal ?? '—'}
              </span>
            )}
            {!filtered && !total?.exact && table.type === 'table' && (
              <button
                type="button"
                disabled={counting}
                onClick={() => void countRowsExactly(table.name)}
                className="ml-1.5 inline-flex items-center gap-0.5 text-accent hover:underline disabled:text-fg-subtle"
              >
                <Hash className="size-3" /> {counting ? 'Counting…' : 'Count'}
              </button>
            )}
          </span>
          <span className="text-fg-muted">
            <span className="font-mono text-fg">{table.columns.length}</span> columns
          </span>
          <span className="text-fg-muted">
            Key{' '}
            {identity.length > 0 ? (
              <span className="font-mono text-fg">
                {identity.join(', ')}
                {table.primaryKey.length === 0 && (
                  <span className="font-sans text-fg-subtle"> (unique)</span>
                )}
              </span>
            ) : (
              <span className="text-warning">none</span>
            )}
          </span>
          {table.type === 'table' && (
            <span className="text-fg-muted">
              <span className="font-mono text-fg">{fks}</span> foreign key{fks === 1 ? '' : 's'} ·{' '}
              <span className="font-mono text-fg">{table.indexes.length}</span> index
              {table.indexes.length === 1 ? '' : 'es'}
            </span>
          )}
          {rowsLockReason && (
            <Badge tone="warning" title={rowsLockReason}>
              <Lock className="size-3" /> {lockReason ? 'Read-only' : 'Insert only'}
            </Badge>
          )}
          <button
            type="button"
            onClick={() => void navigate(schemaObjectPath({ kind: table.type, name: table.name }))}
            className="ml-auto inline-flex items-center gap-1 text-accent hover:underline"
          >
            <ListTree className="size-3" /> Structure
          </button>
        </div>

        {/* Toolbar */}
        <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-border bg-surface px-3 py-1.5">
          <div className="relative w-64 max-w-full">
            <Search className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-fg-subtle" />
            <input
              type="search"
              aria-label="Search all columns"
              placeholder="Search all columns"
              value={searchDraft}
              onChange={(e) => setSearchDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') updateBrowse(key, { search: searchDraft });
              }}
              className="h-7 w-full rounded-md border border-border-strong bg-surface-raised pr-2 pl-7 text-xs placeholder:text-fg-subtle focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            />
          </div>
          <FilterBuilder
            table={table}
            filters={view.filters}
            issues={issues.filter((i) => !i.source.startsWith('column:'))}
            onChange={(filters) => updateBrowse(key, { filters })}
          />
          {hasFilterInput && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setSearchDraft('');
                updateBrowse(key, {
                  search: '',
                  columnFilters: {},
                  filters: { op: 'and', rules: [] },
                });
              }}
            >
              <FilterX /> Clear
            </Button>
          )}
          {view.sort.length > 0 && (
            <Button size="sm" variant="ghost" onClick={() => updateBrowse(key, { sort: [] })}>
              <X /> Unsort
            </Button>
          )}
          <div className="ml-auto flex items-center gap-1">
            {canInsert && (
              <Button size="sm" variant="ghost" onClick={() => setForm({ mode: 'insert' })}>
                <Plus /> Insert row
              </Button>
            )}
            {selection.size > 0 && canEditRows && (
              <>
                <Button size="sm" variant="ghost" onClick={() => setBulkSetOpen(true)}>
                  <SquarePen /> Set column…
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    usePendingStore.getState().deleteRows(key, selectedRefs());
                    setReviewOpen(true);
                  }}
                >
                  <Trash2 /> Delete selected
                </Button>
              </>
            )}
            {selection.size > 0 && (
              <span className="flex items-center gap-1 text-xs text-fg-muted">
                <span className="font-mono text-fg">{formatCount(selection.size)}</span> selected
                <Button
                  size="icon-xs"
                  variant="ghost"
                  aria-label="Clear selection"
                  onClick={() => setSelection(new Map())}
                >
                  <X />
                </Button>
              </span>
            )}
            <ColumnChooser
              ordered={ordered}
              hidden={hidden}
              onToggle={(column, show) =>
                updateLayout(key, {
                  hidden: show
                    ? layout.hidden.filter((c) => c !== column)
                    : [...layout.hidden, column],
                })
              }
              keep={keptColumns}
              onShowAll={() => updateLayout(key, { hidden: [] })}
              onHideAll={() =>
                updateLayout(key, { hidden: ordered.filter((c) => !keptColumns.includes(c)) })
              }
              onReset={() => resetLayout(key)}
            />
            {engine.exportData && (
              <ExportMenu
                selectedCount={selection.size}
                canExportSelected={addressable}
                matching={describeTotal && total?.exact ? describeTotal : null}
                busy={exporting}
                // INSERT statements are written in PostgreSQL's dialect only.
                formats={engine.id === 'postgres' ? ['csv', 'json', 'sql'] : ['csv', 'json']}
                onExport={(scope, format) => void runExport(scope, format)}
              />
            )}
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label="Reload rows"
              title="Reload rows"
              onClick={() => setReloadToken((n) => n + 1)}
            >
              <RefreshCw className={cn(page.loading && 'animate-spin')} />
            </Button>
          </div>
        </div>

        {!stable && (
          <p className="shrink-0 border-b border-border bg-warning-muted px-3 py-1 text-2xs text-warning">
            This {table.type} has no primary key
            {table.type === 'table' ? ' or NOT NULL unique key' : ''}: rows have no guaranteed order
            between pages, and selections apply to the current page only.
            {table.type === 'table' && ' Rows cannot be edited or deleted here; inserting works.'}
          </p>
        )}
        {binaryKey && (
          <p className="shrink-0 border-b border-border bg-warning-muted px-3 py-1 text-2xs text-warning">
            This table's primary key is binary, so rows cannot be looked up by it here: selections
            apply to the current page only, records show the values as loaded, and rows cannot be
            edited or deleted here (inserting works).
          </p>
        )}
        {page.error && (
          <div
            role="alert"
            className="flex shrink-0 items-center gap-2 border-b border-border bg-danger-muted px-3 py-1.5 text-xs text-danger"
          >
            <CircleAlert className="size-3.5 shrink-0" /> {page.error}
            <Button size="xs" className="ml-auto" onClick={() => setReloadToken((n) => n + 1)}>
              Try again
            </Button>
          </div>
        )}

        <PendingBar
          tableKey={key}
          onReview={() => setReviewOpen(true)}
          onEditInsert={(change) =>
            setForm({ mode: 'insert', changeId: change.id, values: change.values })
          }
        />

        <DataGrid
          table={table}
          editing={editing}
          columns={visible}
          fetched={fetched}
          rows={rows}
          rowIds={rowIds}
          firstRowNumber={firstRow}
          sort={view.sort}
          columnFilters={view.columnFilters}
          filterErrors={filterErrors}
          widths={layout.widths}
          selected={selectedIds}
          loading={page.loading}
          onSort={(column, direction, multi) => {
            const others = multi ? view.sort.filter((s) => s.column !== column) : [];
            updateBrowse(key, { sort: direction ? [...others, { column, direction }] : others });
          }}
          onColumnFilter={(column, text) =>
            updateBrowse(key, { columnFilters: { ...view.columnFilters, [column]: text } })
          }
          onResize={(column, width) => {
            const { [column]: _old, ...rest } = layout.widths;
            updateLayout(key, { widths: width === null ? rest : { ...rest, [column]: width } });
          }}
          onMove={(column, toIndex) => {
            // toIndex is a position among visible columns; place it before that column.
            const target = visible[toIndex];
            const order = ordered.filter((c) => c !== column);
            const at = target
              ? order.indexOf(target) + (visible.indexOf(column) < toIndex ? 1 : 0)
              : order.length;
            order.splice(Math.max(0, at), 0, column);
            updateLayout(key, { order });
          }}
          onHide={(column) => {
            if (visible.length > 1) updateLayout(key, { hidden: [...layout.hidden, column] });
          }}
          onToggleRow={toggleRow}
          onToggleAll={toggleAll}
          onOpenRecord={setRecordIndex}
        />

        {rows.length === 0 && page.result && !page.loading && (
          <div className="flex shrink-0 items-center justify-center border-b border-border bg-surface py-8 text-xs text-fg-muted">
            {filtered
              ? 'No rows match the current search and filters.'
              : `${table.name} has no rows.`}
          </div>
        )}

        {/* Pagination */}
        <footer className="flex h-9 shrink-0 items-center gap-2 border-t border-border bg-surface px-3 text-xs">
          <span className="text-fg-muted tabular-nums" aria-live="polite">
            {rows.length > 0
              ? `Rows ${formatCount(firstRow)}–${formatCount(firstRow + rows.length - 1)}${describeTotal ? ` of ${describeTotal}` : ''}`
              : page.result
                ? 'No rows'
                : ''}
            {page.loading && <Spinner className="ml-2 inline size-3" label="Loading rows" />}
            {page.result && !page.loading && (
              <span className="ml-2 text-fg-subtle">{formatCount(page.result.durationMs)} ms</span>
            )}
          </span>
          <div className="ml-auto flex items-center gap-1">
            <label className="flex items-center gap-1.5 text-fg-muted">
              Rows per page
              <Select
                aria-label="Rows per page"
                className="w-20"
                value={String(view.pageSize)}
                onChange={(e) => {
                  updateLayout(key, { pageSize: Number(e.target.value) });
                  updateBrowse(key, { page: 0 });
                }}
              >
                {PAGE_SIZES.map((size) => (
                  <option key={size} value={size}>
                    {size}
                  </option>
                ))}
              </Select>
            </label>
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label="First page"
              disabled={view.page === 0}
              onClick={() => setPage(0)}
            >
              <ChevronFirst />
            </Button>
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label="Previous page"
              disabled={view.page === 0}
              onClick={() => setPage(view.page - 1)}
            >
              <ChevronLeft />
            </Button>
            <span className="px-1 font-mono text-fg-muted tabular-nums">
              Page {formatCount(view.page + 1)}
              {lastPageByCount !== null ? ` of ${formatCount(lastPageByCount + 1)}` : ''}
            </span>
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label="Next page"
              disabled={!hasNext}
              onClick={() => setPage(view.page + 1)}
            >
              <ChevronRight />
            </Button>
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label="Last page"
              disabled={lastPageByCount === null || view.page >= lastPageByCount}
              onClick={() => lastPageByCount !== null && setPage(lastPageByCount)}
            >
              <ChevronLast />
            </Button>
          </div>
        </footer>
      </div>

      {recordIndex !== null && recordCells && (
        <RecordPanel
          schema={schema}
          table={table}
          connectionId={connectionId}
          target={{
            key: keys[recordIndex] ?? null,
            cells: recordCells,
            fetched,
            position: `row ${formatCount(firstRow + recordIndex)}`,
          }}
          onClose={() => setRecordIndex(null)}
          onPrevious={recordIndex > 0 ? () => setRecordIndex(recordIndex - 1) : null}
          onNext={recordIndex < rows.length - 1 ? () => setRecordIndex(recordIndex + 1) : null}
          reloadToken={recordReload}
          actions={
            canEditRows && recordRef
              ? {
                  onEdit: () =>
                    setForm({
                      mode: 'edit',
                      row: recordRef,
                      cells: Object.fromEntries(fetched.map((n, i) => [n, recordCells[i] ?? null])),
                    }),
                  onDelete: () => {
                    usePendingStore.getState().deleteRows(key, [recordRef]);
                    setReviewOpen(true);
                  },
                }
              : null
          }
        />
      )}
      {form && (
        <RowFormDialog
          open
          onOpenChange={(open) => !open && setForm(null)}
          table={table}
          tableKey={key}
          connectionId={connectionId}
          database={schema.database}
          target={form}
          onReview={() => setReviewOpen(true)}
        />
      )}
      <BulkSetDialog
        open={bulkSetOpen}
        onOpenChange={setBulkSetOpen}
        table={table}
        rowCount={selection.size}
        onStage={(values) => {
          usePendingStore.getState().bulkSet(key, selectedRefs(), values);
          setBulkSetOpen(false);
          setReviewOpen(true);
        }}
      />
      <ReviewDialog
        open={reviewOpen}
        onOpenChange={setReviewOpen}
        table={table}
        tableKey={key}
        connectionId={connectionId}
        database={schema.database}
        onApplied={(_result, applied) => {
          const deleted = new Set(applied.flatMap((c) => (c.kind === 'delete' ? c.rowIds : [])));
          if (deleted.size > 0) {
            setSelection((current) => {
              const next = new Map(current);
              for (const id of deleted) next.delete(id);
              return next;
            });
            if (recordRef && deleted.has(recordRef.rowId)) setRecordIndex(null);
          }
          setReloadToken((n) => n + 1);
          setRecordReload((n) => n + 1);
        }}
      />
    </div>
  );
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** "a table", "an index". */
function article(noun: string): string {
  return `${/^[aeiou]/i.test(noun) ? 'an' : 'a'} ${noun}`;
}
