import { getEngine } from '@jarvis/shared';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { KeyspacesPanel } from '@/features/manage/cassandra/keyspaces-panel';
import { useKeyspaces } from '@/features/manage/cassandra/use-keyspace-objects';
import { DatabasesPanel } from '@/features/manage/databases-panel';
import { PgSchemasPanel } from '@/features/manage/postgres/pg-schemas-panel';
import { usePgSchemas } from '@/features/manage/postgres/use-pg-objects';
import { useActiveEngine } from '@/hooks/use-module-nav';
import { selectActiveProfile, useConnectionStore } from '@/stores/connection-store';

const PANEL = 'w-full flex-1 border-r-0';

/**
 * The connection's databases (PostgreSQL schemas, Cassandra keyspaces), opened from
 * the top-bar picker: choose one, or create, rename and drop them. Every change shows
 * its statements first and runs only when applied.
 */
export function ManageDatabasesDialog({
  open,
  onOpenChange,
  startCreating = false,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Open the create dialog straight away. */
  startCreating?: boolean;
}) {
  const engine = getEngine(useActiveEngine());
  const readOnly = useConnectionStore(selectActiveProfile)?.readOnly ?? false;
  const nouns = engine.databaseNounPlural;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="top-[10%] flex h-[75vh] max-w-xl flex-col overflow-hidden">
        <DialogHeader>
          <DialogTitle>Manage {nouns}</DialogTitle>
          <DialogDescription>
            Choose the {engine.databaseNoun} to work in, or create, rename and drop {nouns}.
            {readOnly && ' This connection is read-only.'}
          </DialogDescription>
        </DialogHeader>
        <div className="flex min-h-0 flex-1">
          {engine.id === 'cassandra' ? (
            <Keyspaces readOnly={readOnly} startCreating={startCreating} />
          ) : engine.id === 'postgres' ? (
            <PgSchemas readOnly={readOnly} startCreating={startCreating} />
          ) : (
            <DatabasesPanel readOnly={readOnly} className={PANEL} startCreating={startCreating} />
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

interface PanelProps {
  readOnly: boolean;
  startCreating: boolean;
}

function Keyspaces(props: PanelProps) {
  const { state, reload } = useKeyspaces();
  return <KeyspacesPanel {...props} state={state} reload={reload} className={PANEL} />;
}

function PgSchemas(props: PanelProps) {
  const { state, reload } = usePgSchemas();
  return <PgSchemasPanel {...props} state={state} reload={reload} className={PANEL} />;
}
