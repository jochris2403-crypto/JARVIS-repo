import type {
  SavedQuery,
  SavedQueryCreateInput,
  SavedQueryFolder,
  SavedQueryUpdateInput,
} from '@jarvis/shared';
import { create } from 'zustand';
import * as api from '@/api/saved-queries';
import { errorMessage } from '@/lib/errors';
import { notify } from '@/lib/notify';

type LoadStatus = 'idle' | 'loading' | 'ready' | 'error';

/** The Save dialog: save the current query as a new one, or edit a saved query's details. */
export type SaveDialogState = { mode: 'create' } | { mode: 'edit'; id: string } | null;

const byName = (a: { name: string }, b: { name: string }) =>
  a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true });

interface SavedState {
  folders: SavedQueryFolder[];
  queries: SavedQuery[];
  status: LoadStatus;
  error: string | null;
  dialog: SaveDialogState;
  /** The saved query last opened in the builder, so Save can offer to update it. */
  openedId: string | null;

  load: () => Promise<void>;
  /** Loads once; later calls are no-ops while the list is loaded or loading. */
  ensureLoaded: () => void;
  setDialog: (dialog: SaveDialogState) => void;
  setOpened: (id: string | null) => void;
  /** These throw on failure so forms can show the message inline. */
  create: (input: SavedQueryCreateInput) => Promise<SavedQuery>;
  update: (id: string, input: SavedQueryUpdateInput) => Promise<SavedQuery>;
  createFolder: (name: string) => Promise<SavedQueryFolder>;
  renameFolder: (id: string, name: string) => Promise<SavedQueryFolder>;
  /** These report failures as notifications. */
  move: (id: string, folderId: string | null) => Promise<void>;
  duplicate: (id: string) => Promise<void>;
  remove: (id: string) => Promise<void>;
  deleteFolder: (id: string) => Promise<void>;
}

export const useSavedStore = create<SavedState>()((set, get) => {
  const putQuery = (query: SavedQuery) =>
    set((s) => ({
      queries: [...s.queries.filter((q) => q.id !== query.id), query].sort(byName),
    }));
  const putFolder = (folder: SavedQueryFolder) =>
    set((s) => ({
      folders: [...s.folders.filter((f) => f.id !== folder.id), folder].sort(byName),
    }));

  return {
    folders: [],
    queries: [],
    status: 'idle',
    error: null,
    dialog: null,
    openedId: null,

    load: async () => {
      if (get().status !== 'ready') set({ status: 'loading' });
      try {
        const { folders, queries } = await api.fetchSavedQueries();
        set({ folders, queries, status: 'ready', error: null });
      } catch (error) {
        set({ status: 'error', error: errorMessage(error) });
      }
    },
    ensureLoaded: () => {
      if (get().status === 'idle') void get().load();
    },
    setDialog: (dialog) => set({ dialog }),
    setOpened: (openedId) => set({ openedId }),

    create: async (input) => {
      const query = await api.createSavedQuery(input);
      putQuery(query);
      return query;
    },
    update: async (id, input) => {
      const query = await api.updateSavedQuery(id, input);
      putQuery(query);
      return query;
    },
    createFolder: async (name) => {
      const folder = await api.createFolder(name);
      putFolder(folder);
      return folder;
    },
    renameFolder: async (id, name) => {
      const folder = await api.renameFolder(id, name);
      putFolder(folder);
      return folder;
    },

    move: async (id, folderId) => {
      try {
        putQuery(await api.updateSavedQuery(id, { folderId }));
      } catch (error) {
        notify('error', 'Could not move the query', { description: errorMessage(error) });
      }
    },
    duplicate: async (id) => {
      try {
        const copy = await api.duplicateSavedQuery(id);
        putQuery(copy);
        notify('success', `Saved a copy as "${copy.name}"`);
      } catch (error) {
        notify('error', 'Could not duplicate the query', { description: errorMessage(error) });
      }
    },
    remove: async (id) => {
      const name = get().queries.find((q) => q.id === id)?.name;
      try {
        await api.deleteSavedQuery(id);
      } catch (error) {
        notify('error', 'Could not delete the query', { description: errorMessage(error) });
        return;
      }
      set((s) => ({
        queries: s.queries.filter((q) => q.id !== id),
        openedId: s.openedId === id ? null : s.openedId,
      }));
      notify('success', `Deleted saved query${name ? ` "${name}"` : ''}`);
    },
    deleteFolder: async (id) => {
      const name = get().folders.find((f) => f.id === id)?.name;
      try {
        await api.deleteFolder(id);
      } catch (error) {
        notify('error', 'Could not delete the folder', { description: errorMessage(error) });
        return;
      }
      set((s) => ({
        folders: s.folders.filter((f) => f.id !== id),
        queries: s.queries.map((q) => (q.folderId === id ? { ...q, folderId: null } : q)),
      }));
      notify('success', `Deleted folder${name ? ` "${name}"` : ''}`);
    },
  };
});
