import type { QueryResult, TableInfo } from '@jarvis/shared';
import { useEffect, useMemo, useState } from 'react';
import { executeQuery } from '@/api/query';
import { errorMessage } from '@/lib/errors';
import { uuid } from '@/lib/uuid';
import { countSpec, fetchedColumns, isFiltered, pageSpec, type DataView } from './spec';

export interface PageState {
  /** The last page that arrived (kept on screen while the next one loads). */
  result: QueryResult | null;
  /** Columns of `result`, in order. */
  fetched: string[];
  loading: boolean;
  error: string | null;
}

export interface CountState {
  /** Matching rows: exact when filtered (COUNT(*)), otherwise null (use the estimate). */
  rows: number | string | null;
  loading: boolean;
  error: string | null;
}

type Loaded<T> = { key: string; value: T } | { key: string; error: string };

/**
 * Fetches one page and, when filters apply, the matching-row count. Each changes only
 * when its own inputs do (a page change does not re-count). A superseded request is
 * aborted, which also stops its query on the server, so typing never piles up queries
 * on the connection pool.
 */
export function useTableData(
  connectionId: string,
  database: string,
  table: TableInfo,
  view: DataView,
  /** Bump to fetch again with unchanged inputs (Refresh). */
  reloadToken: number,
): { page: PageState; count: CountState } {
  const spec = useMemo(() => pageSpec(table, view), [table, view]);
  const pageKey = `${connectionId}|${database}|${JSON.stringify(spec)}|${reloadToken}`;
  const filtered = isFiltered(table, view);
  const counted = useMemo(() => countSpec(table, view), [table, view]);
  const countKey = filtered
    ? `${connectionId}|${database}|${JSON.stringify(counted.where)}|${table.name}|${reloadToken}`
    : null;

  const [page, setPage] = useState<Loaded<{ result: QueryResult; fetched: string[] }> | null>(null);
  const [count, setCount] = useState<Loaded<number | string> | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const fetched = fetchedColumns(table, view.columns);
    executeQuery(connectionId, database, spec, uuid(), controller.signal).then(
      (result) => setPage({ key: pageKey, value: { result, fetched } }),
      (error: unknown) => {
        if (!controller.signal.aborted) setPage({ key: pageKey, error: errorMessage(error) });
      },
    );
    return () => controller.abort();
    // pageKey captures every input of the request.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pageKey]);

  useEffect(() => {
    if (countKey === null) return;
    const controller = new AbortController();
    executeQuery(connectionId, database, counted, uuid(), controller.signal).then(
      (result) => {
        const cell = result.rows[0]?.[0];
        const rows = typeof cell === 'number' ? cell : typeof cell === 'string' ? cell : 0;
        setCount({ key: countKey, value: rows });
      },
      (error: unknown) => {
        if (!controller.signal.aborted) setCount({ key: countKey, error: errorMessage(error) });
      },
    );
    return () => controller.abort();
    // countKey captures every input of the request.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [countKey]);

  const pageState: PageState = {
    result: page && 'value' in page ? page.value.result : null,
    fetched: page && 'value' in page ? page.value.fetched : [],
    loading: page?.key !== pageKey,
    error: page && page.key === pageKey && 'error' in page ? page.error : null,
  };
  const countState: CountState =
    countKey === null
      ? { rows: null, loading: false, error: null }
      : {
          rows: count && count.key === countKey && 'value' in count ? count.value : null,
          loading: count?.key !== countKey,
          error: count && count.key === countKey && 'error' in count ? count.error : null,
        };
  return { page: pageState, count: countState };
}
