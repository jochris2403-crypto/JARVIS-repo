import {
  ELASTIC_PAGE_MAX,
  ELASTIC_WINDOW_MAX,
  type ElasticBrowseResponse,
  type TableInfo,
} from '@jarvis/shared';
import {
  ArrowDownWideNarrow,
  ArrowUpNarrowWide,
  Braces,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  Copy,
  RefreshCw,
  Search,
  Table2,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { browseElastic } from '@/api/query';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { Select } from '@/components/ui/select';
import { Spinner } from '@/components/ui/spinner';
import { copyText } from '@/lib/clipboard';
import { errorMessage } from '@/lib/errors';
import { notify } from '@/lib/notify';
import { cn, formatCount } from '@/lib/utils';
import { useConnectionStore } from '@/stores/connection-store';
import { ResultTable } from '../query/results-panel';

const PAGE_SIZES = [25, 50, 100, 250, 500].filter((n) => n <= ELASTIC_PAGE_MAX);

/** Field types Elasticsearch can sort on without fielddata. */
const SORTABLE = new Set([
  'keyword',
  'long',
  'integer',
  'short',
  'byte',
  'double',
  'float',
  'half_float',
  'scaled_float',
  'unsigned_long',
  'date',
  'date_nanos',
  'boolean',
  'ip',
  'version',
  'constant_keyword',
]);

type View = 'table' | 'json';
type Loaded = { key: string; result: ElasticBrowseResponse } | { key: string; error: string };

/**
 * Discover for an Elasticsearch index, data stream or alias: a Lucene query-string
 * search, sorting on any sortable field, from/size paging (up to the index's result
 * window), and each hit as a row or as its JSON document.
 */
export function ElasticBrowser({ cluster, table }: { cluster: string; table: TableInfo }) {
  const connectionId = useConnectionStore((s) => s.activeId);
  const [draft, setDraft] = useState('');
  const [query, setQuery] = useState('');
  const [sortField, setSortField] = useState('');
  const [direction, setDirection] = useState<'asc' | 'desc'>('desc');
  const [size, setSize] = useState(50);
  const [page, setPage] = useState(0);
  const [view, setView] = useState<View>('table');
  const [reload, setReload] = useState(0);
  const [loaded, setLoaded] = useState<Loaded | null>(null);

  const sortable = useMemo(
    () => table.columns.filter((c) => c.name !== '_id' && SORTABLE.has(c.dataType)),
    [table.columns],
  );
  const from = page * size;
  const requestKey = JSON.stringify([
    connectionId,
    cluster,
    table.name,
    query,
    sortField,
    direction,
    size,
    from,
    reload,
  ]);
  const status: 'loading' | 'ready' | 'error' =
    loaded?.key !== requestKey ? 'loading' : 'error' in loaded ? 'error' : 'ready';

  useEffect(() => {
    if (!connectionId) return;
    const controller = new AbortController();
    browseElastic(
      connectionId,
      cluster,
      {
        index: table.name,
        query,
        from,
        size,
        ...(sortField ? { sort: { field: sortField, direction } } : {}),
      },
      controller.signal,
    ).then(
      (result) => setLoaded({ key: requestKey, result }),
      (error: unknown) => {
        if (!controller.signal.aborted) setLoaded({ key: requestKey, error: errorMessage(error) });
      },
    );
    return () => controller.abort();
    // requestKey captures every input of the request.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestKey]);

  const result = loaded && loaded.key === requestKey && 'result' in loaded ? loaded.result : null;
  const error = loaded && loaded.key === requestKey && 'error' in loaded ? loaded.error : null;
  const reachable = Math.min(result?.total ?? 0, ELASTIC_WINDOW_MAX);
  const lastPage = Math.max(0, Math.ceil(reachable / size) - 1);

  const search = (event: FormEvent) => {
    event.preventDefault();
    setQuery(draft.trim());
    setPage(0);
  };
  const clear = () => {
    setDraft('');
    setQuery('');
    setPage(0);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <form
        onSubmit={search}
        role="search"
        aria-label="Search documents"
        className="flex items-center gap-2 border-b border-border bg-surface px-3 py-2"
      >
        <Search className="size-3.5 text-fg-subtle" />
        <Input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder='Lucene query, e.g. status:active AND price:>100 or "exact phrase"'
          aria-label="Query"
          className="h-7 flex-1 font-mono text-xs"
          spellCheck={false}
          autoCapitalize="none"
        />
        <Button type="submit" size="sm">
          Search
        </Button>
        {query && (
          <Button size="sm" variant="ghost" onClick={clear}>
            <X /> Clear
          </Button>
        )}
      </form>

      <div className="flex h-9 shrink-0 items-center gap-2 border-b border-border bg-surface px-3 text-xs">
        <Badge>
          {table.engine === 'alias'
            ? 'Alias'
            : table.engine === 'data stream'
              ? 'Data stream'
              : 'Index'}
        </Badge>
        <span className="text-fg-muted" aria-live="polite">
          {result ? (
            <>
              {result.total === 0
                ? 'No documents'
                : `${formatCount(from + 1)}–${formatCount(from + result.rows.length)} of ${
                    result.totalRelation === 'gte' ? 'more than ' : ''
                  }${formatCount(result.total)} documents`}
              {' · '}
              {formatCount(result.tookMs)} ms
            </>
          ) : (
            ' '
          )}
        </span>
        <div className="ml-auto flex items-center gap-1.5">
          <Select
            aria-label="Sort by"
            className="h-7 w-44"
            value={sortField}
            onChange={(e) => {
              setSortField(e.target.value);
              setPage(0);
            }}
          >
            <option value="">Sort by relevance</option>
            {sortable.map((c) => (
              <option key={c.name} value={c.name}>
                {c.name}
              </option>
            ))}
          </Select>
          {sortField && (
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={
                direction === 'asc'
                  ? 'Ascending (switch to descending)'
                  : 'Descending (switch to ascending)'
              }
              onClick={() => {
                setDirection((d) => (d === 'asc' ? 'desc' : 'asc'));
                setPage(0);
              }}
            >
              {direction === 'asc' ? <ArrowUpNarrowWide /> : <ArrowDownWideNarrow />}
            </Button>
          )}
          <Select
            aria-label="Documents per page"
            className="h-7 w-28"
            value={String(size)}
            onChange={(e) => {
              setSize(Number(e.target.value));
              setPage(0);
            }}
          >
            {PAGE_SIZES.map((n) => (
              <option key={n} value={n}>
                {n} / page
              </option>
            ))}
          </Select>
          <SegmentedControl
            aria-label="Document view"
            value={view}
            onChange={setView}
            options={[
              { value: 'table' as View, label: 'Table', icon: Table2 },
              { value: 'json' as View, label: 'JSON', icon: Braces },
            ]}
          />
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label="Previous page"
            disabled={page === 0}
            onClick={() => setPage((p) => Math.max(0, p - 1))}
          >
            <ChevronLeft />
          </Button>
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label="Next page"
            disabled={status !== 'ready' || page >= lastPage}
            onClick={() => setPage((p) => p + 1)}
          >
            <ChevronRight />
          </Button>
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label="Reload documents"
            onClick={() => setReload((n) => n + 1)}
          >
            <RefreshCw className={cn(status === 'loading' && 'animate-spin')} />
          </Button>
        </div>
      </div>

      {error !== null ? (
        <div className="flex flex-1 items-center justify-center">
          <EmptyState icon={CircleAlert} title="Could not search" description={error} />
        </div>
      ) : result ? (
        result.rows.length === 0 ? (
          <div className="flex flex-1 items-center justify-center">
            <EmptyState
              icon={Search}
              title="No documents"
              description={
                query
                  ? `Nothing in ${table.name} matches “${query}”.`
                  : `${table.name} has no documents.`
              }
            />
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col">
            {view === 'table' ? (
              <ResultTable columns={result.columns} rows={result.rows} offset={from} />
            ) : (
              <ol aria-label="Documents" className="min-h-0 flex-1 space-y-2 overflow-auto p-3">
                {result.documents.map((doc, i) => (
                  <li
                    key={`${String(result.rows[i]?.[0] ?? i)}:${i}`}
                    className="rounded-md border border-border bg-surface"
                  >
                    <div className="flex items-center gap-2 border-b border-border px-2 py-1 text-2xs text-fg-muted">
                      <span className="font-mono tabular-nums">#{from + i + 1}</span>
                      <span className="font-mono text-fg">{String(result.rows[i]?.[0] ?? '')}</span>
                      <span className="font-mono">{String(result.rows[i]?.[1] ?? '')}</span>
                    </div>
                    <pre className="overflow-x-auto px-2 py-1.5 font-mono text-xs leading-relaxed text-fg">
                      {JSON.stringify(doc, null, 2)}
                    </pre>
                  </li>
                ))}
              </ol>
            )}
            <div className="flex shrink-0 items-center gap-2 border-t border-border bg-surface px-3 py-1 font-mono text-2xs text-fg-subtle">
              <span className="truncate">{result.request.split('\n')[0]}</span>
              <span>· {formatCount(result.durationMs)} ms</span>
              {result.total > ELASTIC_WINDOW_MAX && page >= lastPage && (
                <span className="text-warning">
                  · Paging stops at {formatCount(ELASTIC_WINDOW_MAX)} documents: narrow the search.
                </span>
              )}
              <Button
                size="sm"
                variant="ghost"
                className="ml-auto h-6"
                onClick={() =>
                  void copyText(result.request).then((ok) =>
                    ok
                      ? notify('success', 'Copied the search request')
                      : notify('error', 'Could not copy'),
                  )
                }
              >
                <Copy /> Copy request
              </Button>
            </div>
          </div>
        )
      ) : (
        <div
          role="status"
          className="flex flex-1 items-center justify-center gap-2 text-sm text-fg-muted"
        >
          <Spinner label="Searching…" /> Searching…
        </div>
      )}
    </div>
  );
}
