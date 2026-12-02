import type { HistoryEntry } from '@jarvis/shared';
import { create } from 'zustand';
import * as api from '@/api/history';
import { errorMessage } from '@/lib/errors';
import { notify } from '@/lib/notify';

/** Entries shown in the sidebar's Recent activity. */
export const RECENT_LIMIT = 12;

type LoadStatus = 'idle' | 'loading' | 'ready' | 'error';

interface HistoryState {
  recent: HistoryEntry[];
  recentStatus: LoadStatus;
  recentError: string | null;
  /** Bumped whenever history changes, so open lists reload. */
  revision: number;
  dialogOpen: boolean;

  loadRecent: () => Promise<void>;
  /** A run was just recorded. */
  added: (entry: HistoryEntry) => void;
  remove: (id: string) => Promise<boolean>;
  /** Clears everything, or one connection's history. */
  clear: (connectionId?: string) => Promise<boolean>;
  setDialogOpen: (open: boolean) => void;
}

export const useHistoryStore = create<HistoryState>()((set, get) => ({
  recent: [],
  recentStatus: 'idle',
  recentError: null,
  revision: 0,
  dialogOpen: false,

  loadRecent: async () => {
    if (get().recentStatus === 'idle') set({ recentStatus: 'loading' });
    try {
      const { entries } = await api.listHistory({ limit: RECENT_LIMIT });
      set({ recent: entries, recentStatus: 'ready', recentError: null });
    } catch (error) {
      set({ recentStatus: 'error', recentError: errorMessage(error) });
    }
  },

  added: (entry) =>
    set((s) => ({
      recent: [entry, ...s.recent.filter((e) => e.id !== entry.id)].slice(0, RECENT_LIMIT),
      revision: s.revision + 1,
    })),

  remove: async (id) => {
    try {
      await api.deleteHistoryEntry(id);
    } catch (error) {
      notify('error', 'Could not delete the history entry', { description: errorMessage(error) });
      return false;
    }
    set((s) => ({ recent: s.recent.filter((e) => e.id !== id), revision: s.revision + 1 }));
    // Refill the sidebar list from the server.
    void get().loadRecent();
    return true;
  },

  clear: async (connectionId) => {
    let deleted: number;
    try {
      deleted = await api.clearHistory(connectionId);
    } catch (error) {
      notify('error', 'Could not clear the history', { description: errorMessage(error) });
      return false;
    }
    set((s) => ({ revision: s.revision + 1 }));
    await get().loadRecent();
    notify('success', `Cleared ${deleted} history ${deleted === 1 ? 'entry' : 'entries'}`);
    return true;
  },

  setDialogOpen: (dialogOpen) => set({ dialogOpen }),
}));
