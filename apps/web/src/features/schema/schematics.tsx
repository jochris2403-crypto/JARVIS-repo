import { getEngine, type DatabaseSchema } from '@jarvis/shared';
import { names } from '@/lib/names';
import { useStructureLocked } from './use-structure-locked';
import { CircleAlert, Lock, RefreshCw } from 'lucide-react';
import type { ReactNode } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import {
  SCHEMA_OBJECT_PARAM,
  SCHEMA_TAB_PARAM,
  schemaObjectPath,
  type SchemaTab,
} from '@/app/paths';
import { WORKSPACE_ICONS } from '@/app/workspace-icons';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Spinner } from '@/components/ui/spinner';
import { ExplorerToolbar } from '@/features/explorer/explorer-toolbar';
import { SchemaTree } from '@/features/explorer/schema-tree';
import { findObject, KIND_LABELS, parseObjectKey } from '@/features/explorer/tree-model';
import { CqlObjectsPanel } from '@/features/manage/cassandra/cql-objects-panel';
import { useKeyspaceObjects, useKeyspaces } from '@/features/manage/cassandra/use-keyspace-objects';
import { ObjectsPanel } from '@/features/manage/objects-panel';
import { CqlTableActionDialogs } from '@/features/structure/cassandra/cql-table-structure';
import { TableActionDialogs } from '@/features/structure/table-actions';
import { useActiveEngine } from '@/hooks/use-module-nav';
import { formatCount } from '@/lib/utils';
import { DatabaseSummary } from './database-overview';
import { RoutineDetails, TableDetails, TriggerDetails, type CqlContext } from './object-details';
import { WorkspaceName } from '@/components/names';

const TABS: readonly string[] = [
  'columns',
  'indexes',
  'constraints',
  'relationships',
  'foreign-keys',
  'checks',
  'triggers',
  'parameters',
  'structure',
  'definition',
];

/**
 * The Schematics tab: every object of the database (PostgreSQL schema, Cassandra
 * keyspace) in a tree on the left; on the right, the chosen object, with its structure
 * editable in place, or (with nothing chosen) every object with create, rename and
 * drop. The object, its tab and any open table dialog live in the URL, so they survive
 * a reload and can be linked to.
 */
export function Schematics({ schema }: { schema: DatabaseSchema }) {
  return useActiveEngine() === 'cassandra' ? (
    <CassandraSchematics schema={schema} />
  ) : (
    <SchematicsLayout schema={schema} root={<SqlObjects schema={schema} />}>
      <TableActionDialogs schema={schema} />
    </SchematicsLayout>
  );
}

function SqlObjects({ schema }: { schema: DatabaseSchema }) {
  const readOnly = useStructureLocked();
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <DatabaseSummary schema={schema} />
      <ObjectsPanel schema={schema} readOnly={readOnly} />
    </div>
  );
}

/** Cassandra reads the keyspace's own objects (options, indexes, types…) once for every view. */
function CassandraSchematics({ schema }: { schema: DatabaseSchema }) {
  const readOnly = useStructureLocked();
  const { state, reload } = useKeyspaceObjects(schema.database);
  const keyspaces = useKeyspaces();
  const cluster = keyspaces.state.status === 'ready' ? keyspaces.state.data.cluster : null;
  const objects = state.status === 'ready' ? state.data : null;
  const onChanged = () => {
    reload();
    keyspaces.reload();
  };
  const cql: CqlContext = { objects, cluster, onChanged };

  let root: ReactNode;
  if (state.status === 'error') {
    root = (
      <Centered>
        <EmptyState
          icon={CircleAlert}
          title="Could not read the keyspace"
          description={state.message}
          actions={
            <Button onClick={reload}>
              <RefreshCw /> Try again
            </Button>
          }
        />
      </Centered>
    );
  } else if (!objects) {
    root = (
      <Centered>
        <div role="status" className="flex items-center gap-2.5 text-sm text-fg-muted">
          <Spinner label={`Reading ${schema.database}`} /> Reading {schema.database}…
        </div>
      </Centered>
    );
  } else {
    root = (
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <DatabaseSummary schema={schema} />
        <CqlObjectsPanel
          objects={objects}
          cluster={cluster}
          readOnly={readOnly}
          onChanged={onChanged}
        />
      </div>
    );
  }

  return (
    <SchematicsLayout schema={schema} root={root} cql={cql}>
      {objects && (
        <CqlTableActionDialogs objects={objects} cluster={cluster} onChanged={onChanged} />
      )}
    </SchematicsLayout>
  );
}

function SchematicsLayout({
  schema,
  root,
  cql,
  children,
}: {
  schema: DatabaseSchema;
  /** What shows with no object chosen: the database and all of its objects. */
  root: ReactNode;
  cql?: CqlContext;
  /** Dialogs opened from the URL. */
  children?: ReactNode;
}) {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const engine = getEngine(useActiveEngine());
  const readOnly = useStructureLocked();
  const selected = parseObjectKey(params.get(SCHEMA_OBJECT_PARAM));
  const tabParam = params.get(SCHEMA_TAB_PARAM);
  const tab = tabParam && TABS.includes(tabParam) ? (tabParam as SchemaTab) : null;
  const found = selected ? findObject(schema, selected) : null;

  const onTabChange = (next: SchemaTab) => {
    const updated = new URLSearchParams(params);
    updated.set(SCHEMA_TAB_PARAM, next);
    setParams(updated, { replace: true });
  };

  let details;
  if (!selected) {
    details = root;
  } else if (!found) {
    details = (
      <Centered>
        <EmptyState
          icon={CircleAlert}
          title={`${KIND_LABELS[selected.kind].one} not found`}
          description={
            <>
              <span className="font-mono text-fg">{selected.name}</span> is not in{' '}
              <span className="font-mono text-fg">{schema.database}</span>. It may have been renamed
              or dropped since this link was made.
            </>
          }
          actions={
            <Button onClick={() => void navigate(schemaObjectPath(null))}>
              Show {engine.databaseNoun}
            </Button>
          }
        />
      </Centered>
    );
  } else if (found.type === 'table') {
    details = (
      <TableDetails
        key={found.table.name}
        schema={schema}
        table={found.table}
        tab={tab}
        onTabChange={onTabChange}
        cql={cql}
      />
    );
  } else if (found.type === 'trigger') {
    details = (
      <TriggerDetails
        key={found.trigger.name}
        trigger={found.trigger}
        tab={tab}
        onTabChange={onTabChange}
      />
    );
  } else {
    details = (
      <RoutineDetails
        key={found.routine.name}
        routine={found.routine}
        tab={tab}
        onTabChange={onTabChange}
      />
    );
  }

  const WorkspaceIcon = WORKSPACE_ICONS.schema;
  const objectCount = schema.tables.length + schema.routines.length + schema.triggers.length;

  return (
    <div className="flex h-full flex-col bg-bg">
      <header className="flex h-11 shrink-0 items-center gap-2 border-b border-border bg-surface px-3">
        <WorkspaceIcon className="size-4 text-accent" />
        <h1 className="text-sm font-semibold">
          <WorkspaceName id="schema" />
        </h1>
        <Badge tone="accent" className="font-mono">
          {schema.database}
        </Badge>
        <span className="text-2xs text-fg-subtle">
          {formatCount(objectCount)}{' '}
          {engine.ddlTools || engine.routines ? 'objects' : engine.tableNounPlural}
        </span>
        {readOnly && (
          <Badge tone="warning">
            <Lock className="size-2.5" />{' '}
            {engine.ddlTools
              ? 'Read-only: changes are disabled'
              : `Browse only: change ${engine.tableNounPlural} in the ${names().workspace('query')}`}
          </Badge>
        )}
        {engine.ddlTools && (
          <span className="ml-auto hidden text-2xs text-fg-subtle lg:inline">
            Every change shows its {engine.language} first and runs only when you apply it.
          </span>
        )}
      </header>
      <div className="flex min-h-0 flex-1">
        <nav
          aria-label="Schema objects"
          className="flex w-72 shrink-0 flex-col border-r border-border bg-surface"
        >
          <ExplorerToolbar tree="workspace" className="shrink-0 border-b border-border p-2" />
          <div className="min-h-0 flex-1 overflow-y-auto">
            <SchemaTree
              schema={schema}
              tree="workspace"
              label={`Schema of ${schema.database}`}
              selected={found ? selected : null}
              onOpen={(object, section) => void navigate(schemaObjectPath(object, section))}
            />
          </div>
        </nav>
        <section
          aria-label={
            found && selected
              ? `${KIND_LABELS[selected.kind].one} ${selected.name}`
              : `${engine.databaseNoun[0]!.toUpperCase()}${engine.databaseNoun.slice(1)} ${schema.database}`
          }
          className="flex min-w-0 flex-1 flex-col bg-surface"
        >
          {details}
        </section>
      </div>
      {children}
    </div>
  );
}

function Centered({ children }: { children: ReactNode }) {
  return <div className="flex flex-1 items-center justify-center">{children}</div>;
}
