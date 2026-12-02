import type { HistoryRecordInput } from '@jarvis/shared';
import * as api from '@/api/history';
import { toBuilderBlob } from '@/features/saved/builder-blob';
import type { BuilderState } from '@/features/query/model';
import { useConnectionStore } from '@/stores/connection-store';
import { useQueryStore } from '@/stores/query-store';
import { useSqlStore } from '@/stores/sql-store';
import { useHistoryStore } from './history-store';

/*
 * Records every run started from the Query Builder.
 *
 * Recording happens here, in the client, rather than inside the server's query
 * services: only the client holds the visual builder state needed to reopen a query,
 * and only the client can tell a user's run apart from a Live poll or a Data Explorer
 * page load, which use the same endpoints. It watches the two run states (visual and
 * SQL) and records each run that finishes, fails or is cancelled. A write waiting for
 * confirmation has not run and is not recorded. Recording never delays or fails a run.
 */

interface Started {
  executionId: string;
  connectionId: string;
  database: string;
  startedAt: number;
  sql: string;
  builder: BuilderState | null;
}

const MAX_ERROR_LENGTH = 4000;

function send(entry: HistoryRecordInput): void {
  api
    .recordHistory(entry)
    .then((recorded) => useHistoryStore.getState().added(recorded))
    // History is a convenience: a failure to record must never disturb the query itself.
    .catch(() => undefined);
}

function parseContext(key: string | null): { connectionId: string; database: string } | null {
  if (!key) return null;
  const at = key.indexOf(':');
  if (at <= 0 || at === key.length - 1) return null;
  return { connectionId: key.slice(0, at), database: key.slice(at + 1) };
}

const errorFields = (message: string, code: string | null) => ({
  errorMessage: message.slice(0, MAX_ERROR_LENGTH),
  errorCode: code ? code.slice(0, 64) : null,
});

let installed: (() => void) | null = null;

/** Starts recording. Safe to call more than once; returns a function that stops it. */
export function installHistoryRecorder(): () => void {
  if (installed) return installed;

  let visual: Started | null = null;
  const stopVisual = useQueryStore.subscribe((state, prev) => {
    const { run } = state;
    if (
      run.status === 'running' &&
      (prev.run.status !== 'running' || prev.run.executionId !== run.executionId)
    ) {
      const context = parseContext(state.contextKey);
      visual = context
        ? {
            executionId: run.executionId,
            ...context,
            startedAt: run.startedAt,
            sql: state.compiled?.displaySql ?? '',
            builder: state.builder,
          }
        : null;
      return;
    }
    if (prev.run.status !== 'running' || run.status === 'running' || !visual) return;
    if (prev.run.executionId !== visual.executionId) return;
    const started = visual;
    visual = null;
    const base = {
      connectionId: started.connectionId,
      database: started.database,
      mode: 'visual' as const,
      builder: started.builder ? toBuilderBlob(started.builder) : null,
      startedAt: new Date(started.startedAt).toISOString(),
      statement: 'SELECT',
    };
    const elapsed = Math.max(0, Date.now() - started.startedAt);
    if (run.status === 'success') {
      send({
        ...base,
        sql: run.result.displaySql,
        durationMs: run.result.durationMs,
        status: 'success',
        rowCount: run.result.rowCount,
      });
    } else if (run.status === 'error') {
      send({
        ...base,
        sql: started.sql,
        durationMs: elapsed,
        status: 'error',
        ...errorFields(run.message, run.code),
      });
    } else if (run.status === 'cancelled') {
      send({ ...base, sql: started.sql, durationMs: elapsed, status: 'cancelled' });
    }
    // `idle`: the draft was reset mid-run (database switched); nothing to record.
  });

  let typed: Started | null = null;
  const stopSql = useSqlStore.subscribe((state, prev) => {
    const { run } = state;
    if (
      run.status === 'running' &&
      (prev.run.status !== 'running' || prev.run.executionId !== run.executionId)
    ) {
      const { activeId, activeDatabase } = useConnectionStore.getState();
      typed =
        activeId && activeDatabase
          ? {
              executionId: run.executionId,
              connectionId: activeId,
              database: activeDatabase,
              startedAt: run.startedAt,
              sql: run.sql,
              builder: null,
            }
          : null;
      return;
    }
    if (prev.run.status !== 'running' || run.status === 'running' || !typed) return;
    if (prev.run.executionId !== typed.executionId) return;
    const started = typed;
    typed = null;
    const base = {
      connectionId: started.connectionId,
      database: started.database,
      mode: 'sql' as const,
      sql: started.sql,
      startedAt: new Date(started.startedAt).toISOString(),
    };
    const elapsed = Math.max(0, Date.now() - started.startedAt);
    if (run.status === 'success') {
      const { result } = run;
      send({
        ...base,
        durationMs: result.durationMs,
        status: 'success',
        statement: result.statement.slice(0, 32) || null,
        ...(result.kind === 'rows'
          ? { rowCount: result.rowCount }
          : { affectedRows: result.affectedRows }),
      });
    } else if (run.status === 'error') {
      send({
        ...base,
        durationMs: elapsed,
        status: 'error',
        ...errorFields(run.message, run.code),
      });
    } else if (run.status === 'cancelled') {
      send({ ...base, durationMs: elapsed, status: 'cancelled' });
    }
    // `idle`: the server asked for confirmation first — the statement did not run.
  });

  installed = () => {
    stopVisual();
    stopSql();
    installed = null;
  };
  return installed;
}
