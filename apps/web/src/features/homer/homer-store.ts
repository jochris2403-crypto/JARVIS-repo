import type { RedisConnection, RedisConnectionInput } from '@jarvis/shared';
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import {
  createRedisConnection,
  deleteRedisConnection,
  listRedisConnections,
  updateRedisConnection,
} from '@/api/homer';
import { errorMessage } from '@/lib/errors';

export type RedisDialog = { mode: 'create' } | { mode: 'edit'; id: string } | null;

/** One line of the console's transcript. */
export interface ConsoleEntry {
  id: number;
  db: number;
  command: string;
  /** Pretty-printed reply, or the error. */
  output: string;
  tone: 'ok' | 'error' | 'muted';
  durationMs?: number;
}

interface HomerState {
  connections: RedisConnection[];
  loaded: boolean;
  loadError: string | null;
  activeId: string | null;
  /** The database picked per connection (defaults to the connection's own). */
  dbById: Record<string, number>;
  dialog: RedisDialog;
  /** The key open in the Keys view, per `connection:db`. */
  selectedKey: Record<string, string | null>;
  /** Bumped after an edit so lists and details reload. */
  version: number;
  /** Commands typed in the console, newest last (persisted). */
  commandHistory: string[];
  transcript: ConsoleEntry[];

  load: () => Promise<void>;
  save: (input: RedisConnectionInput, id?: string) => Promise<RedisConnection>;
  remove: (id: string) => Promise<void>;
  select: (id: string | null) => void;
  setDb: (db: number) => void;
  openDialog: (dialog: RedisDialog) => void;
  selectKey: (key: string | null) => void;
  bump: () => void;
  remember: (command: string) => void;
  addEntry: (entry: Omit<ConsoleEntry, 'id'>) => void;
  clearTranscript: () => void;
}

let entryId = 0;
const MAX_HISTORY = 200;

export const useHomerStore = create<HomerState>()(
  persist(
    (set, get) => ({
      connections: [],
      loaded: false,
      loadError: null,
      activeId: null,
      dbById: {},
      dialog: null,
      selectedKey: {},
      version: 0,
      commandHistory: [],
      transcript: [],

      load: async () => {
        try {
          const connections = await listRedisConnections();
          const { activeId } = get();
          set({
            connections,
            loaded: true,
            loadError: null,
            // Nothing connects until a connection is picked from the list.
            activeId: activeId && connections.some((c) => c.id === activeId) ? activeId : null,
          });
        } catch (error) {
          set({ loaded: true, loadError: errorMessage(error) });
        }
      },
      save: async (input, id) => {
        const saved = id
          ? await updateRedisConnection(id, input)
          : await createRedisConnection(input);
        set((s) => ({
          connections: id
            ? s.connections.map((c) => (c.id === id ? saved : c))
            : [...s.connections, saved],
          activeId: id ? s.activeId : saved.id,
          // A new default database applies to the next visit.
          dbById: id ? s.dbById : { ...s.dbById, [saved.id]: saved.db },
          version: s.version + 1,
        }));
        return saved;
      },
      remove: async (id) => {
        await deleteRedisConnection(id);
        set((s) => {
          const connections = s.connections.filter((c) => c.id !== id);
          return {
            connections,
            activeId: s.activeId === id ? null : s.activeId,
          };
        });
      },
      select: (activeId) => set({ activeId }),
      setDb: (db) => set((s) => (s.activeId ? { dbById: { ...s.dbById, [s.activeId]: db } } : {})),
      openDialog: (dialog) => set({ dialog }),
      selectKey: (key) =>
        set((s) => {
          const ctx = contextOf(s);
          return ctx ? { selectedKey: { ...s.selectedKey, [ctx]: key } } : {};
        }),
      bump: () => set((s) => ({ version: s.version + 1 })),
      remember: (command) =>
        set((s) => ({
          commandHistory: [...s.commandHistory.filter((c) => c !== command), command].slice(
            -MAX_HISTORY,
          ),
        })),
      addEntry: (entry) =>
        set((s) => ({ transcript: [...s.transcript, { ...entry, id: ++entryId }].slice(-500) })),
      clearTranscript: () => set({ transcript: [] }),
    }),
    {
      name: 'stark.homer',
      // 2: the open connection is no longer remembered, so opening H.O.M.E.R. connects to nothing.
      version: 2,
      storage: createJSONStorage(() => localStorage),
      migrate: (persisted) => {
        const { dbById = {}, commandHistory = [] } = (persisted ?? {}) as Partial<HomerState>;
        return { dbById, commandHistory } as unknown as HomerState;
      },
      partialize: ({ dbById, commandHistory }) => ({ dbById, commandHistory }),
    },
  ),
);

export function selectActiveConnection(s: HomerState): RedisConnection | null {
  return s.connections.find((c) => c.id === s.activeId) ?? null;
}

export function selectDb(s: HomerState): number {
  const active = selectActiveConnection(s);
  if (!active) return 0;
  return s.dbById[active.id] ?? active.db;
}

/** `connection:db`, the scope of a key selection. */
export function contextOf(s: HomerState): string | null {
  return s.activeId ? `${s.activeId}:${selectDb(s)}` : null;
}
