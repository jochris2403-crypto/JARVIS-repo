import type { CompiledQuery, QueryResult, QuerySpec } from '@jarvis/shared';
import { create } from 'zustand';
import { uuid } from '@/lib/uuid';
import { ApiClientError } from '@/api/client';
import * as api from '@/api/query';
import { emptyState, toSpec, type BuilderIssue, type BuilderState } from '@/features/query/model';
import { activeDialect, validateForEngine } from '@/features/query/engine';
import {
  changeCount,
  DEFAULT_LIVE_INTERVAL_MS,
  diffResults,
  keyColumns,
  type ResultChanges,
} from '@/features/query/live';
import { errorCode, errorMessage } from '@/lib/errors';
import { notify } from '@/lib/notify';
import { useConnectionStore } from './connection-store';

const COMPILE_DEBOUNCE_MS = 200;

export type CompileStatus = 'idle' | 'loading' | 'ready' | 'error';

export type RunState =
  | { status: 'idle' }
  | { status: 'running'; executionId: string; startedAt: number; cancelling: boolean }
  | { status: 'success'; result: QueryResult }
  | { status: 'cancelled' }
  | { status: 'error'; message: string; code: string | null; mysqlCode: string | null };

/** Live mode: the last run query is re-run on an interval and changes are highlighted. */
export interface LiveState {
  enabled: boolean;
  intervalMs: number;
  /** A poll is in flight. */
  polling: boolean;
  lastPolledAt: number | null;
  /** Changes found by the most recent poll that found any. */
  changes: ResultChanges | null;
  /** When those changes arrived (restarts the highlight). */
  changedAt: number | null;
}

const LIVE_OFF: LiveState = {
  enabled: false,
  intervalMs: DEFAULT_LIVE_INTERVAL_MS,
  polling: false,
  lastPolledAt: null,
  changes: null,
  changedAt: null,
};

interface QueryState {
  /** `connectionId:database` the current draft belongs to. */
  contextKey: string | null;
  builder: BuilderState;
  /** Problems that stop the draft from being compiled. Recomputed on every change. */
  issues: BuilderIssue[];
  compiled: CompiledQuery | null;
  compileStatus: CompileStatus;
  compileError: string | null;
  run: RunState;
  /** The spec that produced the result on screen (what Live re-runs). */
  lastSpec: QuerySpec | null;
  live: LiveState;

  setLive: (enabled: boolean) => void;
  setLiveInterval: (ms: number) => void;
  /** One Live cycle: re-runs `lastSpec` quietly and diffs the result. */
  poll: () => Promise<void>;
  /** Aborts a poll in flight (leaving the workspace, hiding the tab). */
  stopPolling: () => void;

  /** Starts a fresh draft when the active connection or database changes. */
  ensureContext: (key: string) => void;
  update: (fn: (builder: BuilderState) => BuilderState) => void;
  /** Re-checks the draft, e.g. after the schema was reloaded. */
  revalidate: () => void;
  clear: () => void;
  execute: () => Promise<void>;
  cancel: () => Promise<void>;
  /**
   * Moves the result window by one page and runs again. Cassandra pages forward only:
   * 1 continues from the result's pageState, -1 goes back to the first page.
   */
  page: (direction: 1 | -1) => Promise<void>;
}

let compileTimer: ReturnType<typeof setTimeout> | undefined;
let liveAbort: AbortController | undefined;
let compileAbort: AbortController | undefined;

function session() {
  const { activeId, activeDatabase, schema } = useConnectionStore.getState();
  return activeId && activeDatabase && schema ? { activeId, activeDatabase, schema } : null;
}

export const useQueryStore = create<QueryState>()((set, get) => {
  /** Validates now (so the UI reacts immediately) and compiles after a short pause. */
  const refresh = () => {
    clearTimeout(compileTimer);
    compileAbort?.abort();
    const current = session();
    const { builder } = get();
    if (!current || builder.tables.length === 0) {
      set({ issues: [], compiled: null, compileStatus: 'idle', compileError: null });
      return;
    }
    const issues = validateForEngine(builder, current.schema);
    set({ issues });
    if (issues.length > 0) {
      // Keep the last good SQL on screen while the user finishes the step.
      set({ compileStatus: 'idle', compileError: null });
      return;
    }
    set({ compileStatus: 'loading' });
    compileTimer = setTimeout(() => void compile(), COMPILE_DEBOUNCE_MS);
  };

  const compile = async () => {
    const current = session();
    if (!current) return;
    const controller = new AbortController();
    compileAbort = controller;
    try {
      const compiled = await api.compileQuery(
        current.activeId,
        current.activeDatabase,
        toSpec(get().builder),
        controller.signal,
      );
      if (!controller.signal.aborted) set({ compiled, compileStatus: 'ready', compileError: null });
    } catch (error) {
      if (controller.signal.aborted) return;
      set({ compileStatus: 'error', compileError: errorMessage(error) });
    }
  };

  const reset = (contextKey: string | null) => {
    clearTimeout(compileTimer);
    compileAbort?.abort();
    liveAbort?.abort();
    set({
      contextKey,
      builder: emptyState(),
      issues: [],
      compiled: null,
      compileStatus: 'idle',
      compileError: null,
      run: { status: 'idle' },
      lastSpec: null,
      live: { ...LIVE_OFF, intervalMs: get().live.intervalMs },
    });
  };

  /**
   * Runs the draft, or (`page`) the spec on screen again from a Cassandra page state;
   * `page.offset` numbers its rows after the ones already shown.
   */
  const runSpec = async (page?: { spec: QuerySpec; pageState?: string; offset: number }) => {
    const current = session();
    const { builder, run } = get();
    if (!current || run.status === 'running' || builder.tables.length === 0) return;
    if (!page && validateForEngine(builder, current.schema).length > 0) return;

    const executionId = uuid();
    const spec = page?.spec ?? toSpec(builder);
    // A manual run supersedes a Live poll in flight.
    liveAbort?.abort();
    set((s) => ({
      run: { status: 'running', executionId, startedAt: Date.now(), cancelling: false },
      live: { ...s.live, polling: false, changes: null, changedAt: null },
    }));
    const isCurrent = () => {
      const now = get().run;
      return now.status === 'running' && now.executionId === executionId;
    };
    try {
      const answer = await api.executeQuery(
        current.activeId,
        current.activeDatabase,
        spec,
        executionId,
        undefined,
        page?.pageState,
      );
      const result = page ? { ...answer, offset: page.offset } : answer;
      if (isCurrent()) {
        set((s) => ({
          run: { status: 'success', result },
          lastSpec: spec,
          live: { ...s.live, lastPolledAt: s.live.enabled ? Date.now() : null },
        }));
      }
    } catch (error) {
      if (!isCurrent()) return;
      const code = errorCode(error);
      // Without a result there is nothing to keep live.
      set((s) => ({ live: { ...s.live, enabled: false } }));
      if (code === 'QUERY_CANCELLED') {
        set({ run: { status: 'cancelled' } });
        return;
      }
      const details =
        error instanceof ApiClientError
          ? (error.details as { mysqlCode?: string } | undefined)
          : undefined;
      set({
        run: {
          status: 'error',
          message: errorMessage(error),
          code,
          mysqlCode: details?.mysqlCode ?? null,
        },
      });
    }
  };

  return {
    contextKey: null,
    builder: emptyState(),
    issues: [],
    compiled: null,
    compileStatus: 'idle',
    compileError: null,
    run: { status: 'idle' },
    lastSpec: null,
    live: LIVE_OFF,

    setLive: (enabled) => {
      if (!enabled) liveAbort?.abort();
      set((s) => ({
        live: { ...s.live, enabled, polling: false, changes: null, changedAt: null },
      }));
    },
    setLiveInterval: (intervalMs) => set((s) => ({ live: { ...s.live, intervalMs } })),
    stopPolling: () => {
      liveAbort?.abort();
      set((s) => ({ live: { ...s.live, polling: false } }));
    },

    poll: async () => {
      const current = session();
      const { live, run, lastSpec } = get();
      if (!current || !live.enabled || !lastSpec || run.status !== 'success' || live.polling)
        return;
      const controller = new AbortController();
      liveAbort = controller;
      set((s) => ({ live: { ...s.live, polling: true } }));
      try {
        const result = await api.executeQuery(
          current.activeId,
          current.activeDatabase,
          lastSpec,
          uuid(),
          controller.signal,
        );
        const now = get();
        // Stopped, or a manual run replaced the result meanwhile.
        if (
          controller.signal.aborted ||
          now.lastSpec !== lastSpec ||
          now.run.status !== 'success'
        ) {
          return;
        }
        const changes = diffResults(
          now.run.result,
          result,
          keyColumns(result, lastSpec, current.schema),
        );
        const changed = changeCount(changes) > 0;
        set((s) => ({
          run: { status: 'success', result },
          live: {
            ...s.live,
            polling: false,
            lastPolledAt: Date.now(),
            ...(changed ? { changes, changedAt: Date.now() } : {}),
          },
        }));
      } catch (error) {
        if (controller.signal.aborted) return;
        set((s) => ({ live: { ...s.live, enabled: false, polling: false } }));
        notify('error', 'Live updates stopped', { description: errorMessage(error) });
      }
    },

    ensureContext: (key) => {
      if (get().contextKey !== key) reset(key);
    },
    update: (fn) => {
      set((s) => ({ builder: fn(s.builder) }));
      refresh();
    },
    revalidate: refresh,
    clear: () => reset(get().contextKey),

    execute: () => runSpec(),

    cancel: async () => {
      const { run } = get();
      if (run.status !== 'running' || run.cancelling) return;
      set({ run: { ...run, cancelling: true } });
      // The pending execute request settles with QUERY_CANCELLED once MySQL stops the statement.
      await api.cancelQuery(run.executionId).catch(() => undefined);
    },

    page: async (direction) => {
      if (activeDialect().engine === 'cassandra') {
        const { run, lastSpec } = get();
        if (run.status !== 'success' || !lastSpec) return;
        const { result } = run;
        if (direction === 1 && !result.pageState) return;
        await runSpec(
          direction === 1
            ? {
                spec: lastSpec,
                pageState: result.pageState!,
                offset: result.offset + result.rowCount,
              }
            : { spec: lastSpec, offset: 0 },
        );
        return;
      }
      const { builder } = get();
      const limit = Number(builder.limit);
      const offset = Math.max(0, Number(builder.offset) + direction * limit);
      get().update((b) => ({ ...b, offset: String(offset) }));
      await get().execute();
    },
  };
});
