import type { ChangeSpec, EditorState, StateEffect, Text } from '@codemirror/state';
import { EditorView, type ViewUpdate } from '@codemirror/view';
import type { GitStatus } from '@jarvis/shared';
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import { ApiClientError } from '@/api/client';
import * as api from '@/api/git';
import { EXTERNAL_FILES_REPO, type RepoTarget } from '@/api/git';
import { errorMessage } from '@/lib/errors';
import { notify } from '@/lib/notify';
import { keyOf, selectFridayTarget, useEdithStore } from '../edith/edith-store';
import { createBufferState, languageCompartment, loadLanguage } from './editor/setup';
import { runSaveSteps } from './extensions/on-save';
import { bufferIdeExtensions, bufferInstalled, bufferSaved } from './ide/runtime';

/** One open file. Its text lives in the CodeMirror state (see `editorStates`), not here. */
export interface Buffer {
  id: string;
  /** Repository + worktree the file belongs to. */
  key: string;
  target: RepoTarget;
  path: string;
  status: 'loading' | 'ready' | 'error';
  error: string | null;
  binary: boolean;
  /** Bytes on disk when last read. */
  size: number;
  /** False for files that are not valid UTF-8: shown read-only so a save cannot corrupt them. */
  utf8: boolean;
  /** Hash of the bytes on disk when last read or saved; null for a file not yet created. */
  hash: string | null;
  eol: '\n' | '\r\n';
  bom: boolean;
  dirty: boolean;
  /** The file changed on disk while this buffer had unsaved edits. */
  diskChanged: boolean;
  /** The file disappeared from disk. */
  deleted: boolean;
}

export interface Reveal {
  id: string;
  line: number;
  column?: number;
  length?: number;
  /** False: show the place without moving the keyboard focus to the editor. */
  focus?: boolean;
}

export interface FridayStore {
  buffers: Record<string, Buffer>;
  /** Open tabs per repository key, in order. */
  tabs: Record<string, string[]>;
  active: Record<string, string | null>;
  /** The preview tab per repository: replaced by the next preview until it is edited or kept. */
  preview: Record<string, string | null>;
  files: { key: string; list: string[]; truncated: boolean } | null;
  filesLoading: boolean;
  filesError: string | null;
  quickOpen: boolean;
  /** The buffer whose outline (⌘O) is open. */
  symbolPicker: string | null;
  /** Bumped to focus the search box (Ctrl+H); carries text to search for. */
  searchRequest: { nonce: number; text: string };
  /** Alt+N was pressed: the explorer opens its "new file" dialog. */
  newFilePending: boolean;
  cursor: { line: number; column: number; selected: number };
  reveal: Reveal | null;
  /** Bumped on every conflict-relevant edit, so panels can recount. */
  editVersion: number;

  /** Opens a file as a tab; `preview` reuses the preview tab (search results under the arrow keys). */
  /** `external`: an absolute path outside the repository (Zoho Services' deployment files). */
  open: (
    path: string,
    at?: Omit<Reveal, 'id'>,
    options?: { preview?: boolean; external?: boolean },
  ) => Promise<void>;
  /** Turns the preview tab into an ordinary one. */
  keepTab: (id: string) => void;
  /** Loads a file into a buffer without adding a tab (E.D.I.T.H.'s Conflicts view); returns its id. */
  openBuffer: (path: string, at?: Omit<Reveal, 'id'>) => string | null;
  /** Forgets a tab-less buffer once it is no longer shown; one with unsaved changes becomes a tab instead. */
  release: (id: string) => void;
  setActive: (id: string) => void;
  /** Closes a tab; refuses (returns false) when it has unsaved changes unless `force`. */
  close: (id: string, force?: boolean) => boolean;
  /**
   * Edits a buffer, on screen or not, as one undoable step (a rename or quick fix from
   * the language server). False when the buffer has no text loaded.
   */
  applyChanges: (id: string, changes: ChangeSpec, userEvent?: string) => boolean;
  save: (id: string) => Promise<boolean>;
  saveAll: () => Promise<void>;
  /** Throws away unsaved edits and reads the file again. */
  reload: (id: string) => Promise<void>;
  /** Keeps unsaved edits; the next save overwrites the file on disk. */
  keepMine: (id: string) => Promise<void>;
  /** Re-reads open files of the current repository whose content changed on disk. */
  checkDisk: () => Promise<void>;
  loadFiles: (force?: boolean) => Promise<void>;
  createFile: (path: string) => Promise<boolean>;
  renamePath: (from: string, to: string) => Promise<boolean>;
  deletePath: (path: string) => Promise<boolean>;
  setQuickOpen: (open: boolean) => void;
  setSymbolPicker: (bufferId: string | null) => void;
  requestSearch: (text?: string) => void;
  requestNewFile: () => void;
  clearNewFile: () => void;
  /** Reads the buffer's text if it has none yet (e.g. a tab restored after a reload). */
  ensureLoaded: (id: string) => void;
  setCursor: (cursor: FridayStore['cursor']) => void;
  clearReveal: () => void;
}

/** Live editor states (text, selection, undo history) per buffer. */
export const editorStates = new Map<string, EditorState>();
/** The document as last loaded or saved, to tell whether a buffer is dirty. */
const savedDocs = new Map<string, Text>();
/** The editor view on screen, set by the editor pane. */
let activeView: EditorView | null = null;
export const setActiveView = (view: EditorView | null) => {
  activeView = view;
};
export const getActiveView = () => activeView;

/** Applies effects (e.g. a compartment change) to every open buffer, the one on screen included. */
export function reconfigureStates(
  effectsFor: (id: string, state: EditorState) => StateEffect<unknown>[] | null,
): void {
  for (const [id, state] of [...editorStates]) {
    const effects = effectsFor(id, state);
    if (!effects?.length) continue;
    if (activeView && activeView.state === state) activeView.dispatch({ effects });
    else editorStates.set(id, state.update({ effects }).state);
  }
}

const saveListeners = new Set<(buffer: Buffer) => void>();
/** Called after a buffer was written to disk (Zoho Services reacts to saves, like VS Code extensions). */
export function onBufferSaved(listener: (buffer: Buffer) => void): () => void {
  saveListeners.add(listener);
  return () => saveListeners.delete(listener);
}

export const bufferId = (key: string, path: string) => `${key}\n${path}`;

function currentTarget(): { target: RepoTarget; key: string } | null {
  const target = selectFridayTarget(useEdithStore.getState());
  const key = keyOf(target);
  return target && key ? { target, key } : null;
}

function newBuffer(id: string, cur: { target: RepoTarget; key: string }, path: string): Buffer {
  return {
    id,
    key: cur.key,
    target: cur.target,
    path,
    status: 'loading',
    error: null,
    binary: false,
    size: 0,
    utf8: true,
    hash: null,
    eol: '\n',
    bom: false,
    dirty: false,
    diskChanged: false,
    deleted: false,
  };
}

/** Puts a command's fresh status into E.D.I.T.H.'s store, so both modules agree. */
function applyStatus(target: RepoTarget, changes: { status: GitStatus; statusError?: null }) {
  const edith = useEdithStore.getState();
  const key = keyOf(target);
  if (keyOf(selectFridayTarget(edith)) === key) {
    useEdithStore.setState({ ...changes, statusKey: key });
  }
}

function splitContent(content: string): { text: string; eol: '\n' | '\r\n'; bom: boolean } {
  const bom = content.startsWith('﻿');
  const text = bom ? content.slice(1) : content;
  return { text, eol: text.includes('\r\n') ? '\r\n' : '\n', bom };
}

export const useFridayStore = create<FridayStore>()(
  persist(
    (set, get) => {
      const patch = (id: string, changes: Partial<Buffer>) =>
        set((s) => {
          const b = s.buffers[id];
          return b ? { buffers: { ...s.buffers, [id]: { ...b, ...changes } } } : {};
        });

      const onUpdate = (id: string, update: ViewUpdate) => {
        editorStates.set(id, update.state);
        if (update.docChanged) {
          get().keepTab(id);
          const saved = savedDocs.get(id);
          const dirty = saved ? !update.state.doc.eq(saved) : true;
          if (get().buffers[id]?.dirty !== dirty) patch(id, { dirty });
          set((s) => ({ editVersion: s.editVersion + 1 }));
        }
        if (update.selectionSet || update.docChanged) {
          const sel = update.state.selection.main;
          const line = update.state.doc.lineAt(sel.head);
          set({
            cursor: {
              line: line.number,
              column: sel.head - line.from + 1,
              selected: Math.abs(sel.to - sel.from),
            },
          });
        }
      };

      /** Builds the editor state for freshly read content. */
      const install = (id: string, content: string, buffer: Buffer) => {
        const { text, eol, bom } = splitContent(content);
        const state = createBufferState(text, { eol, readOnly: buffer.binary || !buffer.utf8 }, [
          EditorView.updateListener.of((u) => onUpdate(id, u)),
          bufferIdeExtensions(buffer),
        ]);
        editorStates.set(id, state);
        savedDocs.set(id, state.doc);
        void loadLanguage(buffer.path).then((lang) => {
          if (!lang) return;
          const effects = languageCompartment.reconfigure(lang);
          if (activeView && activeView.state === editorStates.get(id)) {
            activeView.dispatch({ effects });
          } else {
            const current = editorStates.get(id);
            if (current) editorStates.set(id, current.update({ effects }).state);
          }
        });
        return { eol, bom };
      };

      /** One read per buffer at a time: a second caller waits for the first. */
      const reading = new Map<string, Promise<void>>();
      const readInto = (id: string): Promise<void> => {
        const pending = reading.get(id);
        if (pending) return pending;
        const run = readFresh(id).finally(() => reading.delete(id));
        reading.set(id, run);
        return run;
      };

      const readFresh = async (id: string) => {
        const b = get().buffers[id];
        if (!b) return;
        try {
          const file = await api.fetchFile(b.target, b.path);
          const content = file.content ?? '';
          const isNew = file.hash === null && !file.binary;
          const info = install(id, content, {
            ...b,
            binary: file.binary,
            utf8: file.utf8,
          });
          patch(id, {
            status: 'ready',
            error: null,
            binary: file.binary,
            size: file.size,
            utf8: file.utf8,
            hash: file.hash,
            dirty: false,
            diskChanged: false,
            deleted: isNew,
            ...info,
          });
          // Git gutter, blame and bookmarks for the text just installed.
          if (!file.binary && file.utf8) bufferInstalled(id);
        } catch (error) {
          patch(id, { status: 'error', error: errorMessage(error) });
        }
      };

      return {
        buffers: {},
        tabs: {},
        active: {},
        preview: {},
        files: null,
        filesLoading: false,
        filesError: null,
        quickOpen: false,
        symbolPicker: null,
        searchRequest: { nonce: 0, text: '' },
        newFilePending: false,
        cursor: { line: 1, column: 1, selected: 0 },
        reveal: null,
        editVersion: 0,

        open: async (path, at, options) => {
          const cur = currentTarget();
          if (!cur) return;
          const id = bufferId(cur.key, path);
          const s0 = get();
          const tabs0 = s0.tabs[cur.key] ?? [];
          const previewId = s0.preview[cur.key] ?? null;
          let tabs = tabs0;
          let buffers = s0.buffers;
          let preview = previewId;
          if (!tabs0.includes(id)) {
            const old = previewId ? s0.buffers[previewId] : undefined;
            if (options?.preview && previewId && old && !old.dirty && tabs0.includes(previewId)) {
              // The previous preview makes way, in the same place.
              tabs = tabs0.map((t) => (t === previewId ? id : t));
              const { [previewId]: _gone, ...rest } = buffers;
              buffers = rest;
              editorStates.delete(previewId);
              savedDocs.delete(previewId);
            } else {
              tabs = [...tabs0, id];
            }
            preview = options?.preview ? id : previewId;
          } else if (!options?.preview && previewId === id) {
            preview = null; // Opened on purpose: it stays.
          }
          const exists = buffers[id];
          set({
            tabs: { ...s0.tabs, [cur.key]: tabs },
            preview: { ...s0.preview, [cur.key]: preview },
            active: { ...s0.active, [cur.key]: id },
            reveal: at ? { id, ...at } : s0.reveal?.id === id ? s0.reveal : null,
            buffers: exists
              ? buffers
              : {
                  ...buffers,
                  [id]: newBuffer(
                    id,
                    options?.external
                      ? { key: cur.key, target: { repoId: EXTERNAL_FILES_REPO, worktree: null } }
                      : cur,
                    path,
                  ),
                },
          });
          if (!exists || exists.status === 'error' || !editorStates.has(id)) await readInto(id);
        },

        keepTab: (id) => {
          const b = get().buffers[id];
          if (b && get().preview[b.key] === id) {
            set((s) => ({ preview: { ...s.preview, [b.key]: null } }));
          }
        },

        openBuffer: (path, at) => {
          const cur = currentTarget();
          if (!cur) return null;
          const id = bufferId(cur.key, path);
          const exists = get().buffers[id];
          set((s) => ({
            reveal: at ? { id, ...at } : s.reveal,
            buffers: exists ? s.buffers : { ...s.buffers, [id]: newBuffer(id, cur, path) },
          }));
          if (!exists || exists.status === 'error' || !editorStates.has(id)) void readInto(id);
          return id;
        },

        release: (id) => {
          const s = get();
          const b = s.buffers[id];
          if (!b || (s.tabs[b.key] ?? []).includes(id)) return;
          if (b.dirty) {
            // Unsaved work stays reachable: it becomes a F.R.I.D.A.Y. tab.
            set({ tabs: { ...s.tabs, [b.key]: [...(s.tabs[b.key] ?? []), id] } });
            return;
          }
          const { [id]: _gone, ...buffers } = s.buffers;
          set({ buffers });
          editorStates.delete(id);
          savedDocs.delete(id);
        },

        ensureLoaded: (id) => {
          const b = get().buffers[id];
          // Tabs restored after a reload come back without their text: read it now.
          if (b && b.status !== 'error' && !editorStates.has(id)) void readInto(id);
        },

        setActive: (id) => {
          const b = get().buffers[id];
          if (!b) return;
          set((s) => ({ active: { ...s.active, [b.key]: id } }));
          if (!editorStates.has(id)) void readInto(id);
        },

        applyChanges: (id, changes, userEvent = 'input.refactor') => {
          const state = editorStates.get(id);
          if (!state || state.readOnly) return false;
          if (activeView && activeView.state === state) {
            activeView.dispatch({ changes, userEvent });
            return true;
          }
          const next = state.update({ changes, userEvent }).state;
          onUpdate(id, { state: next, docChanged: true, selectionSet: false } as ViewUpdate);
          return true;
        },

        close: (id, force = false) => {
          const b = get().buffers[id];
          if (!b) return true;
          if (b.dirty && !force) return false;
          set((s) => {
            const tabs = (s.tabs[b.key] ?? []).filter((t) => t !== id);
            const wasActive = s.active[b.key] === id;
            const index = (s.tabs[b.key] ?? []).indexOf(id);
            const { [id]: _gone, ...buffers } = s.buffers;
            return {
              buffers,
              tabs: { ...s.tabs, [b.key]: tabs },
              preview: s.preview[b.key] === id ? { ...s.preview, [b.key]: null } : s.preview,
              active: wasActive
                ? { ...s.active, [b.key]: tabs[Math.min(index, tabs.length - 1)] ?? null }
                : s.active,
            };
          });
          editorStates.delete(id);
          savedDocs.delete(id);
          return true;
        },

        save: async (id) => {
          const b0 = get().buffers[id];
          if (!b0 || !editorStates.has(id) || b0.status !== 'ready' || b0.binary || !b0.utf8) {
            return false;
          }
          // Extensions first (Format on Save, trailing whitespace), each as an undoable edit.
          await runSaveSteps(
            b0.path,
            () => editorStates.get(id)!,
            (changes) => {
              const st = editorStates.get(id);
              if (!st) return;
              if (activeView && activeView.state === st) {
                activeView.dispatch({ changes, userEvent: 'format' });
              } else {
                editorStates.set(id, st.update({ changes, userEvent: 'format' }).state);
              }
            },
          );
          const b = get().buffers[id];
          const state = editorStates.get(id);
          if (!b || !state) return false;
          const content = (b.bom ? '﻿' : '') + state.sliceDoc();
          try {
            const result = await api.saveFile(b.target, {
              path: b.path,
              content,
              expectedHash: b.hash,
            });
            savedDocs.set(id, state.doc);
            const live = editorStates.get(id);
            patch(id, {
              hash: result.hash,
              dirty: live ? !live.doc.eq(state.doc) : false,
              diskChanged: false,
              deleted: false,
            });
            applyStatus(b.target, { status: result.status, statusError: null });
            if (b.hash === null) void get().loadFiles(true);
            for (const listener of saveListeners) listener(b);
            bufferSaved(id);
            return true;
          } catch (error) {
            if (error instanceof ApiClientError && error.status === 409) {
              patch(id, { diskChanged: true });
              notify('warning', `${b.path} changed on disk`, {
                description: 'Reload it, or keep your version and save again to overwrite.',
              });
            } else {
              notify('error', `Could not save ${b.path}`, { description: errorMessage(error) });
            }
            return false;
          }
        },

        saveAll: async () => {
          const cur = currentTarget();
          if (!cur) return;
          for (const id of get().tabs[cur.key] ?? []) {
            if (get().buffers[id]?.dirty) await get().save(id);
          }
        },

        reload: async (id) => {
          const b = get().buffers[id];
          if (!b) return;
          await readInto(id);
          if (activeView && get().active[b.key] === id) {
            const next = editorStates.get(id);
            if (next) activeView.setState(next);
          }
        },

        keepMine: async (id) => {
          const b = get().buffers[id];
          if (!b) return;
          try {
            const file = await api.fetchFile(b.target, b.path);
            patch(id, { hash: file.hash, diskChanged: false, deleted: false });
          } catch (error) {
            notify('error', errorMessage(error));
          }
        },

        checkDisk: async () => {
          const cur = currentTarget();
          if (!cur) return;
          // Every loaded buffer of this repository: tabs and the Conflicts view's file.
          const ids = Object.values(get().buffers)
            .filter((b) => b.key === cur.key && b.status === 'ready')
            .map((b) => b.id);
          await Promise.all(
            ids.map(async (id) => {
              const b = get().buffers[id];
              if (!b || b.hash === null) return;
              let file;
              try {
                file = await api.fetchFile(b.target, b.path);
              } catch {
                return;
              }
              if (file.hash === b.hash) return;
              const latest = get().buffers[id];
              if (!latest) return;
              if (file.hash === null) {
                patch(id, { deleted: true });
                return;
              }
              if (latest.dirty) {
                patch(id, { diskChanged: true });
                return;
              }
              // Clean buffer: take the new content, keeping the cursor near where it was.
              const state = editorStates.get(id);
              const { text } = splitContent(file.content ?? '');
              if (state && !file.binary && file.utf8) {
                const head = Math.min(state.selection.main.head, text.length);
                const tr = state.update({
                  changes: { from: 0, to: state.doc.length, insert: text },
                  selection: { anchor: head },
                });
                const view = activeView && activeView.state === state ? activeView : null;
                if (view) view.dispatch(tr);
                else editorStates.set(id, tr.state);
                savedDocs.set(id, (editorStates.get(id) ?? tr.state).doc);
                patch(id, { hash: file.hash, dirty: false, deleted: false });
              } else {
                await get().reload(id);
              }
            }),
          );
        },

        loadFiles: async (force = false) => {
          const cur = currentTarget();
          if (!cur) return;
          if (!force && get().files?.key === cur.key) return;
          set({ filesLoading: true, filesError: null });
          try {
            const list = await api.listFiles(cur.target);
            if (keyOf(selectFridayTarget(useEdithStore.getState())) !== cur.key) return;
            set({ files: { key: cur.key, list: list.files, truncated: list.truncated } });
          } catch (error) {
            set({ filesError: errorMessage(error) });
          } finally {
            set({ filesLoading: false });
          }
        },

        createFile: async (path) => {
          const cur = currentTarget();
          if (!cur) return false;
          try {
            const result = await api.saveFile(cur.target, {
              path,
              content: '',
              expectedHash: null,
            });
            applyStatus(cur.target, { status: result.status });
            await get().loadFiles(true);
            await get().open(path);
            return true;
          } catch (error) {
            notify('error', `Could not create ${path}`, { description: errorMessage(error) });
            return false;
          }
        },

        renamePath: async (from, to) => {
          const cur = currentTarget();
          if (!cur) return false;
          const id = bufferId(cur.key, from);
          if (get().buffers[id]?.dirty) {
            notify('warning', `Save or revert ${from} before renaming it`);
            return false;
          }
          try {
            const result = await api.renameFile(cur.target, { from, to });
            applyStatus(cur.target, { status: result.status });
            const wasOpen = !!get().buffers[id];
            get().close(id, true);
            await get().loadFiles(true);
            if (wasOpen) await get().open(to);
            return true;
          } catch (error) {
            notify('error', `Could not rename ${from}`, { description: errorMessage(error) });
            return false;
          }
        },

        deletePath: async (path) => {
          const cur = currentTarget();
          if (!cur) return false;
          try {
            const result = await api.deleteFile(cur.target, { path });
            applyStatus(cur.target, { status: result.status });
            get().close(bufferId(cur.key, path), true);
            await get().loadFiles(true);
            return true;
          } catch (error) {
            notify('error', `Could not delete ${path}`, { description: errorMessage(error) });
            return false;
          }
        },

        setQuickOpen: (quickOpen) => set({ quickOpen }),
        setSymbolPicker: (symbolPicker) => set({ symbolPicker }),
        requestSearch: (text = '') =>
          set((s) => ({ searchRequest: { nonce: s.searchRequest.nonce + 1, text } })),
        requestNewFile: () => set({ newFilePending: true }),
        clearNewFile: () => set({ newFilePending: false }),
        setCursor: (cursor) => set({ cursor }),
        clearReveal: () => set({ reveal: null }),
      };
    },
    {
      name: 'stark.friday',
      version: 1,
      storage: createJSONStorage(() => localStorage),
      // Open tabs come back after a reload; their text is read from disk again.
      partialize: ({ tabs, active, buffers }) => ({
        tabs,
        active,
        buffers: Object.fromEntries(
          Object.entries(buffers).map(([id, b]) => [
            id,
            { ...b, status: 'loading' as const, dirty: false, diskChanged: false, error: null },
          ]),
        ),
      }),
    },
  ),
);

/** The active repository's tabs and active buffer. */
export function useActiveTabs() {
  const key = useEdithStore((s) => keyOf(selectFridayTarget(s)));
  const tabs = useFridayStore((s) => (key ? s.tabs[key] : undefined));
  const active = useFridayStore((s) => (key ? (s.active[key] ?? null) : null));
  return { key, tabs: tabs ?? EMPTY, active };
}
const EMPTY: string[] = [];

/** Saves whichever buffer the editor on screen shows (Vim's :w). */
export function saveViewBuffer(): void {
  const view = activeView;
  if (!view) return;
  for (const [id, state] of editorStates) {
    if (state === view.state) {
      void useFridayStore.getState().save(id);
      return;
    }
  }
}

/** Any buffer anywhere with unsaved changes. */
export const hasUnsavedChanges = () =>
  Object.values(useFridayStore.getState().buffers).some((b) => b.dirty);
