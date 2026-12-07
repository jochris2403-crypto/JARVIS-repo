import { getEngine, type HistoryEntry, type HistoryListQuery } from '@jarvis/shared';
import { Blocks, Copy, History, Play, Search, SquareTerminal, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { Spinner } from '@/components/ui/spinner';
import { Tooltip } from '@/components/ui/tooltip';
import * as api from '@/api/history';
import { useOpenQuery } from '@/features/saved/use-open-query';
import { copyText } from '@/lib/clipboard';
import { errorMessage } from '@/lib/errors';
import { notify } from '@/lib/notify';
import { cn, formatCount } from '@/lib/utils';
import { useConnectionStore } from '@/stores/connection-store';
import { useHistoryStore } from './history-store';
import {
  formatMs,
  outcomeText,
  STATUS_CLASS,
  STATUS_ICON,
  STATUS_LABEL,
  sqlSummary,
} from './history-format';
import { names } from '@/lib/names';
import { WorkspaceName } from '@/components/names';

const SEARCH_DEBOUNCE_MS = 250;
const PAGE = 200;

interface Filters {
  connectionId: string;
  database: string;
  status: string;
  mode: string;
  search: string;
}

const NO_FILTERS: Filters = { connectionId: '', database: '', status: '', mode: '', search: '' };

/** The full query history: search, filter, reopen, re-run, copy, delete, clear. */
export function HistoryDialog() {
  const open = useHistoryStore((s) => s.dialogOpen);
  const setOpen = useHistoryStore((s) => s.setDialogOpen);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="top-[6%] flex h-[86vh] max-w-5xl flex-col">
        {open && <HistoryPanel onClose={() => setOpen(false)} />}
      </DialogContent>
    </Dialog>
  );
}

function HistoryPanel({ onClose }: { onClose: () => void }) {
  const profiles = useConnectionStore((s) => s.profiles);
  const activeEngine = useConnectionStore(
    (s) => s.profiles.find((p) => p.id === s.activeId)?.engine,
  );
  const activeId = useConnectionStore((s) => s.activeId);
  const activeDatabases = useConnectionStore((s) => s.databases);
  const revision = useHistoryStore((s) => s.revision);
  const removeEntry = useHistoryStore((s) => s.remove);
  const clear = useHistoryStore((s) => s.clear);
  const openQuery = useOpenQuery();

  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const [search, setSearch] = useState('');
  const [limit, setLimit] = useState(PAGE);
  const [result, setResult] = useState<{ entries: HistoryEntry[]; total: number } | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);

  // Typing settles before the list reloads.
  useEffect(() => {
    const timer = setTimeout(() => {
      setFilters((f) => (f.search === search ? f : { ...f, search }));
      setLimit(PAGE);
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    const controller = new AbortController();
    const query: HistoryListQuery = {
      connectionId: filters.connectionId || undefined,
      database: filters.database || undefined,
      status: (filters.status || undefined) as HistoryListQuery['status'],
      mode: (filters.mode || undefined) as HistoryListQuery['mode'],
      search: filters.search.trim() || undefined,
      limit,
    };
    api
      .listHistory(query, controller.signal)
      .then((next) => {
        setResult(next);
        setLoadError(null);
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setLoadError(errorMessage(error));
      });
    return () => controller.abort();
  }, [filters, limit, revision]);

  const setFilter = (key: keyof Filters, value: string) => {
    setLimit(PAGE);
    setFilters((f) => ({
      ...f,
      [key]: value,
      // A database belongs to a connection.
      ...(key === 'connectionId' ? { database: '' } : {}),
    }));
  };

  // Names follow the engine: the filtered connection's, else the active one's.
  const engine = profiles.find((p) => p.id === filters.connectionId)?.engine ?? activeEngine;
  const noun = getEngine(engine).databaseNoun;
  const databaseOptions = useMemo(() => {
    const names = new Set<string>();
    for (const e of result?.entries ?? []) {
      if (!filters.connectionId || e.connectionId === filters.connectionId) names.add(e.database);
    }
    if (filters.connectionId && filters.connectionId === activeId) {
      for (const d of activeDatabases) if (!d.system) names.add(d.name);
    }
    if (filters.database) names.add(filters.database);
    return [...names].sort((a, b) => a.localeCompare(b));
  }, [result, filters.connectionId, filters.database, activeId, activeDatabases]);

  const connectionName = (id: string) => profiles.find((p) => p.id === id)?.name;
  const filtering = Object.values(filters).some(Boolean);
  const clearTarget = filters.connectionId ? connectionName(filters.connectionId) : undefined;

  const reopen = async (entry: HistoryEntry, run: boolean) => {
    if (await openQuery(entry, { run })) onClose();
  };
  const copy = async (entry: HistoryEntry) => {
    const ok = await copyText(entry.sql);
    notify(ok ? 'success' : 'error', ok ? 'SQL copied' : 'Could not copy the SQL');
  };

  return (
    <>
      <DialogHeader className="pr-12">
        <DialogTitle className="flex items-center gap-2">
          <History className="size-4 text-accent" /> Query history
        </DialogTitle>
        <DialogDescription>
          Every query run from the <WorkspaceName id="query" />, newest first. Results are not
          stored — run a query again to see its rows.
        </DialogDescription>
      </DialogHeader>

      <div
        role="search"
        className="flex flex-wrap items-center gap-2 border-b border-border px-5 py-2.5"
      >
        <label className="relative flex min-w-56 flex-1 items-center">
          <Search className="pointer-events-none absolute left-2.5 size-3.5 text-fg-subtle" />
          <Input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={`Search SQL, ${noun} or error`}
            aria-label="Search history"
            className="h-7 pl-8 text-xs"
          />
        </label>
        <Select
          aria-label="Connection"
          value={filters.connectionId}
          onChange={(e) => setFilter('connectionId', e.target.value)}
          className="h-7 w-44 text-xs"
        >
          <option value="">All connections</option>
          {profiles.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </Select>
        <Select
          aria-label={noun[0]!.toUpperCase() + noun.slice(1)}
          value={filters.database}
          onChange={(e) => setFilter('database', e.target.value)}
          className="h-7 w-40 text-xs"
        >
          <option value="">All {getEngine(engine).databaseNounPlural}</option>
          {databaseOptions.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </Select>
        <Select
          aria-label="Status"
          value={filters.status}
          onChange={(e) => setFilter('status', e.target.value)}
          className="h-7 w-32 text-xs"
        >
          <option value="">Any status</option>
          <option value="success">Succeeded</option>
          <option value="error">Failed</option>
          <option value="cancelled">Cancelled</option>
        </Select>
        <Select
          aria-label="Mode"
          value={filters.mode}
          onChange={(e) => setFilter('mode', e.target.value)}
          className="h-7 w-28 text-xs"
        >
          <option value="">Any mode</option>
          <option value="visual">Visual</option>
          <option value="sql">SQL</option>
        </Select>
        {filtering && (
          <Button
            size="xs"
            variant="ghost"
            onClick={() => {
              setSearch('');
              setFilters(NO_FILTERS);
            }}
          >
            Reset
          </Button>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {loadError && !result ? (
          <p role="alert" className="px-5 py-6 text-sm text-danger">
            Could not load the history. {loadError}
          </p>
        ) : !result ? (
          <div role="status" className="flex items-center gap-2 px-5 py-6 text-sm text-fg-muted">
            <Spinner label="Loading history" /> Loading history…
          </div>
        ) : result.entries.length === 0 ? (
          <EmptyState
            icon={History}
            title={filtering ? 'No matching queries' : 'No queries yet'}
            description={
              filtering
                ? 'Nothing in the history matches these filters.'
                : `Queries you run in the ${names().workspace('query')} appear here.`
            }
            className="py-14"
          />
        ) : (
          <ul aria-label="History entries" className="divide-y divide-border">
            {result.entries.map((entry) => {
              const StatusIcon = STATUS_ICON[entry.status];
              const isOpen = expanded === entry.id;
              const started = new Date(entry.startedAt);
              return (
                <li key={entry.id} className="group px-5 py-2 hover:bg-surface-hover/60">
                  <div className="flex items-start gap-3">
                    <StatusIcon
                      aria-label={STATUS_LABEL[entry.status]}
                      className={cn('mt-0.5 size-3.5 shrink-0', STATUS_CLASS[entry.status])}
                    />
                    <button
                      type="button"
                      aria-expanded={isOpen}
                      onClick={() => setExpanded(isOpen ? null : entry.id)}
                      className="flex min-w-0 flex-1 flex-col gap-1 rounded-sm text-left focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                    >
                      <span
                        className={cn(
                          'font-mono text-xs text-fg',
                          isOpen ? 'break-all whitespace-pre-wrap' : 'truncate',
                        )}
                      >
                        {isOpen ? entry.sql || sqlSummary(entry) : sqlSummary(entry)}
                      </span>
                      <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-2xs text-fg-subtle">
                        <time dateTime={entry.startedAt} title={started.toLocaleString()}>
                          {started.toLocaleString()}
                        </time>
                        <span>·</span>
                        <span className="font-mono">
                          {connectionName(entry.connectionId) ?? 'deleted connection'} /{' '}
                          {entry.database}
                        </span>
                        <Badge tone={entry.mode === 'visual' ? 'accent' : 'neutral'}>
                          {entry.mode === 'visual' ? (
                            <Blocks className="size-2.5" />
                          ) : (
                            <SquareTerminal className="size-2.5" />
                          )}
                          {entry.mode === 'visual' ? 'Visual' : 'SQL'}
                        </Badge>
                        <span className="tabular-nums">{formatMs(entry.durationMs)}</span>
                        <span
                          className={cn(
                            entry.status === 'error' ? 'text-danger' : 'text-fg-muted',
                            !isOpen && 'max-w-md truncate',
                          )}
                        >
                          {outcomeText(entry)}
                        </span>
                      </span>
                    </button>
                    <div className="flex shrink-0 items-center gap-0.5 opacity-60 group-hover:opacity-100 focus-within:opacity-100">
                      <Tooltip content={`Open in the ${names().workspace('query')}`}>
                        <Button
                          size="icon-xs"
                          variant="ghost"
                          aria-label="Open in builder"
                          onClick={() => void reopen(entry, false)}
                        >
                          {entry.mode === 'visual' ? <Blocks /> : <SquareTerminal />}
                        </Button>
                      </Tooltip>
                      <Tooltip content="Run again">
                        <Button
                          size="icon-xs"
                          variant="ghost"
                          aria-label="Run again"
                          disabled={!entry.sql && !entry.builder}
                          onClick={() => void reopen(entry, true)}
                        >
                          <Play />
                        </Button>
                      </Tooltip>
                      <Tooltip content="Copy SQL">
                        <Button
                          size="icon-xs"
                          variant="ghost"
                          aria-label="Copy SQL"
                          disabled={!entry.sql}
                          onClick={() => void copy(entry)}
                        >
                          <Copy />
                        </Button>
                      </Tooltip>
                      <Tooltip content="Delete from history">
                        <Button
                          size="icon-xs"
                          variant="ghost"
                          aria-label="Delete from history"
                          onClick={() => void removeEntry(entry.id)}
                        >
                          <Trash2 />
                        </Button>
                      </Tooltip>
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
        {result && result.entries.length < result.total && (
          <div className="flex justify-center py-3">
            <Button size="sm" onClick={() => setLimit((l) => Math.min(l + PAGE, 1000))}>
              Show more
            </Button>
          </div>
        )}
      </div>

      <DialogFooter className="justify-between">
        <span className="text-2xs text-fg-subtle tabular-nums">
          {result
            ? `${formatCount(result.entries.length)} of ${formatCount(result.total)} ${result.total === 1 ? 'entry' : 'entries'}`
            : ''}
        </span>
        <Button
          size="sm"
          variant="ghost"
          disabled={!result || result.total === 0}
          onClick={() => setConfirmClear(true)}
        >
          <Trash2 /> {clearTarget ? `Clear history for ${clearTarget}` : 'Clear all history'}
        </Button>
      </DialogFooter>

      <ConfirmDialog
        open={confirmClear}
        onOpenChange={setConfirmClear}
        destructive
        title={clearTarget ? `Clear the history for ${clearTarget}?` : 'Clear all query history?'}
        description={
          clearTarget
            ? `Every recorded run on ${clearTarget} is removed from S.T.A.R.K.. Saved queries and the database are not affected.`
            : 'Every recorded run on every connection is removed from S.T.A.R.K.. Saved queries and the databases are not affected.'
        }
        confirmLabel="Clear history"
        onConfirm={() => clear(filters.connectionId || undefined)}
      />
    </>
  );
}
