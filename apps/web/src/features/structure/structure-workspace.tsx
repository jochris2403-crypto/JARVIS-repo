import type { DatabaseSchema } from '@jarvis/shared';
import { CircleAlert, Eye, Lock, Plus, Search, Table2 } from 'lucide-react';
import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { WORKSPACE_ICONS } from '@/app/workspace-icons';
import { schemaObjectPath } from '@/app/paths';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Select } from '@/components/ui/select';
import { formatCount } from '@/lib/utils';
import { selectActiveProfile, useConnectionStore } from '@/stores/connection-store';
import { CreateTableDialog } from './create-table-dialog';
import {
  parseStructureAction,
  STRUCTURE_ACTION_PARAM,
  STRUCTURE_TABLE_PARAM,
  structurePath,
} from './paths';
import { DropTableDialog, RenameTableDialog } from './structure-dialogs';
import { TableStructure } from './table-structure';

/**
 * The Table Structure workspace (PROMPT.md §11). The table and any open table-level
 * dialog live in the URL: `?table=<name>`, `&action=rename|drop`, `?action=create`.
 */
export function StructureWorkspace({ schema }: { schema: DatabaseSchema }) {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const readOnly = useConnectionStore(selectActiveProfile)?.readOnly ?? false;
  const tableName = params.get(STRUCTURE_TABLE_PARAM);
  const action = parseStructureAction(params.get(STRUCTURE_ACTION_PARAM));
  const found = tableName
    ? (schema.tables.find((t) => t.name === tableName) ??
      schema.tables.find((t) => t.name.toLowerCase() === tableName.toLowerCase()))
    : undefined;
  const table = found?.type === 'table' ? found : undefined;
  const Icon = WORKSPACE_ICONS.structure;
  const closeAction = () => void navigate(structurePath(table?.name ?? null), { replace: true });

  return (
    <div className="flex h-full flex-col bg-bg">
      <header className="flex h-11 shrink-0 items-center gap-2 border-b border-border bg-surface px-3">
        <Icon className="size-4 text-accent" />
        <h1 className="text-sm font-semibold">Table Structure</h1>
        <Badge tone="accent" className="font-mono">
          {schema.database}
        </Badge>
        {readOnly && (
          <Badge tone="warning">
            <Lock className="size-2.5" /> Read-only
          </Badge>
        )}
        <Select
          aria-label="Table"
          className="ml-2 w-56"
          value={table?.name ?? ''}
          onChange={(e) => void navigate(structurePath(e.target.value || null))}
        >
          <option value="">Choose a table…</option>
          {schema.tables
            .filter((t) => t.type === 'table')
            .map((t) => (
              <option key={t.name} value={t.name}>
                {t.name}
              </option>
            ))}
        </Select>
        <Button
          size="sm"
          className="ml-auto"
          disabled={readOnly}
          title={readOnly ? 'This connection is read-only' : undefined}
          onClick={() => void navigate(structurePath(table?.name ?? null, 'create'))}
        >
          <Plus /> New table
        </Button>
      </header>

      {table ? (
        // Keyed: another table starts with fresh tabs and dialogs.
        <TableStructure key={`${schema.database}:${table.name}`} schema={schema} table={table} />
      ) : found ? (
        <Centered>
          <EmptyState
            icon={Eye}
            title={`${found.name} is a view`}
            description="Views have no structure of their own to change. Their definition is in the Schema Explorer."
            actions={
              <Button
                onClick={() =>
                  void navigate(schemaObjectPath({ kind: 'view', name: found.name }, 'definition'))
                }
              >
                Open in Schema Explorer
              </Button>
            }
          />
        </Centered>
      ) : tableName ? (
        <Centered>
          <EmptyState
            icon={CircleAlert}
            title="Table not found"
            description={
              <>
                <span className="font-mono text-fg">{tableName}</span> is not in{' '}
                <span className="font-mono text-fg">{schema.database}</span>.
              </>
            }
          />
        </Centered>
      ) : (
        <TablePicker schema={schema} />
      )}

      {action === 'create' && !readOnly && (
        <CreateTableDialog
          onClose={closeAction}
          onApplied={(result) => void navigate(structurePath(result.table), { replace: true })}
        />
      )}
      {action === 'rename' && table && !readOnly && (
        <RenameTableDialog
          table={table}
          onClose={closeAction}
          onApplied={(result) => void navigate(structurePath(result.table), { replace: true })}
        />
      )}
      {action === 'drop' && table && !readOnly && (
        <DropTableDialog
          table={table}
          onClose={closeAction}
          onApplied={() => void navigate(structurePath(null), { replace: true })}
        />
      )}
    </div>
  );
}

function Centered({ children }: { children: React.ReactNode }) {
  return <div className="flex flex-1 items-center justify-center">{children}</div>;
}

function TablePicker({ schema }: { schema: DatabaseSchema }) {
  const navigate = useNavigate();
  const [filter, setFilter] = useState('');
  const tables = schema.tables.filter((t) => t.type === 'table');
  const shown = tables.filter((t) => t.name.toLowerCase().includes(filter.trim().toLowerCase()));
  if (tables.length === 0) {
    return (
      <Centered>
        <EmptyState
          icon={Table2}
          title="No tables"
          description={`${schema.database} has no tables yet. Create one with “New table”.`}
        />
      </Centered>
    );
  }
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-3 overflow-y-auto px-6 py-6">
      <div>
        <h2 className="text-sm font-semibold">Choose a table</h2>
        <p className="text-xs text-fg-muted">
          See and change its columns, indexes, keys and constraints. Every change shows the SQL
          first and asks for confirmation.
        </p>
      </div>
      <div className="relative">
        <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-fg-subtle" />
        <input
          type="search"
          aria-label="Find a table"
          placeholder="Find a table"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          className="h-8 w-full rounded-md border border-border-strong bg-surface-raised pr-3 pl-8 text-sm placeholder:text-fg-subtle focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        />
      </div>
      <ul
        aria-label="Tables"
        className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-surface"
      >
        {shown.map((t) => (
          <li key={t.name}>
            <button
              type="button"
              onClick={() => void navigate(structurePath(t.name))}
              className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs hover:bg-surface-hover focus-visible:bg-surface-hover focus-visible:outline-none"
            >
              <Table2 className="size-3.5 text-fg-subtle" />
              <span className="font-mono text-fg">{t.name}</span>
              <span className="ml-auto font-mono text-fg-subtle tabular-nums">
                {t.columns.length} columns · {t.indexes.length} indexes · {t.foreignKeys.length} FKs
                {t.rowEstimate === null ? '' : ` · ≈ ${formatCount(t.rowEstimate)} rows`}
              </span>
            </button>
          </li>
        ))}
        {shown.length === 0 && (
          <li className="px-3 py-4 text-xs text-fg-muted">No table matches “{filter}”.</li>
        )}
      </ul>
    </div>
  );
}
