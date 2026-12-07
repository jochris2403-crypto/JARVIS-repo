import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import type { DetailLevel, Highlight, HighlightMode, Role } from '@/features/erd/graph';
import type { Point } from '@/features/erd/layout';

interface ErdState {
  // ── Preferences (persisted) ──
  /** Null follows the size-based default. */
  detail: DetailLevel | null;
  showInferred: boolean;
  mergeJunctions: boolean;
  highlightMode: HighlightMode;
  /** Table positions the user arranged, per `connectionId:database`. */
  layouts: Record<string, Record<string, Point>>;

  // ── Session state ──
  /** Hide every table that is not selected or highlighted. */
  focus: boolean;
  selected: string[];
  roles: Record<string, Role>;
  activeEdges: Highlight['edges'];
  /** Per-table expand (true) / collapse (false) overrides of the detail level. */
  expanded: Record<string, boolean>;
  /** Tables to select and zoom to when the designer next opens (e.g. from the explorer). */
  pendingFocus: string[] | null;
  /** The tables visited in the one-table view, oldest first; the last is on screen. */
  trail: string[];
  /** The `connectionId:database` the trail belongs to. */
  trailContext: string | null;

  setDetail: (detail: DetailLevel) => void;
  setShowInferred: (value: boolean) => void;
  setMergeJunctions: (value: boolean) => void;
  setHighlightMode: (mode: HighlightMode) => void;
  setFocus: (value: boolean) => void;
  setSelection: (selected: string[]) => void;
  setHighlight: (highlight: Highlight) => void;
  toggleExpanded: (table: string, currentlyOpen: boolean) => void;
  savePositions: (key: string, positions: Record<string, Point>) => void;
  clearLayout: (key: string) => void;
  /** Clears selection and per-table overrides, e.g. when the database changes. */
  resetSession: () => void;
  requestFocus: (tables: string[]) => void;
  /** Returns and clears the pending focus. */
  takePendingFocus: () => string[] | null;
  /**
   * Records that the one-table view shows `table`. `step`: walked to from the table on
   * screen (appended); `restart`: chosen from the list; `jump`: from the URL, e.g. browser
   * back (steps back to its last visit, otherwise starts again).
   */
  visit: (table: string, context: string, how: 'step' | 'restart' | 'jump') => void;
  /** Steps back along the trail, keeping its first `length` tables. */
  truncateTrail: (length: number) => void;
}

const MAX_SAVED_LAYOUTS = 20;
const MAX_TRAIL = 30;

export const useErdStore = create<ErdState>()(
  persist(
    (set, get) => ({
      detail: null,
      showInferred: false,
      mergeJunctions: false,
      highlightMode: 'direct',
      layouts: {},
      focus: false,
      selected: [],
      roles: {},
      activeEdges: {},
      expanded: {},
      pendingFocus: null,
      trail: [],
      trailContext: null,

      setDetail: (detail) => set({ detail, expanded: {} }),
      setShowInferred: (showInferred) => set({ showInferred }),
      setMergeJunctions: (mergeJunctions) => set({ mergeJunctions }),
      setHighlightMode: (highlightMode) => set({ highlightMode }),
      setFocus: (focus) => set({ focus }),
      setSelection: (selected) =>
        set((s) => ({ selected, focus: selected.length === 0 ? false : s.focus })),
      setHighlight: ({ roles, edges }) => set({ roles, activeEdges: edges }),
      toggleExpanded: (table, currentlyOpen) =>
        set((s) => ({ expanded: { ...s.expanded, [table]: !currentlyOpen } })),
      savePositions: (key, positions) =>
        set((s) => {
          const layouts = { ...s.layouts, [key]: { ...s.layouts[key], ...positions } };
          // Keep storage bounded: drop the oldest saved diagrams.
          const keys = Object.keys(layouts);
          for (const stale of keys.slice(0, Math.max(0, keys.length - MAX_SAVED_LAYOUTS))) {
            delete layouts[stale];
          }
          return { layouts };
        }),
      clearLayout: (key) =>
        set((s) => {
          const { [key]: _removed, ...layouts } = s.layouts;
          return { layouts };
        }),
      resetSession: () =>
        set({ focus: false, selected: [], roles: {}, activeEdges: {}, expanded: {} }),
      requestFocus: (tables) => set({ pendingFocus: tables }),
      takePendingFocus: () => {
        const pending = get().pendingFocus;
        if (pending) set({ pendingFocus: null });
        return pending;
      },
      visit: (table, context, how) =>
        set((s) => {
          const trail = s.trailContext === context ? s.trail : [];
          if (how === 'restart') return { trail: [table], trailContext: context };
          if (trail.at(-1) === table) return { trailContext: context };
          if (how === 'step')
            return { trail: [...trail, table].slice(-MAX_TRAIL), trailContext: context };
          const at = trail.lastIndexOf(table);
          return { trail: at === -1 ? [table] : trail.slice(0, at + 1), trailContext: context };
        }),
      truncateTrail: (length) => set((s) => ({ trail: s.trail.slice(0, Math.max(1, length)) })),
    }),
    {
      name: 'jarvis.erd',
      version: 1,
      storage: createJSONStorage(() => localStorage),
      partialize: ({ detail, showInferred, mergeJunctions, highlightMode, layouts }) => ({
        detail,
        showInferred,
        mergeJunctions,
        highlightMode,
        layouts,
      }),
    },
  ),
);
