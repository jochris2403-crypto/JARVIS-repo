import type { TableInfo } from '@jarvis/shared';
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import { DEFAULT_PAGE_SIZE, type DataView, type FilterSet } from './spec';

/** Column arrangement the user chose for one table. Persisted. */
export interface ColumnLayout {
  /** Column order; columns missing from it (e.g. added later) go at the end. */
  order: string[];
  hidden: string[];
  /** Widths in rem, by column. */
  widths: Record<string, number>;
  pageSize: number;
}

/** Everything about browsing a table except its layout. Session only. */
export type BrowseState = Omit<DataView, 'columns' | 'pageSize'>;

const EMPTY_FILTERS: FilterSet = { op: 'and', rules: [] };

export const emptyBrowse = (): BrowseState => ({
  sort: [],
  search: '',
  columnFilters: {},
  filters: EMPTY_FILTERS,
  page: 0,
});

export const emptyLayout = (): ColumnLayout => ({
  order: [],
  hidden: [],
  widths: {},
  pageSize: DEFAULT_PAGE_SIZE,
});

const MAX_SAVED_LAYOUTS = 200;

interface DataState {
  /** By `connectionId:database:table`. */
  browse: Record<string, BrowseState>;
  layouts: Record<string, ColumnLayout>;

  updateBrowse: (key: string, patch: Partial<BrowseState>) => void;
  updateLayout: (key: string, patch: Partial<ColumnLayout>) => void;
  resetLayout: (key: string) => void;
}

export const useDataStore = create<DataState>()(
  persist(
    (set) => ({
      browse: {},
      layouts: {},
      updateBrowse: (key, patch) =>
        set((s) => {
          const current = s.browse[key] ?? emptyBrowse();
          // Anything but a page change starts again from the first page.
          const page = 'page' in patch ? (patch.page ?? 0) : 0;
          return { browse: { ...s.browse, [key]: { ...current, ...patch, page } } };
        }),
      updateLayout: (key, patch) =>
        set((s) => {
          const layouts = {
            ...s.layouts,
            [key]: { ...(s.layouts[key] ?? emptyLayout()), ...patch },
          };
          const keys = Object.keys(layouts);
          for (const stale of keys.slice(0, Math.max(0, keys.length - MAX_SAVED_LAYOUTS))) {
            delete layouts[stale];
          }
          return { layouts };
        }),
      resetLayout: (key) =>
        set((s) => {
          const { [key]: _removed, ...layouts } = s.layouts;
          return { layouts };
        }),
    }),
    {
      name: 'jarvis.data',
      version: 1,
      storage: createJSONStorage(() => localStorage),
      // Filters and search may contain data values; only the layout is kept on disk.
      partialize: ({ layouts }) => ({ layouts }),
    },
  ),
);

/** The table's columns in the user's order (new columns appended), and which are visible. */
export function arrangeColumns(
  table: TableInfo,
  layout: ColumnLayout,
): { ordered: string[]; visible: string[] } {
  const names = table.columns.map((c) => c.name);
  const known = new Set(names);
  const ordered = [
    ...layout.order.filter((n) => known.has(n)),
    ...names.filter((n) => !layout.order.includes(n)),
  ];
  const hidden = new Set(layout.hidden);
  return { ordered, visible: ordered.filter((n) => !hidden.has(n)) };
}

export function resetDataStore() {
  useDataStore.setState({ browse: {}, layouts: {} });
}
