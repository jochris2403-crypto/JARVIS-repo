import { classifySql, maskSql, trimSqlStatement, type SqlResult } from '@jarvis/shared';
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import { ApiClientError } from '@/api/client';
import { cancelQuery } from '@/api/query';
import { executeSql } from '@/api/sql';
import { errorCode, errorMessage } from '@/lib/errors';
import { uuid } from '@/lib/uuid';
import { useConnectionStore } from './connection-store';

/** The Workshop's modes: browse a table, build a query visually, or type SQL/CQL. */
export type QueryMode = 'browse' | 'visual' | 'sql';

export type SqlRunState =
  | { status: 'idle' }
  | {
      status: 'running';
      executionId: string;
      startedAt: number;
      cancelling: boolean;
      sql: string;
    }
  | { status: 'success'; result: SqlResult; sql: string; finishedAt: number }
  | { status: 'cancelled'; sql: string }
  | {
      status: 'error';
      sql: string;
      message: string;
      code: string | null;
      mysqlCode: string | null;
    };

/** A write waiting for the user to confirm it. */
export interface PendingWrite {
  sql: string;
  statement: string;
  warnings: string[];
}

interface SqlState {
  /** Workshop mode: browse a table, visual query steps, or typed SQL. */
  mode: QueryMode;
  /** The editor's text (kept across reloads). */
  text: string;
  run: SqlRunState;
  pendingWrite: PendingWrite | null;
  /** `connectionId:database` the result belongs to. */
  contextKey: string | null;

  setMode: (mode: QueryMode) => void;
  /** Clears the result when the connection or database changes (the text is kept). */
  ensureContext: (key: string) => void;
  setText: (text: string) => void;
  /** Opens typed SQL with a statement in the editor, e.g. the builder's generated SQL. */
  openInEditor: (sql: string) => void;
  /**
   * Runs one statement. Reads run at once; anything else first asks for confirmation
   * (`pendingWrite`), then runs when `confirmWrite` is called.
   */
  execute: (sql: string) => Promise<void>;
  confirmWrite: () => Promise<void>;
  dismissWrite: () => void;
  cancel: () => Promise<void>;
}

/** Tables, columns or routines may have changed: the explorer, builder and diagram follow. */
function refreshSchemaAfter(sql: string) {
  if (classifySql(sql).changesSchema) void useConnectionStore.getState().refreshSchema();
}

const session = () => {
  const { activeId, activeDatabase } = useConnectionStore.getState();
  return activeId && activeDatabase ? { activeId, activeDatabase } : null;
};

export const useSqlStore = create<SqlState>()(
  persist(
    (set, get) => {
      const run = async (sql: string, confirmWrite: boolean) => {
        const current = session();
        if (!current || get().run.status === 'running') return;
        const executionId = uuid();
        set({
          run: { status: 'running', executionId, startedAt: Date.now(), cancelling: false, sql },
        });
        const isCurrent = () => {
          const now = get().run;
          return now.status === 'running' && now.executionId === executionId;
        };
        try {
          const result = await executeSql(current.activeId, current.activeDatabase, {
            sql,
            executionId,
            confirmWrite,
          });
          if (!isCurrent()) return;
          set({ run: { status: 'success', result, sql, finishedAt: Date.now() } });
          refreshSchemaAfter(sql);
        } catch (error) {
          if (!isCurrent()) return;
          // Even a DDL statement that failed or was cancelled may have changed something.
          refreshSchemaAfter(sql);
          const code = errorCode(error);
          const details =
            error instanceof ApiClientError
              ? (error.details as
                  { mysqlCode?: string; statement?: string; warnings?: string[] } | undefined)
              : undefined;
          if (code === 'QUERY_CANCELLED') {
            set({ run: { status: 'cancelled', sql } });
            return;
          }
          if (code === 'CONFIRMATION_REQUIRED') {
            // The server judged it a write even though this client did not.
            set({
              run: { status: 'idle' },
              pendingWrite: {
                sql,
                statement: details?.statement ?? 'This statement',
                warnings: details?.warnings ?? [],
              },
            });
            return;
          }
          set({
            run: {
              status: 'error',
              sql,
              message: errorMessage(error),
              code,
              mysqlCode: details?.mysqlCode ?? null,
            },
          });
        }
      };

      return {
        mode: 'browse',
        text: '',
        run: { status: 'idle' },
        pendingWrite: null,
        contextKey: null,

        ensureContext: (key) => {
          if (get().contextKey === key) return;
          set({ contextKey: key, run: { status: 'idle' }, pendingWrite: null });
        },
        setMode: (mode) => set({ mode }),
        setText: (text) => set({ text }),
        openInEditor: (sql) => set({ mode: 'sql', text: sql }),

        execute: async (input) => {
          const sql = trimSqlStatement(input);
          if (!sql || get().run.status === 'running') return;
          const classification = classifySql(sql);
          // Several statements are refused by the server; say so before asking to confirm.
          if (maskSql(sql).multiple && classification.statement !== 'CREATE') {
            set({
              run: {
                status: 'error',
                sql,
                message:
                  'Run one statement at a time: select the statement you want and run the selection.',
                code: 'BAD_REQUEST',
                mysqlCode: null,
              },
            });
            return;
          }
          const readOnly = useConnectionStore
            .getState()
            .profiles.find((p) => p.id === useConnectionStore.getState().activeId)?.readOnly;
          // On a read-only connection the server refuses writes; asking first would be pointless.
          if (classification.kind === 'write' && !readOnly) {
            set({
              pendingWrite: {
                sql,
                statement: classification.statement,
                warnings: classification.warnings,
              },
            });
            return;
          }
          await run(sql, false);
        },

        confirmWrite: async () => {
          const pending = get().pendingWrite;
          if (!pending) return;
          set({ pendingWrite: null });
          await run(pending.sql, true);
        },
        dismissWrite: () => set({ pendingWrite: null }),

        cancel: async () => {
          const current = get().run;
          if (current.status !== 'running' || current.cancelling) return;
          set({ run: { ...current, cancelling: true } });
          await cancelQuery(current.executionId).catch(() => undefined);
        },
      };
    },
    {
      name: 'jarvis.sql-editor',
      storage: createJSONStorage(() => localStorage),
      partialize: ({ mode, text }) => ({ mode, text }),
    },
  ),
);
