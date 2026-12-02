import { getWorkspace, type WorkspaceId } from '@jarvis/shared';
import { CircleAlert, Database, Lock, Plus, RefreshCw, Unplug } from 'lucide-react';
import { Suspense, useEffect, type ReactNode } from 'react';
import { WorkspaceErrorBoundary } from '@/components/layout/workspace-error-boundary';
import {
  DataExplorer,
  ManageWorkspace,
  preloadWorkspace,
  QueryBuilder,
  RelationshipDesigner,
  SchemaExplorer,
  SchemaSummary,
  StructureWorkspace,
} from '@/app/lazy-workspaces';
import { WORKSPACE_ICONS } from '@/app/workspace-icons';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Spinner } from '@/components/ui/spinner';
import { DatabaseSwitcher } from '@/features/connections/connection-switcher';
import { SystemStatusPanel } from '@/features/system/system-status-panel';
import { selectActiveProfile, useConnectionStore } from '@/stores/connection-store';

/**
 * A workspace's frame: header plus content. Workspaces operate on a live
 * connection and database, so this resolves those prerequisites first and only
 * then renders the workspace's own content.
 */
export function WorkspacePage({ id }: { id: WorkspaceId }) {
  // Fetch the workspace's code while the connection and schema are still loading.
  useEffect(() => preloadWorkspace(id), [id]);
  return (
    <WorkspaceErrorBoundary key={id}>
      <Suspense
        fallback={
          <div className="flex h-full items-center justify-center">
            <Loading label="Loading workspace…" />
          </div>
        }
      >
        <WorkspaceFrame id={id} />
      </Suspense>
    </WorkspaceErrorBoundary>
  );
}

function WorkspaceFrame({ id }: { id: WorkspaceId }) {
  const workspace = getWorkspace(id);
  const Icon = WORKSPACE_ICONS[id];
  const active = useConnectionStore(selectActiveProfile);
  const activeDatabase = useConnectionStore((s) => s.activeDatabase);
  const schema = useConnectionStore((s) => s.schema);
  const databasesStatus = useConnectionStore((s) => s.databasesStatus);

  // These workspaces are full-bleed and bring their own header.
  if (id === 'query' && active && schema) return <QueryBuilder schema={schema} />;
  if (id === 'relationships' && active && schema) return <RelationshipDesigner schema={schema} />;
  if (id === 'schema' && active && schema) return <SchemaExplorer schema={schema} />;
  if (id === 'data' && active && schema) return <DataExplorer schema={schema} />;
  if (id === 'structure' && active && schema) return <StructureWorkspace schema={schema} />;
  // Needs only the database list: databases can be created before one is chosen.
  if (id === 'manage' && active && databasesStatus === 'ready') return <ManageWorkspace />;

  return (
    <div className="mx-auto flex min-h-full w-full max-w-5xl flex-col gap-5 px-6 py-6">
      <header className="flex items-start gap-3">
        <div className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-border-strong bg-surface-raised text-accent shadow-raised">
          <Icon className="size-4" />
        </div>
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-base font-semibold tracking-tight">{workspace.label}</h1>
            {active ? (
              <Badge tone="accent" className="font-mono">
                {active.name}
                {activeDatabase ? ` / ${activeDatabase}` : ''}
              </Badge>
            ) : (
              <Badge>No connection</Badge>
            )}
            {active?.readOnly && (
              <Badge tone="warning">
                <Lock className="size-2.5" /> Read-only
              </Badge>
            )}
          </div>
          <p className="mt-0.5 text-xs text-fg-muted">
            {workspace.description}
            {active?.serverVersion && id === 'overview' && (
              <span className="text-fg-subtle"> · MySQL {active.serverVersion}</span>
            )}
          </p>
        </div>
      </header>

      {id === 'overview' && !active && <SystemStatusPanel />}
      <WorkspaceContent label={workspace.label} />
    </div>
  );
}

function Frame({ children }: { children: ReactNode }) {
  return (
    <div className="flex flex-1 items-center justify-center rounded-lg border border-dashed border-border-strong bg-surface/60">
      {children}
    </div>
  );
}

function WorkspaceContent({ label }: { label: string }) {
  const hasActive = useConnectionStore((s) => s.activeId !== null);
  const hasProfiles = useConnectionStore((s) => s.profiles.length > 0);
  const activeDatabase = useConnectionStore((s) => s.activeDatabase);
  const databasesStatus = useConnectionStore((s) => s.databasesStatus);
  const databasesError = useConnectionStore((s) => s.databasesError);
  const schema = useConnectionStore((s) => s.schema);
  const schemaStatus = useConnectionStore((s) => s.schemaStatus);
  const schemaError = useConnectionStore((s) => s.schemaError);
  const refreshSchema = useConnectionStore((s) => s.refreshSchema);
  const openDialog = useConnectionStore((s) => s.openDialog);

  if (!hasActive) {
    return (
      <Frame>
        <EmptyState
          icon={Unplug}
          title="No active MySQL connection"
          description={
            hasProfiles
              ? `${label} works on a live database. Open one of your saved connections from the sidebar, or add another.`
              : `${label} works on a live database. Add a connection to a MySQL server to get started.`
          }
          actions={
            <Button variant="primary" onClick={() => openDialog({ mode: 'create' })}>
              <Plus /> New connection
            </Button>
          }
        />
      </Frame>
    );
  }

  if (databasesStatus === 'error') {
    return (
      <Frame>
        <EmptyState
          icon={CircleAlert}
          title="Could not list databases"
          description={databasesError}
          actions={
            <Button onClick={() => void refreshSchema()}>
              <RefreshCw /> Try again
            </Button>
          }
        />
      </Frame>
    );
  }

  if (!activeDatabase) {
    return (
      <Frame>
        {databasesStatus === 'ready' ? (
          <EmptyState
            icon={Database}
            title="Select a database"
            description="You are connected. Choose the database you want to work with."
            actions={<DatabaseSwitcher />}
          />
        ) : (
          <Loading label="Loading databases…" />
        )}
      </Frame>
    );
  }

  if (schemaStatus === 'error') {
    return (
      <Frame>
        <EmptyState
          icon={CircleAlert}
          title="Could not read the schema"
          description={schemaError}
          actions={
            <Button onClick={() => void refreshSchema()}>
              <RefreshCw /> Try again
            </Button>
          }
        />
      </Frame>
    );
  }

  if (!schema) {
    return (
      <Frame>
        <Loading label={`Reading schema of ${activeDatabase}…`} />
      </Frame>
    );
  }

  // Every other workspace returned earlier, once its connection and schema were ready.
  return <SchemaSummary schema={schema} />;
}

function Loading({ label }: { label: string }) {
  return (
    <div role="status" className="flex items-center gap-2.5 py-16 text-sm text-fg-muted">
      <Spinner label={label} /> {label}
    </div>
  );
}
