import type { HistoryEntry } from '@jarvis/shared';
import { useCallback, useEffect, useState } from 'react';
import { listHistory } from '@/api/history';
import { fetchDatabaseOverview } from '@/api/overview';
import { useHistoryStore } from '@/features/history/history-store';
import { errorMessage } from '@/lib/errors';

export type Loadable<T> =
  { status: 'loading' } | { status: 'ready'; data: T } | { status: 'error'; message: string };

type Keyed<T> = { key: string } & Loadable<T>;

/**
 * Loads `load` whenever `key` or `deps` change. While a new key loads, the result is
 * `loading`; a reload of the same key keeps the previous result on screen.
 */
function useKeyedLoad<T>(
  key: string,
  load: (signal: AbortSignal) => Promise<T>,
  deps: unknown[],
): Loadable<T> {
  const [state, setState] = useState<Keyed<T> | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    load(controller.signal)
      .then((data) => setState({ key, status: 'ready', data }))
      .catch((error: unknown) => {
        if (!controller.signal.aborted)
          setState({ key, status: 'error', message: errorMessage(error) });
      });
    return () => controller.abort();
    // `load` is rebuilt every render; `key` and `deps` say when to reload.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, ...deps]);
  return state && state.key === key ? state : { status: 'loading' };
}

/** Server and database metadata; reloads when the schema is reloaded or on `reload()`. */
export function useDatabaseOverview(
  connectionId: string,
  database: string,
  schemaLoadedAt: string,
) {
  const [nonce, setNonce] = useState(0);
  const state = useKeyedLoad(
    `${connectionId}:${database}`,
    (signal) => fetchDatabaseOverview(connectionId, database, signal),
    [schemaLoadedAt, nonce],
  );
  const reload = useCallback(() => setNonce((n) => n + 1), []);
  return { state, reload };
}

/** The latest runs against this database, kept current as new runs are recorded. */
export function useRecentRuns(
  connectionId: string,
  database: string,
  limit = 6,
): Loadable<HistoryEntry[]> {
  const revision = useHistoryStore((s) => s.revision);
  return useKeyedLoad(
    `${connectionId}:${database}`,
    async (signal) => (await listHistory({ connectionId, database, limit }, signal)).entries,
    [limit, revision],
  );
}
