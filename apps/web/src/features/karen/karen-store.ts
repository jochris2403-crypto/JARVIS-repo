import type {
  KarenCollections,
  KarenEnvironments,
  KarenHistoryEntry,
  KarenHistorySummary,
  KarenRequestDraft,
  KarenSavedRequest,
  KarenSendResult,
} from '@jarvis/shared';
import { karenRequestDraftSchema } from '@jarvis/shared';
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import {
  cancelKarenRequest,
  fetchKarenCollections,
  fetchKarenEnvironments,
  fetchKarenHistory,
  saveKarenRequest,
  sendKarenRequest,
  updateKarenRequest,
} from '@/api/karen';
import { errorMessage } from '@/lib/errors';
import { draftSignature, emptyDraft, rowId } from './model';

export interface RequestTab {
  id: string;
  draft: KarenRequestDraft;
  /** The saved request this tab edits, if any. */
  savedId: string | null;
  /** Signature of the draft as last saved or opened; differs when there are unsaved edits. */
  baseSig: string;
  result: KarenSendResult | null;
  /** Set while a send is in flight. */
  sending: string | null;
  /** The send itself failed (the server could not be reached). */
  error: string | null;
}

interface KarenState {
  tabs: RequestTab[];
  activeTabId: string | null;
  environmentId: string | null;
  environments: KarenEnvironments | null;
  collections: KarenCollections | null;
  history: KarenHistorySummary[] | null;
  loadError: string | null;
  /** A tab waiting for "Save as" (pick a collection and a name). */
  saveAs: string | null;

  loadAll: () => Promise<void>;
  loadEnvironments: () => Promise<void>;
  loadCollections: () => Promise<void>;
  loadHistory: () => Promise<void>;
  setEnvironment: (id: string | null) => void;

  newTab: (draft?: KarenRequestDraft) => string;
  openSaved: (saved: KarenSavedRequest) => void;
  openHistory: (entry: KarenHistoryEntry) => void;
  closeTab: (id: string) => void;
  closeOthers: (id: string) => void;
  setActive: (id: string) => void;
  update: (id: string, fn: (draft: KarenRequestDraft) => KarenRequestDraft) => void;
  send: (id: string) => Promise<void>;
  cancel: (id: string) => Promise<void>;
  /** Saves a tab in place; returns false when it needs a collection first (opens Save as). */
  save: (id: string) => Promise<boolean>;
  saveTo: (id: string, collectionId: string, name: string) => Promise<void>;
  setSaveAs: (id: string | null) => void;
  /** A saved request was deleted: its tabs become unsaved drafts. */
  forgetSaved: (savedId: string) => void;
}

const tabFor = (draft: KarenRequestDraft, savedId: string | null = null): RequestTab => ({
  id: rowId(),
  draft,
  savedId,
  baseSig: draftSignature(draft),
  result: null,
  sending: null,
  error: null,
});

export const useKarenStore = create<KarenState>()(
  persist(
    (set, get) => {
      const patchTab = (id: string, patch: Partial<RequestTab>) =>
        set((s) => ({ tabs: s.tabs.map((t) => (t.id === id ? { ...t, ...patch } : t)) }));

      return {
        tabs: [],
        activeTabId: null,
        environmentId: null,
        environments: null,
        collections: null,
        history: null,
        loadError: null,
        saveAs: null,

        loadAll: async () => {
          await Promise.all([
            get().loadEnvironments(),
            get().loadCollections(),
            get().loadHistory(),
          ]);
        },
        loadEnvironments: async () => {
          try {
            const environments = await fetchKarenEnvironments();
            const { environmentId } = get();
            set({
              environments,
              loadError: null,
              environmentId:
                environmentId && environments.environments.some((e) => e.id === environmentId)
                  ? environmentId
                  : null,
            });
          } catch (error) {
            set({ loadError: errorMessage(error) });
          }
        },
        loadCollections: async () => {
          try {
            set({ collections: await fetchKarenCollections(), loadError: null });
          } catch (error) {
            set({ loadError: errorMessage(error) });
          }
        },
        loadHistory: async () => {
          try {
            set({ history: await fetchKarenHistory() });
          } catch (error) {
            set({ loadError: errorMessage(error) });
          }
        },
        setEnvironment: (environmentId) => set({ environmentId }),

        newTab: (draft) => {
          const tab = tabFor(draft ?? emptyDraft());
          set((s) => ({ tabs: [...s.tabs, tab], activeTabId: tab.id }));
          return tab.id;
        },
        openSaved: (saved) => {
          const open = get().tabs.find((t) => t.savedId === saved.id);
          if (open) {
            set({ activeTabId: open.id });
            return;
          }
          const draft = karenRequestDraftSchema.parse({ ...saved.request, name: saved.name });
          const tab = tabFor(draft, saved.id);
          set((s) => ({ tabs: [...s.tabs, tab], activeTabId: tab.id }));
        },
        openHistory: (entry) => {
          const tab = tabFor(karenRequestDraftSchema.parse(entry.request));
          tab.result = {
            historyId: entry.id,
            sentAt: entry.sentAt,
            resolved: {
              method: entry.method,
              url: entry.url,
              headers: [],
              body: { kind: 'none' },
              unresolved: [],
              notes: ['Opened from History: the request is shown as it was saved.'],
            },
            response: entry.response,
            error: entry.error ? { code: 'NETWORK', message: entry.error } : null,
          };
          set((s) => ({ tabs: [...s.tabs, tab], activeTabId: tab.id }));
        },
        closeTab: (id) =>
          set((s) => {
            const i = s.tabs.findIndex((t) => t.id === id);
            const tab = s.tabs[i];
            if (tab?.sending) void cancelKarenRequest(tab.sending).catch(() => undefined);
            const tabs = s.tabs.filter((t) => t.id !== id);
            const activeTabId =
              s.activeTabId === id
                ? (tabs[Math.min(i, tabs.length - 1)]?.id ?? null)
                : s.activeTabId;
            return { tabs, activeTabId };
          }),
        closeOthers: (id) =>
          set((s) => ({ tabs: s.tabs.filter((t) => t.id === id), activeTabId: id })),
        setActive: (activeTabId) => set({ activeTabId }),
        update: (id, fn) =>
          set((s) => ({
            tabs: s.tabs.map((t) => (t.id === id ? { ...t, draft: fn(t.draft) } : t)),
          })),

        send: async (id) => {
          const tab = get().tabs.find((t) => t.id === id);
          if (!tab || tab.sending) return;
          const requestId = rowId();
          patchTab(id, { sending: requestId, error: null });
          try {
            const result = await sendKarenRequest(
              { requestId, environmentId: get().environmentId, request: tab.draft },
              tab.draft.settings.timeoutMs,
            );
            patchTab(id, { result, sending: null });
            if (result.historyId) void get().loadHistory();
          } catch (error) {
            patchTab(id, { sending: null, error: errorMessage(error) });
          }
        },
        cancel: async (id) => {
          const tab = get().tabs.find((t) => t.id === id);
          if (tab?.sending) await cancelKarenRequest(tab.sending).catch(() => undefined);
        },
        save: async (id) => {
          const tab = get().tabs.find((t) => t.id === id);
          if (!tab) return true;
          if (!tab.savedId) {
            set({ saveAs: id });
            return false;
          }
          const saved = await updateKarenRequest(tab.savedId, {
            name: tab.draft.name,
            request: tab.draft,
          });
          patchTab(id, { baseSig: draftSignature(tab.draft) });
          set((s) => ({
            collections: s.collections && {
              ...s.collections,
              requests: s.collections.requests.map((r) => (r.id === saved.id ? saved : r)),
            },
          }));
          return true;
        },
        saveTo: async (id, collectionId, name) => {
          const tab = get().tabs.find((t) => t.id === id);
          if (!tab) return;
          const draft = { ...tab.draft, name };
          const saved = await saveKarenRequest(collectionId, name, draft);
          patchTab(id, { draft, savedId: saved.id, baseSig: draftSignature(draft) });
          set((s) => ({
            saveAs: null,
            collections: s.collections && {
              ...s.collections,
              requests: [...s.collections.requests, saved],
            },
          }));
        },
        setSaveAs: (saveAs) => set({ saveAs }),
        forgetSaved: (savedId) =>
          set((s) => ({
            tabs: s.tabs.map((t) =>
              t.savedId === savedId ? { ...t, savedId: null, baseSig: '' } : t,
            ),
          })),
      };
    },
    {
      name: 'stark.karen',
      version: 1,
      storage: createJSONStorage(() => localStorage),
      // Responses can be large: only the drafts are remembered.
      partialize: ({ tabs, activeTabId, environmentId }) => ({
        tabs: tabs.map((t) => ({ ...t, result: null, sending: null, error: null })),
        activeTabId,
        environmentId,
      }),
      merge: (persisted, current) => {
        const p = (persisted ?? {}) as Partial<KarenState>;
        const tabs = (p.tabs ?? []).flatMap((t) => {
          const parsed = karenRequestDraftSchema.safeParse(t.draft);
          return parsed.success
            ? [{ ...t, draft: parsed.data, result: null, sending: null, error: null }]
            : [];
        });
        return {
          ...current,
          tabs,
          activeTabId: tabs.some((t) => t.id === p.activeTabId)
            ? (p.activeTabId ?? null)
            : (tabs[0]?.id ?? null),
          environmentId: p.environmentId ?? null,
        };
      },
    },
  ),
);

export function selectActiveTab(s: KarenState): RequestTab | null {
  return s.tabs.find((t) => t.id === s.activeTabId) ?? null;
}

export const isDirty = (tab: RequestTab) => draftSignature(tab.draft) !== tab.baseSig;
