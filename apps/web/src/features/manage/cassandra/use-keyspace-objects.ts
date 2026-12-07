import type { CqlKeyspaceObjects, ManagedKeyspaceList } from '@jarvis/shared';
import { useCallback, useEffect, useState } from 'react';
import { listKeyspaceObjects, listKeyspaces } from '@/api/manage';
import { useConnectionStore } from '@/stores/connection-store';
import { describeError } from '../describe-error';

export type Loadable<T> =
  { status: 'loading' } | { status: 'ready'; data: T } | { status: 'error'; message: string };

/**
 * The tables (with options), views, indexes, types and functions of a keyspace.
 * Re-read whenever the schema is reloaded (every applied change does that), and
 * on `reload()`.
 */
export function useKeyspaceObjects(keyspace: string | null) {
  const connectionId = useConnectionStore((s) => s.activeId);
  const schemaLoadedAt = useConnectionStore((s) => s.schema?.loadedAt ?? null);
  const [state, setState] = useState<Loadable<CqlKeyspaceObjects>>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const reload = useCallback(() => setAttempt((n) => n + 1), []);

  useEffect(() => {
    if (!connectionId || !keyspace) return;
    const controller = new AbortController();
    listKeyspaceObjects(connectionId, keyspace, controller.signal).then(
      (data) => setState({ status: 'ready', data }),
      (error: unknown) => {
        if (!controller.signal.aborted)
          setState({ status: 'error', message: describeError(error) });
      },
    );
    return () => controller.abort();
  }, [connectionId, keyspace, schemaLoadedAt, attempt]);

  // A different keyspace never shows the previous one's objects.
  const current =
    state.status === 'ready' && state.data.keyspace !== keyspace
      ? ({ status: 'loading' } as const)
      : state;
  return { state: current, reload };
}

/** Keyspaces and cluster facts; re-read after keyspace or schema changes. */
export function useKeyspaces() {
  const connectionId = useConnectionStore((s) => s.activeId);
  const storeDatabases = useConnectionStore((s) => s.databases);
  const schemaLoadedAt = useConnectionStore((s) => s.schema?.loadedAt ?? null);
  const [state, setState] = useState<Loadable<ManagedKeyspaceList>>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const reload = useCallback(() => setAttempt((n) => n + 1), []);

  useEffect(() => {
    if (!connectionId) return;
    const controller = new AbortController();
    listKeyspaces(connectionId, controller.signal).then(
      (data) => setState({ status: 'ready', data }),
      (error: unknown) => {
        if (!controller.signal.aborted)
          setState({ status: 'error', message: describeError(error) });
      },
    );
    return () => controller.abort();
  }, [connectionId, storeDatabases, schemaLoadedAt, attempt]);

  return { state, reload };
}
