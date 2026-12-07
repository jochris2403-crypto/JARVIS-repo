import type { PgManagedSchema, PgSchemaList } from '@jarvis/shared';
import { CircleAlert, FolderTree, Lock, PencilLine, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { Tooltip } from '@/components/ui/tooltip';
import { cn, formatBytes, formatCount } from '@/lib/utils';
import { useConnectionStore } from '@/stores/connection-store';
import type { Loadable } from '../cassandra/use-keyspace-objects';
import { CreateSchemaDialog, PgDropDialog, PgNameDialog } from './pg-forms';

const count = (n: number, one: string, many = `${one}s`) =>
  `${formatCount(n)} ${n === 1 ? one : many}`;

function contents(s: PgManagedSchema): string {
  return [
    count(s.tables, 'table'),
    s.views > 0 && count(s.views, 'view'),
    s.materializedViews > 0 && count(s.materializedViews, 'mat. view'),
    s.functions > 0 && count(s.functions, 'function'),
    s.sequences > 0 && count(s.sequences, 'sequence'),
    s.types > 0 && count(s.types, 'type'),
  ]
    .filter(Boolean)
    .join(' · ');
}

type DialogState =
  { kind: 'create' } | { kind: 'rename'; name: string } | { kind: 'drop'; schema: PgManagedSchema };

/**
 * The schemas of the connection's database. Choosing one makes it the active
 * schema; create, rename and drop live here. PostgreSQL's own schemas are listed
 * (on request) but locked.
 */
export function PgSchemasPanel({
  readOnly,
  state,
  reload,
  className,
  startCreating = false,
}: {
  readOnly: boolean;
  className?: string;
  /** Open with the create dialog showing (the top bar's "New …"). */
  startCreating?: boolean;
  state: Loadable<PgSchemaList>;
  reload: () => void;
}) {
  const activeDatabase = useConnectionStore((s) => s.activeDatabase);
  const selectDatabase = useConnectionStore((s) => s.selectDatabase);
  const [filter, setFilter] = useState('');
  const [showSystem, setShowSystem] = useState(false);
  const [dialog, setDialog] = useState<DialogState | null>(
    startCreating && !readOnly ? { kind: 'create' } : null,
  );

  const schemas = useMemo(() => (state.status === 'ready' ? state.data.schemas : []), [state]);
  const visible = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    return schemas.filter(
      (s) => (showSystem || !s.system) && (!needle || s.name.toLowerCase().includes(needle)),
    );
  }, [schemas, filter, showSystem]);
  const systemCount = schemas.filter((s) => s.system).length;
  const close = () => setDialog(null);

  return (
    <section
      aria-label="Schemas"
      className={cn('flex w-80 shrink-0 flex-col border-r border-border bg-surface', className)}
    >
      <div className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-2">
        <h2 className="text-xs font-semibold">Schemas</h2>
        {state.status === 'ready' && (
          <span className="text-2xs text-fg-subtle">{formatCount(schemas.length)}</span>
        )}
        <div className="ml-auto flex items-center gap-1">
          <Tooltip content="Refresh">
            <Button variant="ghost" size="icon-xs" aria-label="Refresh schemas" onClick={reload}>
              <RefreshCw />
            </Button>
          </Tooltip>
          {!readOnly && (
            <Button
              size="xs"
              variant="primary"
              disabled={state.status !== 'ready'}
              onClick={() => setDialog({ kind: 'create' })}
            >
              <Plus /> New schema
            </Button>
          )}
        </div>
      </div>
      <div className="flex shrink-0 flex-col gap-1.5 border-b border-border p-2">
        <Input
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder="Filter schemas"
          aria-label="Filter schemas"
          className="h-7 text-xs"
        />
        {systemCount > 0 && (
          <label className="flex items-center gap-1.5 text-2xs text-fg-muted">
            <Checkbox checked={showSystem} onChange={(e) => setShowSystem(e.target.checked)} />
            Show system schemas ({systemCount})
          </label>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {state.status === 'loading' && (
          <div role="status" className="flex items-center gap-2 p-3 text-xs text-fg-muted">
            <Spinner className="size-3.5" label="Loading schemas" /> Loading schemas…
          </div>
        )}
        {state.status === 'error' && (
          <div className="flex flex-col items-start gap-2 p-3">
            <p role="alert" className="flex gap-1.5 text-xs text-danger">
              <CircleAlert className="mt-px size-3.5 shrink-0" /> {state.message}
            </p>
            <Button size="xs" onClick={reload}>
              <RefreshCw /> Try again
            </Button>
          </div>
        )}
        {state.status === 'ready' && visible.length === 0 && (
          <p className="p-3 text-xs text-fg-muted">No schemas match.</p>
        )}
        <ul aria-label="Schema list" className="divide-y divide-border">
          {visible.map((s) => {
            const active = s.name === activeDatabase;
            return (
              <li
                key={s.name}
                className={cn(
                  'group flex items-start gap-2 px-3 py-2',
                  active && 'bg-accent-muted',
                )}
              >
                <button
                  type="button"
                  onClick={() => void selectDatabase(s.name)}
                  aria-current={active ? 'true' : undefined}
                  aria-label={`Use schema ${s.name}`}
                  className="flex min-w-0 flex-1 flex-col items-start gap-0.5 rounded-sm text-left focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                >
                  <span className="flex max-w-full items-center gap-1.5">
                    <FolderTree
                      className={cn('size-3.5 shrink-0', active ? 'text-accent' : 'text-fg-subtle')}
                    />
                    <span
                      className={cn(
                        'truncate font-mono text-xs',
                        active ? 'font-semibold text-accent' : 'text-fg',
                      )}
                    >
                      {s.name}
                    </span>
                    {s.system && <Badge>System</Badge>}
                  </span>
                  <span className="text-2xs text-fg-muted">{contents(s)}</span>
                  <span className="font-mono text-2xs text-fg-subtle">
                    owner {s.owner}
                    {s.totalBytes !== null && s.totalBytes > 0
                      ? ` · ${formatBytes(s.totalBytes)}`
                      : ''}
                  </span>
                </button>
                {!readOnly && !s.system && (
                  <div className="flex items-center opacity-0 group-focus-within:opacity-100 group-hover:opacity-100">
                    <Tooltip content="Rename schema">
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        aria-label={`Rename schema ${s.name}`}
                        onClick={() => setDialog({ kind: 'rename', name: s.name })}
                      >
                        <PencilLine />
                      </Button>
                    </Tooltip>
                    <Tooltip content="Drop schema">
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        aria-label={`Drop schema ${s.name}`}
                        className="hover:text-danger"
                        onClick={() => setDialog({ kind: 'drop', schema: s })}
                      >
                        <Trash2 />
                      </Button>
                    </Tooltip>
                  </div>
                )}
                {!readOnly && s.system && (
                  <Tooltip content="PostgreSQL's own schemas cannot be changed">
                    <span className="p-1 text-fg-subtle" aria-hidden>
                      <Lock className="size-3" />
                    </span>
                  </Tooltip>
                )}
              </li>
            );
          })}
        </ul>
      </div>
      {state.status === 'ready' && (
        <p className="shrink-0 border-t border-border px-3 py-1.5 text-2xs text-fg-subtle">
          Database <span className="font-mono">{state.data.database}</span> · signed in as{' '}
          <span className="font-mono">{state.data.currentUser}</span>
        </p>
      )}

      {state.status === 'ready' && dialog?.kind === 'create' && (
        <CreateSchemaDialog
          roles={state.data.roles}
          currentUser={state.data.currentUser}
          onClose={close}
          onApplied={(result) => {
            reload();
            void selectDatabase(result.database);
          }}
        />
      )}
      {dialog?.kind === 'rename' && (
        <PgNameDialog
          title={`Rename schema ${dialog.name}`}
          description="Views and foreign keys follow the rename; queries and functions that name the schema do not."
          label="New name"
          initial={dialog.name}
          build={(newName) => ({ action: 'renameSchema', name: dialog.name, newName })}
          onClose={close}
          onApplied={reload}
        />
      )}
      {dialog?.kind === 'drop' && (
        <PgDropDialog
          title={`Drop schema ${dialog.schema.name}`}
          build={(cascade) => ({ action: 'dropSchema', name: dialog.schema.name, cascade })}
          onClose={close}
          onApplied={reload}
        >
          <p className="text-xs text-fg-muted">
            {dialog.schema.name} holds {contents(dialog.schema)}. A schema that is not empty can
            only be dropped with CASCADE, which deletes everything in it.
          </p>
        </PgDropDialog>
      )}
    </section>
  );
}
