import type { WorkspaceId } from '@jarvis/shared';
import { createElement, lazy, useState, type ComponentType } from 'react';

/*
 * Workspaces are loaded on first use, so heavy dependencies (React Flow and dagre
 * for the Holomap, TanStack Table/Virtual for the grids) are only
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
export const Workshop = lazyWorkspace(() =>
  import('@/features/query/workshop').then((m) => m.Workshop),
);
export const Holomap = lazyWorkspace(() =>
  import('@/features/erd/relationships-workspace').then((m) => m.RelationshipsWorkspace),
);
export const Schematics = lazyWorkspace(() =>
  import('@/features/schema/schematics').then((m) => m.Schematics),
);

const BY_WORKSPACE: Record<WorkspaceId, { preload: () => Promise<unknown> }> = {
  overview: SchemaSummary,
  query: Workshop,
  relationships: Holomap,
  schema: Schematics,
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
export const HomerWorkspace = lazyWorkspace(() =>
  import('@/features/homer/homer-workspace').then((m) => m.HomerWorkspace),
);
export const KarenWorkspace = lazyWorkspace(() =>
  import('@/features/karen/karen-workspace').then((m) => m.KarenWorkspace),
);
export const FridayWorkspace = lazyWorkspace(() =>
  import('@/features/friday/friday-workspace').then((m) => m.FridayWorkspace),
);
