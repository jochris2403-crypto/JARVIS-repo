import type { Cell, QueryResult, ResultColumn } from '@jarvis/shared';
import {
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  CircleSlash,
  Play,
  Radio,
  Rows3,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Kbd } from '@/components/ui/kbd';
import { Select } from '@/components/ui/select';
import { Spinner } from '@/components/ui/spinner';
import { Switch } from '@/components/ui/switch';
import { Tooltip } from '@/components/ui/tooltip';
import { formatRelativeTime } from '@/lib/utils';
import { changeCount, LIVE_INTERVALS_MS, type ResultChanges } from './live';
import { toSpec } from './model';
import { cn, formatCount, modKeyLabel } from '@/lib/utils';
import { useQueryStore } from '@/stores/query-store';
import { useQueryDialect } from './engine';

function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 100);
    return () => clearInterval(timer);
  }, []);
  return <span className="font-mono tabular-nums">{((now - since) / 1000).toFixed(1)} s</span>;
}

export function CellValue({ value }: { value: Cell }) {
  if (value === null) return <span className="text-fg-subtle italic">NULL</span>;
  if (typeof value === 'object') {
    return (
      <span className="text-fg-muted" title={`${value.bytes} bytes of binary data`}>
        0x{value.binary}
        {value.bytes * 2 > value.binary.length ? '…' : ''}{' '}
        <span className="text-fg-subtle">({value.bytes} B)</span>
      </span>
    );
  }
  if (typeof value === 'boolean') return <>{value ? 'true' : 'false'}</>;
  if (value === '') return <span className="text-fg-subtle italic">empty</span>;
  return <>{String(value)}</>;
}

/** Execution status and the result grid for the most recent run. */
export function ResultsPanel({ className }: { className?: string }) {
  const run = useQueryStore((s) => s.run);
  const execute = useQueryStore((s) => s.execute);
  const cancel = useQueryStore((s) => s.cancel);
  const canRun = useQueryStore((s) => s.builder.tables.length > 0 && s.issues.length === 0);

  return (
    <section aria-label="Results" className={cn('flex min-h-0 flex-col bg-bg', className)}>
      {run.status === 'success' ? (
        <ResultGrid result={run.result} />
      ) : (
        <div className="flex flex-1 items-center justify-center">
          {run.status === 'idle' && (
            <EmptyState
              icon={Rows3}
              title="No results yet"
              description={
                canRun ? (
                  <>
                    Run the query to see its rows here.{' '}
                    <span className="inline-flex gap-0.5 align-middle">
                      <Kbd>{modKeyLabel}</Kbd>
                      <Kbd>↵</Kbd>
                    </span>
                  </>
                ) : (
                  'Choose a table to start building a query.'
                )
              }
              actions={
                canRun && (
                  <Button variant="primary" onClick={() => void execute()}>
                    <Play /> Run query
                  </Button>
                )
              }
            />
          )}
          {run.status === 'running' && (
            <div role="status" className="flex flex-col items-center gap-3 text-sm text-fg-muted">
              <div className="flex items-center gap-2.5">
                <Spinner label="Running query" />
                {run.cancelling ? 'Cancelling…' : 'Running query…'}{' '}
                <Elapsed since={run.startedAt} />
              </div>
              <Button size="sm" disabled={run.cancelling} onClick={() => void cancel()}>
                <CircleSlash /> Cancel query
              </Button>
            </div>
          )}
          {run.status === 'cancelled' && (
            <EmptyState
              icon={CircleSlash}
              title="Query cancelled"
              description="The query was stopped on the server before it finished."
              actions={
                <Button onClick={() => void execute()}>
                  <Play /> Run again
                </Button>
              }
            />
          )}
          {run.status === 'error' && (
            <div
              role="alert"
              className="flex max-w-xl flex-col items-center gap-3 px-6 text-center"
            >
              <div className="flex size-9 items-center justify-center rounded-lg bg-danger-muted text-danger">
                <CircleAlert className="size-4" />
              </div>
              <h3 className="text-sm font-semibold">
                {run.code === 'QUERY_TIMEOUT' ? 'Query timed out' : 'The query failed'}
              </h3>
              <p className="font-mono text-xs leading-relaxed text-fg-muted">{run.message}</p>
              {run.mysqlCode && (
                <p className="font-mono text-2xs text-fg-subtle">{run.mysqlCode}</p>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}

/** Re-renders every second so "updated 3s ago" stays true. */
function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  return now;
}

function LiveControls() {
  const live = useQueryStore((s) => s.live);
  const setLive = useQueryStore((s) => s.setLive);
  const setLiveInterval = useQueryStore((s) => s.setLiveInterval);
  // The draft was edited after the run: Live keeps showing the query that ran.
  const stale = useQueryStore((s) => {
    if (!s.live.enabled || !s.lastSpec || s.issues.length > 0 || s.builder.tables.length === 0)
      return false;
    return JSON.stringify(toSpec(s.builder)) !== JSON.stringify(s.lastSpec);
  });
  const now = useNow(live.enabled);
  const changes = changeCount(live.changes);

  return (
    <div className="flex items-center gap-2">
      <Tooltip content="Re-run this query on an interval and highlight what changes">
        <label className="flex cursor-pointer items-center gap-1.5 text-fg-muted">
          <Switch
            aria-label="Live"
            checked={live.enabled}
            onCheckedChange={(checked) => setLive(checked)}
          />
          <span className={cn('font-medium', live.enabled && 'text-accent')}>Live</span>
        </label>
      </Tooltip>
      {live.enabled && (
        <>
          <span className="text-2xs text-fg-subtle">every</span>
          <Select
            aria-label="Refresh every"
            className="w-16"
            value={String(live.intervalMs)}
            onChange={(e) => setLiveInterval(Number(e.target.value))}
          >
            {LIVE_INTERVALS_MS.map((ms) => (
              <option key={ms} value={ms}>
                {ms / 1000}s
              </option>
            ))}
          </Select>
          <span
            role="status"
            aria-live="polite"
            className="flex items-center gap-1.5 text-2xs text-fg-subtle"
          >
            <Radio
              aria-hidden
              className={cn(
                'size-3 text-accent',
                live.polling && 'animate-[jarvis-pulse_1s_ease-in-out_infinite]',
              )}
            />
            {live.lastPolledAt
              ? `updated ${formatRelativeTime(live.lastPolledAt, now)}`
              : 'starting…'}
            {live.changes && changes > 0 && live.changedAt && (
              <span className="text-accent">
                · {describeChanges(live.changes)} {formatRelativeTime(live.changedAt, now)}
              </span>
            )}
          </span>
          {stale && (
            <span
              className="text-2xs text-warning"
              title="Run the query to make Live follow your changes"
            >
              showing the last run query
            </span>
          )}
        </>
      )}
    </div>
  );
}

function describeChanges(
  changes: NonNullable<ReturnType<typeof useQueryStore.getState>['live']['changes']>,
) {
  const parts: string[] = [];
  if (changes.cells.size > 0)
    parts.push(
      `${formatCount(changes.cells.size)} cell${changes.cells.size === 1 ? '' : 's'} changed`,
    );
  if (changes.added.size > 0) parts.push(`${formatCount(changes.added.size)} new`);
  if (changes.removed > 0) parts.push(`${formatCount(changes.removed)} gone`);
  return parts.join(', ');
}

function ResultGrid({ result }: { result: QueryResult }) {
  const page = useQueryStore((s) => s.page);
  const changes = useQueryStore((s) => (s.live.enabled ? s.live.changes : null));
  const changedAt = useQueryStore((s) => s.live.changedAt);
  const first = result.offset + 1;
  const last = result.offset + result.rowCount;
  // Cassandra pages forward from a page state (Live is not offered: a page state
  // belongs to one read). Elsewhere a full page suggests there may be more.
  const cassandra = useQueryDialect().engine === 'cassandra';
  const mayHaveMore = cassandra ? Boolean(result.pageState) : result.rowCount === result.limit;

  return (
    <>
      <header className="flex h-9 shrink-0 items-center gap-3 border-b border-border bg-surface pr-2 pl-3 text-xs">
        <h2 className="font-semibold">Results</h2>
        {!cassandra && <LiveControls />}
        <span role="status" className="text-fg-muted">
          {result.rowCount === 0
            ? 'No rows'
            : `${formatCount(result.rowCount)} row${result.rowCount === 1 ? '' : 's'}`}
          <span className="text-fg-subtle"> · {formatCount(result.durationMs)} ms</span>
        </span>
        <div className="ml-auto flex items-center gap-1">
          {result.rowCount > 0 && (
            <span className="mr-1 font-mono text-2xs text-fg-subtle tabular-nums">
              rows {formatCount(first)}–{formatCount(last)}
            </span>
          )}
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={cassandra ? 'First page' : 'Previous page'}
            title={cassandra ? 'Back to the first page (Cassandra pages forward only)' : undefined}
            disabled={result.offset === 0}
            onClick={() => void page(-1)}
          >
            <ChevronLeft />
          </Button>
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label="Next page"
            disabled={!mayHaveMore}
            onClick={() => void page(1)}
          >
            <ChevronRight />
          </Button>
        </div>
      </header>

      {result.rowCount === 0 ? (
        <div className="flex flex-1 items-center justify-center">
          <EmptyState
            icon={Rows3}
            size="sm"
            title="No rows matched"
            description={
              result.offset > 0
                ? 'There are no rows at this offset. Go back a page.'
                : 'The query ran successfully and returned nothing.'
            }
          />
        </div>
      ) : (
        <ResultTable
          columns={result.columns}
          rows={result.rows}
          offset={result.offset}
          changes={changes}
          changedAt={changedAt}
        />
      )}
    </>
  );
}

/** The grid of a result. `changes` highlights cells and rows that changed (Live mode). */
export function ResultTable({
  columns: resultColumns,
  rows,
  offset = 0,
  changes = null,
  changedAt = null,
}: {
  columns: ResultColumn[];
  rows: Cell[][];
  offset?: number;
  changes?: ResultChanges | null;
  changedAt?: number | null;
}) {
  const result = { columns: resultColumns, rows, offset };
  return (
    <div className="min-h-0 flex-1 overflow-auto">
      <table className="border-separate border-spacing-0 text-xs">
        <thead>
          <tr>
            <th
              scope="col"
              className="sticky top-0 left-0 z-20 w-10 border-r border-b border-border bg-surface-raised px-2 py-1.5 text-right font-mono text-2xs font-normal text-fg-subtle"
            >
              #
            </th>
            {result.columns.map((column, i) => (
              <th
                key={i}
                scope="col"
                title={`${column.table ? `${column.table}.` : ''}${column.name} · ${column.dataType}`}
                className={cn(
                  'sticky top-0 z-10 border-r border-b border-border bg-surface-raised px-2.5 py-1.5 text-left font-medium whitespace-nowrap text-fg',
                  column.numeric && 'text-right',
                )}
              >
                {column.name}
                <span className="ml-1.5 font-mono text-2xs font-normal text-fg-subtle">
                  {column.dataType}
                </span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {result.rows.map((row, r) => (
            <tr
              key={changes?.added.has(r) ? `${r}:${changedAt}` : r}
              className={cn(
                'group',
                changes?.added.has(r) &&
                  'animate-[jarvis-flash_2.5s_ease-out] [--flash-color:var(--success-muted)]',
              )}
            >
              <td className="sticky left-0 z-10 border-r border-b border-border bg-surface px-2 py-1 text-right font-mono text-2xs text-fg-subtle tabular-nums">
                {result.offset + r + 1}
              </td>
              {row.map((cell, c) => {
                const changed = changes?.cells.has(`${r}:${c}`) ?? false;
                return (
                  <td
                    // A new key restarts the highlight when the same cell changes again.
                    key={changed ? `${c}:${changedAt}` : c}
                    data-changed={changed || undefined}
                    className={cn(
                      'max-w-96 truncate border-r border-b border-border px-2.5 py-1 font-mono text-fg group-hover:bg-surface-hover',
                      result.columns[c]?.numeric && 'text-right tabular-nums',
                      changed &&
                        'animate-[jarvis-flash_2.5s_ease-out] [--flash-color:var(--warning-muted)]',
                    )}
                    title={typeof cell === 'string' && cell.length > 40 ? cell : undefined}
                  >
                    <CellValue value={cell} />
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
