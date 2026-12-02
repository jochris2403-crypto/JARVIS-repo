import { CircleAlert, Database, Lock, RefreshCw } from 'lucide-react';
import type { ReactNode } from 'react';
import { WORKSPACE_ICONS } from '@/app/workspace-icons';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Spinner } from '@/components/ui/spinner';
import { selectActiveProfile, useConnectionStore } from '@/stores/connection-store';
import { DatabasesPanel } from './databases-panel';
import { ObjectsPanel } from './objects-panel';

/**
 * Database Management: the databases on the connection (left) and every object in
 * the active database (right). Works without an active database, so a database
 * can be created first, and keeps working after the active one is dropped.
 */
export function ManageWorkspace() {
  const profile = useConnectionStore(selectActiveProfile);
  const activeDatabase = useConnectionStore((s) => s.activeDatabase);
  const schema = useConnectionStore((s) => s.schema);
  const schemaStatus = useConnectionStore((s) => s.schemaStatus);
  const schemaError = useConnectionStore((s) => s.schemaError);
  const refreshSchema = useConnectionStore((s) => s.refreshSchema);
  const readOnly = profile?.readOnly ?? false;
  const Icon = WORKSPACE_ICONS.manage;

  let objects;
  if (!activeDatabase) {
    objects = (
      <Centered>
        <EmptyState
          icon={Database}
          title="Choose a database"
          description="Pick a database on the left to see and manage its tables, views, routines and triggers."
        />
      </Centered>
    );
  } else if (schemaStatus === 'error') {
    objects = (
      <Centered>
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
      </Centered>
    );
  } else if (!schema || schema.database !== activeDatabase) {
    objects = (
      <Centered>
        <div role="status" className="flex items-center gap-2.5 text-sm text-fg-muted">
          <Spinner label={`Reading schema of ${activeDatabase}`} /> Reading schema of{' '}
          {activeDatabase}…
        </div>
      </Centered>
    );
  } else {
    objects = <ObjectsPanel schema={schema} readOnly={readOnly} />;
  }

  return (
    <div className="flex h-full flex-col bg-bg">
      <header className="flex h-11 shrink-0 items-center gap-2 border-b border-border bg-surface px-3">
        <Icon className="size-4 text-accent" />
        <h1 className="text-sm font-semibold">Database Management</h1>
        {profile && (
          <Badge tone="accent" className="font-mono">
            {profile.name}
            {activeDatabase ? ` / ${activeDatabase}` : ''}
          </Badge>
        )}
        {readOnly && (
          <Badge tone="warning">
            <Lock className="size-2.5" /> Read-only: changes are disabled
          </Badge>
        )}
        <span className="ml-auto hidden text-2xs text-fg-subtle md:inline">
          Every change shows its SQL and consequences first and runs only when you apply it.
        </span>
        {activeDatabase && (
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label="Reload schema"
            onClick={() => void refreshSchema()}
          >
            <RefreshCw />
          </Button>
        )}
      </header>
      <div className="flex min-h-0 flex-1">
        <DatabasesPanel readOnly={readOnly} />
        {objects}
      </div>
    </div>
  );
}

function Centered({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-1 items-center justify-center bg-surface">{children}</div>
  );
}
