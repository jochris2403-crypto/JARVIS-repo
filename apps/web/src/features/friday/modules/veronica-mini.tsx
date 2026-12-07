import type { Cell, DatabaseEngine, ResultColumn, SqlResult, TableInfo } from '@jarvis/shared';
import {
  ChevronLeft,
  ChevronRight,
  Play,
  RefreshCw,
  Search,
  Square,
  Table2,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { ApiClientError } from '@/api/client';
import { cancelQuery } from '@/api/query';
import { executeSql } from '@/api/sql';
import { WORKSHOP_MODE_PARAM, workspacePath } from '@/app/paths';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { errorCode, errorMessage } from '@/lib/errors';
import { cn, modKeyLabel } from '@/lib/utils';
import { uuid } from '@/lib/uuid';
import { useConnectionStore } from '@/stores/connection-store';
import { useSqlStore } from '@/stores/sql-store';
import { cellText } from '../../data/cell-format';
import type { DataView } from '../../data/spec';
import { useTableData } from '../../data/use-table-data';
import { MiniFrame, MiniNote } from './mini-ui';

/** Rows the query grid shows; the Workshop shows them all. */
const GRID_ROWS = 200;
/** Rows per page when browsing a table. */
const PAGE_SIZE = 50;

/** Engines whose tables page and search here; Cassandra and Elasticsearch have their own browsers. */
const BROWSABLE: ReadonlySet<DatabaseEngine> = new Set(['mysql', 'postgres', 'clickhouse']);

type Run =
  | { state: 'idle' }
  | { state: 'running'; executionId: string }
  | { state: 'done'; result: SqlResult }
  | { state: 'write'; sql: string; statement: string; warnings: string[] }
  | { state: 'error'; message: string };

/** A first look at a table, in the engine's own language. */
function previewOf(engine: DatabaseEngine, table: string): string {
  switch (engine) {
    case 'postgres':
    case 'cassandra':
      return `SELECT * FROM "${table.replace(/"/g, '""')}" LIMIT 50`;
    case 'elasticsearch':
      return `FROM ${table} | LIMIT 50`;
    default:
      return `SELECT * FROM \`${table.replace(/`/g, '``')}\` LIMIT 50`;
  }
}

const count = (n: number) => n.toLocaleString();

/**
 * V.E.R.O.N.I.C.A. in F.R.I.D.A.Y.: the active connection and database (the same ones
 * V.E.R.O.N.I.C.A. shows). Tables: find one, page through its rows and search a value
 * in every column. Query: run your own statements; one that changes data or schema
 * asks first, as the Workshop does. Editing rows and structure stay in V.E.R.O.N.I.C.A.
 */
export default function VeronicaMini() {
  const profiles = useConnectionStore((s) => s.profiles);
  const activeId = useConnectionStore((s) => s.activeId);
  const databases = useConnectionStore((s) => s.databases);
  const activeDatabase = useConnectionStore((s) => s.activeDatabase);
  const schema = useConnectionStore((s) => s.schema);
  const busy = useConnectionStore((s) => s.busy);
  const navigate = useNavigate();
  const [mode, setMode] = useState<'tables' | 'query'>('tables');
  const [openTable, setOpenTable] = useState<string | null>(null);
  const [tableFilter, setTableFilter] = useState('');
  const [sql, setSql] = useState('');
  const [run, setRun] = useState<Run>({ state: 'idle' });
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  const schemaStatus = useConnectionStore((s) => s.schemaStatus);
  useEffect(() => {
    // V.E.R.O.N.I.C.A. loads the schema when it opens; the panel may come first.
    if (activeId && activeDatabase && !schema && schemaStatus === 'idle')
      void useConnectionStore.getState().refreshSchema();
  }, [activeId, activeDatabase, schema, schemaStatus]);

  const profile = profiles.find((p) => p.id === activeId);
  const engine: DatabaseEngine = profile?.engine ?? 'mysql';

  const pick = async (id: string) => {
    setOpenTable(null);
    const store = useConnectionStore.getState();
    const p = store.profiles.find((x) => x.id === id);
    if (!p) return;
    if (p.connected) await store.activate(id);
    else await store.connect(id);
  };

  const execute = async (text: string, confirmWrite = false) => {
    const statement = text.trim();
    if (!statement || !activeId || !activeDatabase || run.state === 'running') return;
    const executionId = uuid();
    setRun({ state: 'running', executionId });
    try {
      // A write runs only once confirmed; a read-only connection refuses it on the server.
      const result = await executeSql(activeId, activeDatabase, {
        sql: statement,
        executionId,
        confirmWrite,
      });
      if (!live.current) return;
      setRun({ state: 'done', result });
      // A table may have come or gone.
      if (confirmWrite) void useConnectionStore.getState().refreshSchema();
    } catch (error) {
      if (!live.current) return;
      const code = errorCode(error);
      const details =
        error instanceof ApiClientError
          ? (error.details as { statement?: string; warnings?: string[] } | undefined)
          : undefined;
      if (code === 'QUERY_CANCELLED') setRun({ state: 'idle' });
      else if (code === 'CONFIRMATION_REQUIRED') {
        setRun({
          state: 'write',
          sql: statement,
          statement: details?.statement ?? 'This statement',
          warnings: details?.warnings ?? [],
        });
      } else setRun({ state: 'error', message: errorMessage(error) });
    }
  };

  const openInWorkshop = (text: string) => {
    useSqlStore.getState().openInEditor(text);
    void navigate(`${workspacePath('query')}?${WORKSHOP_MODE_PARAM}=sql`);
  };

  const connecting = activeId ? busy[activeId] === 'connecting' : false;
  const bar = (
    <>
      <Select
        value={activeId ?? ''}
        onChange={(e) => void pick(e.target.value)}
        aria-label="Connection"
        className="w-40 min-w-0 text-2xs [&>button]:h-6"
      >
        <option value="" disabled>
          {profiles.length ? 'Pick a connection' : 'No connections yet'}
        </option>
        {profiles.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
            {p.readOnly ? ' (read-only)' : ''}
          </option>
        ))}
      </Select>
      {activeId && (
        <Select
          value={activeDatabase ?? ''}
          onChange={(e) => {
            setOpenTable(null);
            void useConnectionStore.getState().selectDatabase(e.target.value);
          }}
          aria-label="Database"
          className="w-36 min-w-0 text-2xs [&>button]:h-6"
          disabled={databases.length === 0}
        >
          <option value="" disabled>
            {connecting ? 'Connecting…' : 'Database'}
          </option>
          {databases.map((d) => (
            <option key={d.name} value={d.name}>
              {d.name}
            </option>
          ))}
        </Select>
      )}
      {activeId && (
        <div role="group" aria-label="View" className="ml-auto flex rounded border border-border">
          {(['tables', 'query'] as const).map((m) => (
            <button
              key={m}
              type="button"
              aria-pressed={mode === m}
              onClick={() => setMode(m)}
              className={cn(
                'h-6 px-2 text-2xs first:rounded-l last:rounded-r',
                mode === m ? 'bg-accent/15 font-medium text-fg' : 'text-fg-muted hover:text-fg',
              )}
            >
              {m === 'tables' ? 'Tables' : 'Query'}
            </button>
          ))}
        </div>
      )}
    </>
  );

  if (!activeId) {
    return (
      <MiniFrame bar={bar}>
        <MiniNote>
          {profiles.length
            ? 'Pick a connection to browse its tables and run queries.'
            : 'Add a connection in V.E.R.O.N.I.C.A. first.'}
        </MiniNote>
      </MiniFrame>
    );
  }

  if (mode === 'query') {
    return (
      <MiniFrame bar={bar}>
        <div className="flex flex-col gap-1.5 p-2">
          <div className="flex items-start gap-1.5">
            <Textarea
              aria-label="Query"
              value={sql}
              onChange={(e) => setSql(e.target.value)}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                  e.preventDefault();
                  void execute(sql);
                }
              }}
              placeholder={
                engine === 'elasticsearch'
                  ? `FROM my-index | LIMIT 20 (${modKeyLabel}Enter)`
                  : `SELECT … (${modKeyLabel}Enter). A change to data or schema asks first.`
              }
              rows={3}
              spellCheck={false}
              className="min-h-0 flex-1 resize-y font-mono text-xs"
            />
            {run.state === 'running' ? (
              <Button
                size="xs"
                variant="secondary"
                onClick={() => void cancelQuery(run.executionId).catch(() => undefined)}
              >
                <Square /> Stop
              </Button>
            ) : (
              <Button
                size="xs"
                variant="primary"
                disabled={!sql.trim() || !activeDatabase}
                onClick={() => void execute(sql)}
              >
                <Play /> Run
              </Button>
            )}
          </div>
          <QueryResultView
            run={run}
            target={`${profile?.name ?? 'this connection'} / ${activeDatabase ?? ''}`}
            onConfirm={(text) => void execute(text, true)}
            onCancel={() => setRun({ state: 'idle' })}
            onWorkshop={openInWorkshop}
          />
        </div>
      </MiniFrame>
    );
  }

  const tables = schema?.tables ?? [];
  const needle = tableFilter.trim().toLowerCase();
  const shown = needle ? tables.filter((t) => t.name.toLowerCase().includes(needle)) : tables;
  const table = openTable ? tables.find((t) => t.name === openTable) : undefined;
  const browsable = BROWSABLE.has(engine);

  const openOne = (t: TableInfo) => {
    if (browsable) {
      setOpenTable(t.name);
      return;
    }
    // Cassandra and Elasticsearch: the first rows, as a query (search lives in V.E.R.O.N.I.C.A.).
    const text = previewOf(engine, t.name);
    setSql(text);
    setMode('query');
    void execute(text);
  };

  return (
    <MiniFrame bar={bar}>
      {/* Side by side when there is room; one at a time in a narrow panel. */}
      <div className="@container h-full">
        <div className="flex h-full min-h-0">
          <div
            className={cn(
              'flex min-h-0 w-full flex-col @xl:w-52 @xl:shrink-0 @xl:border-r @xl:border-border/60',
              table && 'hidden @xl:flex',
            )}
          >
            <div className="flex shrink-0 items-center gap-1 px-2 py-1">
              <Search className="size-3 shrink-0 text-fg-subtle" />
              <Input
                aria-label="Search tables"
                value={tableFilter}
                onChange={(e) => setTableFilter(e.target.value)}
                placeholder={schema ? `Search ${count(tables.length)} tables` : 'Search tables'}
                className="h-6 min-w-0 flex-1 text-2xs"
              />
            </div>
            <div className="min-h-0 flex-1 overflow-auto">
              {!activeDatabase ? (
                <MiniNote>Pick a database.</MiniNote>
              ) : !schema ? (
                <MiniNote>Loading…</MiniNote>
              ) : shown.length === 0 ? (
                <MiniNote>{tables.length ? 'No table matches.' : 'No tables.'}</MiniNote>
              ) : (
                <ul aria-label="Tables" className="pb-1">
                  {shown.map((t) => (
                    <li key={t.name}>
                      <button
                        type="button"
                        title={browsable ? `Browse ${t.name}` : `Show the first rows of ${t.name}`}
                        aria-current={t.name === openTable || undefined}
                        onClick={() => openOne(t)}
                        className={cn(
                          'flex h-6 w-full items-center gap-1.5 px-2 text-left hover:bg-surface-hover',
                          t.name === openTable && 'bg-accent/10 text-fg',
                        )}
                      >
                        <Table2 className="size-3 shrink-0 text-fg-subtle" />
                        <span className="min-w-0 flex-1 truncate">{t.name}</span>
                        {!!t.rowEstimate && (
                          <span className="shrink-0 text-2xs text-fg-subtle tabular-nums">
                            {count(t.rowEstimate)}
                          </span>
                        )}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
          {table && activeDatabase ? (
            <TableRows
              key={`${activeId}:${activeDatabase}:${table.name}`}
              connectionId={activeId}
              database={activeDatabase}
              table={table}
              onBack={() => setOpenTable(null)}
            />
          ) : (
            <div className="hidden min-w-0 flex-1 @xl:block">
              <MiniNote>
                {!browsable
                  ? 'Pick a table to see its first rows. Its search lives in V.E.R.O.N.I.C.A.'
                  : 'Pick a table to page through its rows and search them.'}
              </MiniNote>
            </div>
          )}
        </div>
      </div>
    </MiniFrame>
  );
}

/** A table's rows, a page at a time, with one search across every column. */
function TableRows({
  connectionId,
  database,
  table,
  onBack,
}: {
  connectionId: string;
  database: string;
  table: TableInfo;
  onBack: () => void;
}) {
  const [draft, setDraft] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(0);
  const [reload, setReload] = useState(0);
  const view = useMemo<DataView>(
    () => ({
      columns: table.columns.map((c) => c.name),
      sort: [],
      search,
      columnFilters: {},
      filters: { op: 'and', rules: [] },
      page,
      pageSize: PAGE_SIZE,
    }),
    [table, search, page],
  );
  const { page: data, count: matched } = useTableData(connectionId, database, table, view, reload);

  // A search runs on Enter: across every column, it can be a full scan of a big table.
  const apply = (text: string) => {
    setSearch(text.trim());
    setPage(0);
  };

  const rows = data.result?.rows.length ?? 0;
  const first = page * PAGE_SIZE;
  const exact = search ? (matched.rows === null ? null : Number(matched.rows)) : null;
  const estimate = !search ? table.rowEstimate : null;
  const total = exact ?? estimate;
  const last = total !== null ? Math.max(0, Math.ceil(total / PAGE_SIZE) - 1) : null;
  // The estimate can be off: a short page is the real end, a full one may have more.
  const hasNext = exact !== null ? page < (last ?? 0) : rows === PAGE_SIZE;
  const range =
    data.loading && !data.result
      ? 'Loading…'
      : rows === 0
        ? search
          ? 'No row matches'
          : 'No rows'
        : `${count(first + 1)}–${count(first + rows)}${
            exact !== null
              ? ` of ${count(exact)}`
              : estimate !== null && estimate >= first + rows
                ? ` of about ${count(estimate)}`
                : ''
          }`;

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-1 border-b border-border/60 px-2 py-1">
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label="Back to tables"
          className="@xl:hidden"
          onClick={onBack}
        >
          <ChevronLeft />
        </Button>
        <span className="max-w-40 truncate font-medium text-fg" title={table.name}>
          {table.name}
        </span>
        <form
          className="flex min-w-32 flex-1 items-center gap-1"
          onSubmit={(e) => {
            e.preventDefault();
            apply(draft);
          }}
        >
          <Input
            aria-label="Search all columns"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && (draft || search)) {
                e.preventDefault();
                setDraft('');
                apply('');
              }
            }}
            placeholder="Search every column (Enter)"
            className="h-6 min-w-0 flex-1 text-2xs"
          />
          {search && (
            <Button
              size="icon-xs"
              variant="ghost"
              type="button"
              aria-label={data.loading ? 'Stop the search' : 'Clear the search'}
              onClick={() => {
                setDraft('');
                apply('');
              }}
            >
              {data.loading ? <Square /> : <X />}
            </Button>
          )}
        </form>
        <div className="flex items-center gap-0.5">
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label="Previous page"
            disabled={page === 0}
            onClick={() => setPage((p) => Math.max(0, p - 1))}
          >
            <ChevronLeft />
          </Button>
          <span
            aria-label="Rows shown"
            aria-live="polite"
            className="min-w-16 text-center text-2xs whitespace-nowrap text-fg-muted tabular-nums"
          >
            {range}
          </span>
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label="Next page"
            disabled={!hasNext || data.loading}
            onClick={() => setPage((p) => p + 1)}
          >
            <ChevronRight />
          </Button>
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label="Refresh rows"
            loading={data.loading && !!data.result}
            onClick={() => setReload((n) => n + 1)}
          >
            <RefreshCw />
          </Button>
        </div>
      </div>
      {data.error ? (
        <p className="px-2 py-1.5 text-2xs break-words text-danger">{data.error}</p>
      ) : (
        data.result && (
          <Grid
            label="Table rows"
            columns={data.result.columns}
            rows={data.result.rows}
            className={cn('min-h-0 flex-1', data.loading && 'opacity-60')}
          />
        )
      )}
    </div>
  );
}

function QueryResultView({
  run,
  target,
  onConfirm,
  onCancel,
  onWorkshop,
}: {
  run: Run;
  /** Connection / database the statement changes. */
  target: string;
  onConfirm: (sql: string) => void;
  onCancel: () => void;
  onWorkshop: (sql: string) => void;
}) {
  if (run.state === 'idle') return null;
  if (run.state === 'running') return <p className="text-2xs text-fg-muted">Running…</p>;
  if (run.state === 'error')
    return <p className="text-2xs break-words text-danger">{run.message}</p>;
  if (run.state === 'write') {
    return (
      <div
        role="alertdialog"
        aria-label="Confirm the change"
        className="flex flex-col gap-1.5 rounded border border-warning/50 bg-warning/5 p-2 text-2xs"
      >
        <p className="text-fg">
          {run.statement} changes <span className="font-mono">{target}</span> and is committed as
          soon as it succeeds; it cannot be undone from S.T.A.R.K.. Run it?
        </p>
        {run.warnings.map((w) => (
          <p key={w} className="text-warning">
            {w}
          </p>
        ))}
        <div className="flex flex-wrap gap-1.5">
          <Button size="xs" variant="secondary" autoFocus onClick={onCancel}>
            Cancel
          </Button>
          <Button
            size="xs"
            variant={run.warnings.length ? 'danger' : 'primary'}
            onClick={() => onConfirm(run.sql)}
          >
            Run it
          </Button>
          <Button size="xs" variant="ghost" onClick={() => onWorkshop(run.sql)}>
            Open in the Workshop
          </Button>
        </div>
      </div>
    );
  }
  const r = run.result;
  if (r.kind !== 'rows') {
    const affected = r.affectedRows;
    return (
      <p className="text-2xs text-fg-muted" aria-label="Result summary">
        Done
        {r.statement !== 'CREATE' && r.statement !== 'DROP' && r.statement !== 'ALTER'
          ? `: ${affected} row${affected === 1 ? '' : 's'} affected`
          : ''}{' '}
        in {Math.round(r.durationMs)} ms.
      </p>
    );
  }
  const rows = r.rows.slice(0, GRID_ROWS);
  return (
    <div className="flex min-h-0 flex-col gap-1">
      <p className="text-2xs text-fg-muted" aria-label="Result summary">
        {r.rowCount} row{r.rowCount === 1 ? '' : 's'}
        {r.truncated || r.rowCount > GRID_ROWS ? ` (showing ${rows.length})` : ''} ·{' '}
        {Math.round(r.durationMs)} ms
      </p>
      <Grid
        label="Result"
        columns={r.columns}
        rows={rows}
        className="max-h-72 rounded border border-border"
      />
    </div>
  );
}

function Grid({
  label,
  columns,
  rows,
  className,
}: {
  label: string;
  columns: Pick<ResultColumn, 'name' | 'numeric'>[];
  rows: Cell[][];
  className?: string;
}) {
  return (
    <div className={cn('overflow-auto', className)}>
      <table aria-label={label} className="w-max min-w-full border-collapse font-mono text-[11px]">
        <thead className="sticky top-0 bg-surface">
          <tr>
            {columns.map((c, i) => (
              <th
                key={`${c.name}:${i}`}
                className="border-b border-border px-1.5 py-0.5 text-left font-semibold text-fg-muted"
              >
                {c.name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i} className="odd:bg-bg">
              {row.map((cell, j) => (
                <td
                  key={j}
                  className={cn(
                    'max-w-60 truncate border-b border-border/40 px-1.5 py-0.5',
                    cell === null && 'text-fg-subtle italic',
                    columns[j]?.numeric && 'text-right',
                  )}
                  title={cell === null ? 'NULL' : cellText(cell).slice(0, 500)}
                >
                  {cell === null ? 'NULL' : cellText(cell)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
