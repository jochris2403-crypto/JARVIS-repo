import { getEngine, type DatabaseSchema } from '@jarvis/shared';
import { Database, RefreshCw, Table2 } from 'lucide-react';
import { useLocation, useNavigate, useSearchParams } from 'react-router';
import { SCHEMA_OBJECT_PARAM, schemaObjectPath, workspacePath } from '@/app/paths';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Spinner } from '@/components/ui/spinner';
import { useActiveEngine } from '@/hooks/use-module-nav';
import { useConnectionStore } from '@/stores/connection-store';
import { ExplorerToolbar } from './explorer-toolbar';
import { SchemaTree } from './schema-tree';
import { parseObjectKey } from './tree-model';

/**
 * Sidebar database explorer: the hierarchical tree of the active database, with
 * search, object-type filters, right-click actions and refresh.
 */
export function ExplorerList() {
  const hasActive = useConnectionStore((s) => s.activeId !== null);
  const activeDatabase = useConnectionStore((s) => s.activeDatabase);
  const schema = useConnectionStore((s) => s.schema);
  const status = useConnectionStore((s) => s.schemaStatus);
  const error = useConnectionStore((s) => s.schemaError);
  const refreshSchema = useConnectionStore((s) => s.refreshSchema);
  const noun = getEngine(useActiveEngine()).databaseNoun;

  if (!hasActive) {
    return (
      <EmptyState
        size="sm"
        icon={Database}
        title="No connection open"
        description="Connect to a server to browse its tables, views and routines."
      />
    );
  }
  if (!activeDatabase) {
    return (
      <EmptyState
        size="sm"
        icon={Database}
        title={`Select a ${noun}`}
        description={`Choose one from the ${noun} menu in the top bar.`}
      />
    );
  }
  if (status === 'error') {
    return (
      <div className="flex flex-col items-start gap-2 px-3 py-2.5">
        <p className="text-xs text-danger">
          Could not read {activeDatabase}. {error}
        </p>
        <Button size="xs" onClick={() => void refreshSchema()}>
          <RefreshCw /> Retry
        </Button>
      </div>
    );
  }
  if (!schema) {
    return (
      <div className="flex items-center gap-2 px-3 py-3 text-xs text-fg-subtle">
        <Spinner className="size-3.5" label={`Reading ${activeDatabase}`} /> Reading{' '}
        {activeDatabase}…
      </div>
    );
  }
  if (schema.tables.length === 0) {
    return (
      <EmptyState
        size="sm"
        icon={Table2}
        title={`Empty ${noun}`}
        description={`${schema.database} has no tables or views.`}
      />
    );
  }

  return <SidebarTree schema={schema} />;
}

/** The tree itself; clicking an object opens it in Schematics. */
function SidebarTree({ schema }: { schema: DatabaseSchema }) {
  const navigate = useNavigate();
  const location = useLocation();
  const [params] = useSearchParams();
  // Mark the object Schematics is showing, when it is on screen.
  const selected =
    location.pathname === workspacePath('schema')
      ? parseObjectKey(params.get(SCHEMA_OBJECT_PARAM))
      : null;

  return (
    <div className="flex flex-col gap-1">
      <ExplorerToolbar tree="sidebar" className="px-1.5" />
      <SchemaTree
        schema={schema}
        tree="sidebar"
        label={`Objects in ${schema.database}`}
        selected={selected}
        queryButtons
        onOpen={(object, section) => void navigate(schemaObjectPath(object, section))}
      />
    </div>
  );
}
