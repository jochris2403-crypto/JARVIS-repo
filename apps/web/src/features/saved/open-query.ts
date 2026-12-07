import { getEngine, type DatabaseEngine, type QueryModeName } from '@jarvis/shared';

const capitalize = (word: string) => word[0]!.toUpperCase() + word.slice(1);
import { notify } from '@/lib/notify';
import { useConnectionStore } from '@/stores/connection-store';
import { useQueryStore } from '@/stores/query-store';
import { useSqlStore } from '@/stores/sql-store';
import { restoreBuilderState } from './builder-blob';

/** A query from history or the saved list, as much as is needed to open it again. */
export interface QueryTarget {
  connectionId: string;
  /** The engine it was written for (absent on entries stored before engines were tracked). */
  engine?: DatabaseEngine;
  database: string;
  mode: QueryModeName;
  sql: string;
  builder: { version: number; state: unknown } | null;
  /** For messages, e.g. the saved query's name. */
  label?: string;
}

export type OpenOutcome = 'visual' | 'sql' | 'sql-fallback' | 'failed';

/** Resolves once the schema of `connectionId`/`database` is loaded (false if it failed). */
function waitForSchema(connectionId: string, database: string): Promise<boolean> {
  const ready = () => {
    const s = useConnectionStore.getState();
    if (s.activeId !== connectionId || s.activeDatabase !== database) return false;
    if (s.schema?.database === database) return true;
    if (s.schemaStatus === 'error') return false;
    return null;
  };
  const now = ready();
  if (now !== null) return Promise.resolve(now);
  return new Promise((resolve) => {
    const unsubscribe = useConnectionStore.subscribe(() => {
      const result = ready();
      if (result === null) return;
      unsubscribe();
      resolve(result);
    });
  });
}

/** Makes `connectionId`/`database` the active session, connecting if needed. */
async function activate(
  connectionId: string,
  database: string,
  engine: DatabaseEngine | undefined,
): Promise<boolean> {
  const store = useConnectionStore.getState();
  const profile = store.profiles.find((p) => p.id === connectionId);
  if (!profile) {
    notify('error', 'Cannot open this query', {
      description: 'The connection it was written for no longer exists.',
    });
    return false;
  }
  // The connection may have been pointed at another kind of server since.
  if (engine && profile.engine !== engine) {
    notify('error', 'Cannot open this query', {
      description: `It was written for ${getEngine(engine).label}, but ${profile.name} is now a ${getEngine(profile.engine).label} connection.`,
    });
    return false;
  }
  if (!profile.connected) {
    if (!(await store.connect(connectionId))) return false;
  } else if (store.activeId !== connectionId) {
    await store.activate(connectionId);
  }
  const current = useConnectionStore.getState();
  if (current.activeId !== connectionId) return false;
  if (current.activeDatabase !== database) {
    if (!current.databases.some((d) => d.name === database)) {
      notify('error', 'Cannot open this query', {
        description: `${capitalize(getEngine(profile.engine).databaseNoun)} "${database}" was not found on ${profile.name}.`,
      });
      return false;
    }
    await current.selectDatabase(database);
  }
  return waitForSchema(connectionId, database);
}

/**
 * Opens a query in the Workshop: switches to its connection and database, then
 * restores the visual builder state, or puts the SQL in the editor. A visual query
 * whose stored state no longer fits the builder opens as SQL text instead.
 * Navigation to the Workshop is left to the caller.
 */
export async function openQuery(target: QueryTarget): Promise<OpenOutcome> {
  if (!(await activate(target.connectionId, target.database, target.engine))) return 'failed';
  if (target.mode === 'visual') {
    const restored = restoreBuilderState(target.builder);
    if (restored) {
      const queries = useQueryStore.getState();
      // Same key the builder uses, so opening it does not start a fresh draft.
      queries.ensureContext(`${target.connectionId}:${target.database}`);
      queries.update(() => restored);
      useSqlStore.getState().setMode('visual');
      return 'visual';
    }
    useSqlStore.getState().openInEditor(target.sql);
    notify('warning', 'Opened as SQL', {
      description:
        'This query was saved by an older version of the builder and cannot be edited visually any more. Its SQL is in the editor.',
    });
    return 'sql-fallback';
  }
  useSqlStore.getState().openInEditor(target.sql);
  return 'sql';
}

/**
 * Opens a query and runs it. Typed SQL goes through the editor's normal path, so a
 * statement that changes data still asks for confirmation first.
 */
export async function runQuery(target: QueryTarget): Promise<OpenOutcome> {
  const outcome = await openQuery(target);
  if (outcome === 'visual') {
    const queries = useQueryStore.getState();
    if (queries.issues.length > 0) {
      notify('warning', 'The query needs attention before it can run', {
        description: queries.issues[0]?.message,
      });
    } else {
      void queries.execute();
    }
  } else if (outcome === 'sql' || outcome === 'sql-fallback') {
    void useSqlStore.getState().execute(target.sql);
  }
  return outcome;
}
