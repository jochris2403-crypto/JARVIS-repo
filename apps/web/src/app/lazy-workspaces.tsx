import type { WorkspaceId } from '@jarvis/shared';
import { createElement, lazy, useState, type ComponentType } from 'react';

/*
 * Workspaces are loaded on first use, so heavy dependencies (React Flow and dagre
 * for the Relationship Designer, TanStack Table/Virtual for the grids) are only
 * downloaded when a workspace that needs them is opened.
 *
 * A workspace whose chunk has already arrived (see `preloadWorkspace`) renders
 * directly, without flashing the loading state; otherwise it goes through
 * React.lazy. Callers need a <Suspense> boundary above them.
 */
function lazyWorkspace<P extends object>(load: () => Promise<ComponentType<P>>) {
  let loaded: ComponentType<P> | undefined;
  let pending: Promise<ComponentType<P>> | undefined;
  const preload = () =>
    (pending ??= load()
      .then((component) => (loaded = component))
      .catch((error: unknown) => {
        // Let a later attempt retry (e.g. after a network blip).
        pending = undefined;
        throw error;
      }));
  const Lazy = lazy(() => preload().then((component) => ({ default: component })));
  function Workspace(props: P) {
    // Fixed per mount, so the subtree is never remounted when the chunk arrives.
    const [Component] = useState<ComponentType<P>>(() => loaded ?? Lazy);
    return createElement(Component, props);
  }
  return Object.assign(Workspace, { preload });
}

export const SchemaSummary = lazyWorkspace(() =>
  import('@/features/overview/schema-summary').then((m) => m.SchemaSummary),
);
export const QueryBuilder = lazyWorkspace(() =>
  import('@/features/query/query-builder').then((m) => m.QueryBuilder),
);
export const RelationshipDesigner = lazyWorkspace(() =>
  import('@/features/erd/relationship-designer').then((m) => m.RelationshipDesigner),
);
export const SchemaExplorer = lazyWorkspace(() =>
  import('@/features/schema/schema-explorer').then((m) => m.SchemaExplorer),
);
export const DataExplorer = lazyWorkspace(() =>
  import('@/features/data/data-explorer').then((m) => m.DataExplorer),
);
export const StructureWorkspace = lazyWorkspace(() =>
  import('@/features/structure/structure-workspace').then((m) => m.StructureWorkspace),
);
export const ManageWorkspace = lazyWorkspace(() =>
  import('@/features/manage/manage-workspace').then((m) => m.ManageWorkspace),
);

const BY_WORKSPACE: Record<WorkspaceId, { preload: () => Promise<unknown> }> = {
  overview: SchemaSummary,
  query: QueryBuilder,
  relationships: RelationshipDesigner,
  schema: SchemaExplorer,
  data: DataExplorer,
  structure: StructureWorkspace,
  manage: ManageWorkspace,
};

/**
 * Starts downloading a workspace's code (e.g. while its connection or schema is
 * still loading). Failures are left to the render, which shows the error.
 */
export function preloadWorkspace(id: WorkspaceId): void {
  void BY_WORKSPACE[id]?.preload().catch(() => undefined);
}

/** Loads every workspace up front (tests render them synchronously this way). */
export function preloadAllWorkspaces(): Promise<unknown> {
  return Promise.all(Object.values(BY_WORKSPACE).map((w) => w.preload()));
}

export const EdithWorkspace = lazyWorkspace(() =>
  import('@/features/edith/edith-workspace').then((m) => m.EdithWorkspace),
);
export const FridayWorkspace = lazyWorkspace(() =>
  import('@/features/friday/friday-workspace').then((m) => m.FridayWorkspace),
);
