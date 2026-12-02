import { create } from 'zustand';
import { OBJECT_KINDS, type ObjectKind } from './tree-model';

/** The two places a schema tree appears. Each keeps its own expansion and search. */
export type TreeId = 'sidebar' | 'workspace';

export interface ExplorerFilter {
  query: string;
  kinds: ObjectKind[];
  searchColumns: boolean;
}

export interface ExactCount {
  rows: number | string;
  durationMs: number;
  countedAt: number;
}

const DEFAULT_FILTER: ExplorerFilter = {
  query: '',
  kinds: [...OBJECT_KINDS],
  searchColumns: true,
};

/** Open by default: the database and its table and view groups. */
export const DEFAULT_OPEN: ReadonlySet<string> = new Set(['db', 'g:table', 'g:view']);

interface ExplorerState {
  /** Explicit expand/collapse per `treeId|connectionId:database`, then node id. */
  open: Record<string, Record<string, boolean>>;
  filters: Record<TreeId, ExplorerFilter>;
  /** Exact row counts the user asked for, per `connectionId:database`, then table. */
  counts: Record<string, Record<string, ExactCount>>;
  /** Tables currently being counted (same keys as `counts`). */
  counting: Record<string, true>;

  setOpen: (treeKey: string, nodeId: string, open: boolean) => void;
  setFilter: (tree: TreeId, patch: Partial<ExplorerFilter>) => void;
  setCount: (contextKey: string, table: string, count: ExactCount) => void;
  setCounting: (contextKey: string, table: string, counting: boolean) => void;
}

export const useExplorerStore = create<ExplorerState>()((set) => ({
  open: {},
  filters: { sidebar: DEFAULT_FILTER, workspace: DEFAULT_FILTER },
  counts: {},
  counting: {},

  setOpen: (treeKey, nodeId, value) =>
    set((s) => ({ open: { ...s.open, [treeKey]: { ...s.open[treeKey], [nodeId]: value } } })),
  setFilter: (tree, patch) =>
    set((s) => ({ filters: { ...s.filters, [tree]: { ...s.filters[tree], ...patch } } })),
  setCount: (contextKey, table, count) =>
    set((s) => ({
      counts: { ...s.counts, [contextKey]: { ...s.counts[contextKey], [table]: count } },
    })),
  setCounting: (contextKey, table, counting) =>
    set((s) => {
      const key = `${contextKey}|${table}`;
      const next = { ...s.counting };
      if (counting) next[key] = true;
      else delete next[key];
      return { counting: next };
    }),
}));

export function resetExplorerStore() {
  useExplorerStore.setState({
    open: {},
    filters: { sidebar: DEFAULT_FILTER, workspace: DEFAULT_FILTER },
    counts: {},
    counting: {},
  });
}
