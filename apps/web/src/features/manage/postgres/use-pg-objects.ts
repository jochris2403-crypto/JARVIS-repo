import type { PgSchemaList, PgSchemaObjects } from '@jarvis/shared';
import { useCallback, useEffect, useState } from 'react';
import { listPgSchemaObjects, listPgSchemas } from '@/api/manage';
import { useConnectionStore } from '@/stores/connection-store';
import { describeError } from '../describe-error';
import type { Loadable } from '../cassandra/use-keyspace-objects';

/**
 * Everything in one PostgreSQL schema: tables with columns, constraints, indexes and
 * triggers, views, functions, sequences and types. Re-read whenever the schema is
 * reloaded (every applied change does that), and on `reload()`.
 */
export function usePgSchemaObjects(schema: string | null) {
  const connectionId = useConnectionStore((s) => s.activeId);
  const schemaLoadedAt = useConnectionStore((s) => s.schema?.loadedAt ?? null);
  const [state, setState] = useState<Loadable<PgSchemaObjects>>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const reload = useCallback(() => setAttempt((n) => n + 1), []);

  useEffect(() => {
    if (!connectionId || !schema) return;
    const controller = new AbortController();
    listPgSchemaObjects(connectionId, schema, controller.signal).then(
      (data) => setState({ status: 'ready', data }),
      (error: unknown) => {
        if (!controller.signal.aborted)
          setState({ status: 'error', message: describeError(error) });
      },
    );
    return () => controller.abort();
  }, [connectionId, schema, schemaLoadedAt, attempt]);

  // A different schema never shows the previous one's objects.
  const current =
    state.status === 'ready' && state.data.schema !== schema
      ? ({ status: 'loading' } as const)
      : state;
  return { state: current, reload };
}

/** The database's schemas and roles; re-read after schema changes. */
export function usePgSchemas() {
  const connectionId = useConnectionStore((s) => s.activeId);
  const storeDatabases = useConnectionStore((s) => s.databases);
  const schemaLoadedAt = useConnectionStore((s) => s.schema?.loadedAt ?? null);
  const [state, setState] = useState<Loadable<PgSchemaList>>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const reload = useCallback(() => setAttempt((n) => n + 1), []);

  useEffect(() => {
    if (!connectionId) return;
    const controller = new AbortController();
    listPgSchemas(connectionId, controller.signal).then(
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
