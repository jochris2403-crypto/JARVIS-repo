import type { DatabaseSchema } from '@jarvis/shared';
import { CircleAlert } from 'lucide-react';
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
import { ExplorerToolbar } from '@/features/explorer/explorer-toolbar';
import { SchemaTree } from '@/features/explorer/schema-tree';
import { findObject, KIND_LABELS, parseObjectKey } from '@/features/explorer/tree-model';
import { formatCount } from '@/lib/utils';
import { DatabaseOverview } from './database-overview';
import { RoutineDetails, TableDetails, TriggerDetails } from './object-details';

const TABS: readonly string[] = [
  'columns',
  'indexes',
  'constraints',
  'relationships',
  'triggers',
  'parameters',
  'definition',
];

/**
 * The Schema Explorer workspace: the database tree on the left, the chosen object's
 * metadata on the right. The chosen object and tab live in the URL, so they survive a
 * reload and can be linked to (the sidebar explorer opens objects here).
 */
export function SchemaExplorer({ schema }: { schema: DatabaseSchema }) {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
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
    details = <DatabaseOverview schema={schema} />;
  } else if (!found) {
    details = (
      <div className="flex flex-1 items-center justify-center">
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
            <Button onClick={() => void navigate(schemaObjectPath(null))}>Show database</Button>
          }
        />
      </div>
    );
  } else if (found.type === 'table') {
    details = (
      <TableDetails
        key={found.table.name}
        schema={schema}
        table={found.table}
        tab={tab}
        onTabChange={onTabChange}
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
        <h1 className="text-sm font-semibold">Schema Explorer</h1>
        <Badge tone="accent" className="font-mono">
          {schema.database}
        </Badge>
        <span className="text-2xs text-fg-subtle">{formatCount(objectCount)} objects</span>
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
              : 'Database overview'
          }
          className="flex min-w-0 flex-1 flex-col bg-surface"
        >
          {details}
        </section>
      </div>
    </div>
  );
}
