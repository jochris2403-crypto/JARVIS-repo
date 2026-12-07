import type { DatabaseSchema } from '@jarvis/shared';
import { useNavigate, useSearchParams } from 'react-router';
import { ChangeDialog } from '@/features/manage/change-dialog';
import { TruncateDialog } from '@/features/manage/postgres/pg-forms';
import { useActiveEngine } from '@/hooks/use-module-nav';
import { selectActiveProfile, useConnectionStore } from '@/stores/connection-store';
import { CreateTableDialog } from './create-table-dialog';
import {
  openTableName,
  parseStructureAction,
  STRUCTURE_ACTION_PARAM,
  structurePath,
} from './paths';
import { DropTableDialog, RenameTableDialog } from './structure-dialogs';

/**
 * Table-level dialogs of Schematics (MySQL and PostgreSQL), opened from the URL so any
 * tab or menu can link to them: `?action=create`, and `&action=rename|drop|truncate`
 * for the open table. Every change shows its SQL before it runs.
 */
export function TableActionDialogs({ schema }: { schema: DatabaseSchema }) {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const readOnly = useConnectionStore(selectActiveProfile)?.readOnly ?? false;
  const engine = useActiveEngine();
  const action = parseStructureAction(params.get(STRUCTURE_ACTION_PARAM));
  const tableName = openTableName(params);
  const table = schema.tables.find((t) => t.type === 'table' && t.name === tableName);
  if (!action || readOnly) return null;
  const closeAction = () => void navigate(structurePath(table?.name ?? null), { replace: true });

  if (action === 'create') {
    return (
      <CreateTableDialog
        onClose={closeAction}
        onApplied={(result) => void navigate(structurePath(result.table), { replace: true })}
      />
    );
  }
  if (!table) return null;
  if (action === 'rename') {
    return (
      <RenameTableDialog
        table={table}
        onClose={closeAction}
        onApplied={(result) => void navigate(structurePath(result.table), { replace: true })}
      />
    );
  }
  if (action === 'drop') {
    return (
      <DropTableDialog
        table={table}
        onClose={closeAction}
        onApplied={() => void navigate(structurePath(null), { replace: true })}
      />
    );
  }
  // PostgreSQL truncates with its own options (RESTART IDENTITY, CASCADE).
  return engine === 'postgres' ? (
    <TruncateDialog schema={schema.database} table={table.name} onClose={closeAction} />
  ) : (
    <ChangeDialog
      title={`Truncate table ${table.name}`}
      operation={{ action: 'truncateTable', database: schema.database, table: table.name }}
      onClose={closeAction}
      className="max-w-xl"
    />
  );
}
