import { createContext, useContext } from 'react';
import { useQueryStore } from '@/stores/query-store';
import {
  getScope,
  scopeChain,
  updateScope,
  type BuilderState,
  type ScopeKind,
  type ScopePath,
  type ScopeStep,
  type TableNode,
} from './model';

/*
 * Which query the builder's sections are editing. The main query is the store's
 * `builder`; WITH queries, UNION parts and subqueries are opened in the same
 * sections ("drilling in"), so every builder step works for nested queries too.
 */

export interface ScopeNavigation {
  path: ScopePath;
  open: (step: ScopeStep) => void;
  /** Goes back to an ancestor; 0 is the main query. */
  back: (depth?: number) => void;
}

/** Provided by the Workshop's Build mode; the default (no provider) edits the main query. */
export const ScopeContext = createContext<ScopeNavigation>({
  path: [],
  open: () => undefined,
  back: () => undefined,
});

export const useScopeNavigation = () => useContext(ScopeContext);

export interface BuilderScope {
  path: ScopePath;
  kind: ScopeKind;
  /** The query being edited. */
  state: BuilderState;
  update: (fn: (state: BuilderState) => BuilderState) => void;
  root: BuilderState;
  /** The query enclosing a subquery (null otherwise). */
  parent: BuilderState | null;
  updateParent: (fn: (state: BuilderState) => BuilderState) => void;
  /** Tables of the enclosing queries of a subquery, innermost last. */
  outerTables: TableNode[][];
}

export function useBuilderScope(): BuilderScope {
  const { path } = useScopeNavigation();
  const root = useQueryStore((s) => s.builder);
  const rootUpdate = useQueryStore((s) => s.update);
  const state = getScope(root, path) ?? root;
  const live = getScope(root, path) ? path : [];
  const last = live.at(-1);
  const parentPath = live.slice(0, -1);
  const update = (fn: (state: BuilderState) => BuilderState) =>
    rootUpdate((r) => updateScope(r, live, fn));
  const updateParent = (fn: (state: BuilderState) => BuilderState) =>
    rootUpdate((r) => updateScope(r, parentPath, fn));
  const chain = scopeChain(root, live);
  // Only subqueries see outer tables; a WITH query or UNION part starts afresh.
  const outerTables: TableNode[][] = [];
  for (let i = live.length - 1; i >= 0 && live[i]!.kind === 'subquery'; i--) {
    outerTables.unshift(chain[i]!.tables);
  }
  return {
    path: live,
    kind: last?.kind ?? 'main',
    state,
    update,
    root,
    parent: last?.kind === 'subquery' ? chain.at(-2)! : null,
    updateParent,
    outerTables,
  };
}
