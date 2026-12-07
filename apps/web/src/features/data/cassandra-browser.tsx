import { CASSANDRA_PAGE_MAX, type CassandraBrowseResponse, type TableInfo } from '@jarvis/shared';
import {
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  KeyRound,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { browseCassandra } from '@/api/query';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { Spinner } from '@/components/ui/spinner';
import { errorMessage } from '@/lib/errors';
import { cn, formatCount } from '@/lib/utils';
import { useConnectionStore } from '@/stores/connection-store';
import { ResultTable } from '../query/results-panel';

const PAGE_SIZES = [50, 100, 250, 500, 1000].filter((n) => n <= CASSANDRA_PAGE_MAX);

type Loaded = { key: string; result: CassandraBrowseResponse } | { key: string; error: string };

type Load =
  | { status: 'loading' }
  | { status: 'ready'; result: CassandraBrowseResponse }
  | { status: 'error'; message: string };

/**
 * Browse mode for a Cassandra table. Cassandra reads in token order and cannot
 * skip to page N or count rows cheaply, so pages go forward (and back through the
 * pages already read). With every partition-key column filled in, only that partition
 * is read — the efficient way to look at a Cassandra table.
 */
export function CassandraBrowser({ keyspace, table }: { keyspace: string; table: TableInfo }) {
  const connectionId = useConnectionStore((s) => s.activeId);
  const partitionColumns = table.columns.filter((c) => c.extra === 'PARTITION KEY');
  const clustering = table.columns.filter((c) => c.extra.startsWith('CLUSTERING'));
  const [pageSize, setPageSize] = useState(100);
  /** The partition key typed in the form, and the one applied to the pages shown. */
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [applied, setApplied] = useState<Record<string, string>>({});
  /** Page states of the pages read so far; index i starts page i (page 0 has none). */
  const [states, setStates] = useState<(string | undefined)[]>([undefined]);
  const [pageIndex, setPageIndex] = useState(0);
  const [reload, setReload] = useState(0);
  const [loaded, setLoaded] = useState<Loaded | null>(null);

  const pageState = states[pageIndex];
  const partitionKey = Object.keys(applied).length > 0 ? applied : undefined;
  const requestKey = JSON.stringify([
    connectionId,
    keyspace,
    table.name,
    pageSize,
    pageState,
    applied,
    reload,
    pageIndex,
  ]);
  const load: Load =
    loaded?.key !== requestKey
      ? { status: 'loading' }
      : 'error' in loaded
        ? { status: 'error', message: loaded.error }
        : { status: 'ready', result: loaded.result };

  useEffect(() => {
    if (!connectionId) return;
    const controller = new AbortController();
    browseCassandra(
      connectionId,
      keyspace,
      { table: table.name, pageSize, pageState, partitionKey },
      controller.signal,
    ).then(
      (result) => {
        setLoaded({ key: requestKey, result });
        if (result.pageState) {
          setStates((s) => {
            const next = s.slice(0, pageIndex + 1);
            next[pageIndex + 1] = result.pageState ?? undefined;
            return next;
          });
        }
      },
      (error: unknown) => {
        if (!controller.signal.aborted) setLoaded({ key: requestKey, error: errorMessage(error) });
      },
    );
    return () => controller.abort();
    // requestKey captures every input of the request.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestKey]);

  const restart = () => {
    setStates([undefined]);
    setPageIndex(0);
  };
  const apply = (event: FormEvent) => {
    event.preventDefault();
    const filled = Object.fromEntries(Object.entries(draft).filter(([, v]) => v.trim() !== ''));
    setApplied(filled);
    restart();
  };
  const clear = () => {
    setDraft({});
    setApplied({});
    restart();
  };

  const result = load.status === 'ready' ? load.result : null;
  const hasNext = states[pageIndex + 1] !== undefined && result?.pageState !== null;
  const allFilled = partitionColumns.every((c) => (draft[c.name] ?? '').trim() !== '');
  const offset = pageIndex * pageSize;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <form
        onSubmit={apply}
        aria-label="Partition key"
        className="flex flex-wrap items-end gap-2 border-b border-border bg-surface px-3 py-2"
      >
        <KeyRound className="mb-1.5 size-3.5 text-fg-subtle" />
        {partitionColumns.map((c) => (
          <label key={c.name} className="flex flex-col gap-0.5">
            <span className="text-2xs text-fg-muted">
              <span className="font-mono text-fg">{c.name}</span> {c.columnType}
            </span>
            <Input
              value={draft[c.name] ?? ''}
              onChange={(e) => setDraft((d) => ({ ...d, [c.name]: e.target.value }))}
              placeholder="="
              className="h-7 w-44 font-mono text-xs"
              aria-label={`Partition key ${c.name}`}
            />
          </label>
        ))}
        <Button type="submit" size="sm" disabled={!allFilled}>
          <Search /> Read partition
        </Button>
        {partitionKey && (
          <Button size="sm" variant="ghost" onClick={clear}>
            <X /> All rows
          </Button>
        )}
        <p className="mb-1 ml-1 text-2xs text-fg-subtle">
          {partitionKey
            ? 'Showing one partition.'
            : 'Fill in the whole partition key to read one partition; otherwise every row is read in token order.'}
          {clustering.length > 0 && (
            <>
              {' '}
              Rows in a partition are ordered by{' '}
              <span className="font-mono">{clustering.map((c) => c.name).join(', ')}</span>.
            </>
          )}
        </p>
      </form>

      <div className="flex h-9 shrink-0 items-center gap-2 border-b border-border bg-surface px-3 text-xs">
        <Badge>{table.type === 'view' ? 'Materialized view' : 'Table'}</Badge>
        <span className="text-fg-muted">
          Page {pageIndex + 1}
          {result && (
            <>
              {' '}
              · rows {formatCount(offset + (result.rows.length ? 1 : 0))}–
              {formatCount(offset + result.rows.length)}
              {result.pageState === null ? ' (end)' : ''}
            </>
          )}
        </span>
        <div className="ml-auto flex items-center gap-1.5">
          <Select
            aria-label="Rows per page"
            className="h-7 w-28"
            value={String(pageSize)}
            onChange={(e) => {
              setPageSize(Number(e.target.value));
              restart();
            }}
          >
            {PAGE_SIZES.map((n) => (
              <option key={n} value={n}>
                {n} / page
              </option>
            ))}
          </Select>
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label="Previous page"
            disabled={pageIndex === 0}
            onClick={() => setPageIndex((i) => Math.max(0, i - 1))}
          >
            <ChevronLeft />
          </Button>
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label="Next page"
            disabled={!hasNext || load.status !== 'ready'}
            onClick={() => setPageIndex((i) => i + 1)}
          >
            <ChevronRight />
          </Button>
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label="Reload rows"
            onClick={() => setReload((n) => n + 1)}
          >
            <RefreshCw className={cn(load.status === 'loading' && 'animate-spin')} />
          </Button>
        </div>
      </div>

      {load.status === 'error' ? (
        <div className="flex flex-1 items-center justify-center">
          <EmptyState icon={CircleAlert} title="Could not read rows" description={load.message} />
        </div>
      ) : result ? (
        result.rows.length === 0 ? (
          <div className="flex flex-1 items-center justify-center">
            <EmptyState
              icon={Search}
              title={partitionKey ? 'No rows in this partition' : 'No rows'}
              description={`${table.name} has no rows${partitionKey ? ' with this partition key' : ''}.`}
            />
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col">
            <ResultTable columns={result.columns} rows={result.rows} offset={offset} />
            <p className="shrink-0 border-t border-border bg-surface px-3 py-1 font-mono text-2xs text-fg-subtle">
              {result.cql} · {formatCount(result.durationMs)} ms
            </p>
          </div>
        )
      ) : (
        <div
          role="status"
          className="flex flex-1 items-center justify-center gap-2 text-sm text-fg-muted"
        >
          <Spinner label="Reading rows…" /> Reading rows…
        </div>
      )}
    </div>
  );
}
