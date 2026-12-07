import type { ManagedDatabase } from '@jarvis/shared';
import { CircleAlert, Database, Lock, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { listManagedDatabases } from '@/api/manage';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { Tooltip } from '@/components/ui/tooltip';
import { cn, formatBytes, formatCount } from '@/lib/utils';
import { useConnectionStore } from '@/stores/connection-store';
import { ChangeDialog } from './change-dialog';
import { describeError } from './describe-error';
import { CreateDatabaseDialog } from './forms';

type State =
  | { status: 'loading' }
  | { status: 'ready'; databases: ManagedDatabase[] }
  | { status: 'error'; message: string };

function sizeOf(d: ManagedDatabase): number | null {
  if (d.dataBytes === null && d.indexBytes === null) return null;
  return (d.dataBytes ?? 0) + (d.indexBytes ?? 0);
}

function contents(d: ManagedDatabase): string {
  const parts = [
    `${formatCount(d.tables)} ${d.tables === 1 ? 'table' : 'tables'}`,
    d.views > 0 && `${formatCount(d.views)} ${d.views === 1 ? 'view' : 'views'}`,
    d.routines > 0 && `${formatCount(d.routines)} ${d.routines === 1 ? 'routine' : 'routines'}`,
    d.triggers > 0 && `${formatCount(d.triggers)} ${d.triggers === 1 ? 'trigger' : 'triggers'}`,
  ];
  return parts.filter(Boolean).join(' · ');
}

/**
 * The databases on the connection, with what information_schema reports about
 * them. Choosing one makes it the active database; create and drop live here.
 */
export function DatabasesPanel({
  readOnly,
  className,
  startCreating = false,
}: {
  readOnly: boolean;
  className?: string;
  /** Open with the create dialog showing (the top bar's "New database…"). */
  startCreating?: boolean;
}) {
  const connectionId = useConnectionStore((s) => s.activeId);
  const activeDatabase = useConnectionStore((s) => s.activeDatabase);
  // The store's list changes after creates/drops (here or in typed SQL): re-read stats then.
  const storeDatabases = useConnectionStore((s) => s.databases);
  const selectDatabase = useConnectionStore((s) => s.selectDatabase);
  // Object changes reload the schema; re-read counts and sizes then too.
  const schemaLoadedAt = useConnectionStore((s) => s.schema?.loadedAt ?? null);
  const [state, setState] = useState<State>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [filter, setFilter] = useState('');
  const [showSystem, setShowSystem] = useState(false);
  const [dialog, setDialog] = useState<{ kind: 'create' } | { kind: 'drop'; name: string } | null>(
    startCreating && !readOnly ? { kind: 'create' } : null,
  );

  const reload = useCallback(() => setAttempt((n) => n + 1), []);

  useEffect(() => {
    if (!connectionId) return;
    const controller = new AbortController();
    listManagedDatabases(connectionId, controller.signal).then(
      (databases) => setState({ status: 'ready', databases }),
      (error: unknown) => {
        if (!controller.signal.aborted)
          setState({ status: 'error', message: describeError(error) });
      },
    );
    return () => controller.abort();
  }, [connectionId, storeDatabases, schemaLoadedAt, attempt]);

  const visible = useMemo(() => {
    if (state.status !== 'ready') return [];
    const needle = filter.trim().toLowerCase();
    return state.databases.filter(
      (d) => (showSystem || !d.system) && (!needle || d.name.toLowerCase().includes(needle)),
    );
  }, [state, filter, showSystem]);
  const systemCount = state.status === 'ready' ? state.databases.filter((d) => d.system).length : 0;

  return (
    <section
      aria-label="Databases"
      className={cn('flex w-80 shrink-0 flex-col border-r border-border bg-surface', className)}
    >
      <div className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-2">
        <h2 className="text-xs font-semibold">Databases</h2>
        {state.status === 'ready' && (
          <span className="text-2xs text-fg-subtle">{formatCount(state.databases.length)}</span>
        )}
        <div className="ml-auto flex items-center gap-1">
          <Tooltip content="Refresh">
            <Button variant="ghost" size="icon-xs" aria-label="Refresh databases" onClick={reload}>
              <RefreshCw />
            </Button>
          </Tooltip>
          {!readOnly && (
            <Button size="xs" variant="primary" onClick={() => setDialog({ kind: 'create' })}>
              <Plus /> New
            </Button>
          )}
        </div>
      </div>
      <div className="flex shrink-0 flex-col gap-1.5 border-b border-border p-2">
        <Input
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder="Filter databases"
          aria-label="Filter databases"
          className="h-7 text-xs"
        />
        {systemCount > 0 && (
          <label className="flex items-center gap-1.5 text-2xs text-fg-muted">
            <Checkbox checked={showSystem} onChange={(e) => setShowSystem(e.target.checked)} />
            Show system databases ({systemCount})
          </label>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {state.status === 'loading' && (
          <div role="status" className="flex items-center gap-2 p-3 text-xs text-fg-muted">
            <Spinner className="size-3.5" label="Loading databases" /> Loading databases…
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
          <p className="p-3 text-xs text-fg-muted">No databases match.</p>
        )}
        <ul aria-label="Database list" className="divide-y divide-border">
          {visible.map((d) => {
            const active = d.name === activeDatabase;
            const size = sizeOf(d);
            const droppable = !readOnly && !d.system && !d.connectionDefault;
            return (
              <li
                key={d.name}
                className={cn(
                  'group flex items-start gap-2 px-3 py-2',
                  active && 'bg-accent-muted',
                )}
              >
                <button
                  type="button"
                  onClick={() => void selectDatabase(d.name)}
                  aria-current={active ? 'true' : undefined}
                  aria-label={`Use database ${d.name}`}
                  className="flex min-w-0 flex-1 flex-col items-start gap-0.5 rounded-sm text-left focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                >
                  <span className="flex max-w-full items-center gap-1.5">
                    <Database
                      className={cn('size-3.5 shrink-0', active ? 'text-accent' : 'text-fg-subtle')}
                    />
                    <span
                      className={cn(
                        'truncate font-mono text-xs',
                        active ? 'font-semibold text-accent' : 'text-fg',
                      )}
                    >
                      {d.name}
                    </span>
                    {d.system && <Badge>System</Badge>}
                    {d.connectionDefault && (
                      <Badge tone="accent" title="The connection's default database">
                        Default
                      </Badge>
                    )}
                  </span>
                  <span className="text-2xs text-fg-muted">
                    {contents(d)}
                    {size !== null && size > 0 && ` · ${formatBytes(size)}`}
                  </span>
                  {d.collation && (
                    <span className="font-mono text-2xs text-fg-subtle">{d.collation}</span>
                  )}
                </button>
                {droppable ? (
                  <Tooltip content="Drop database">
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      aria-label={`Drop database ${d.name}`}
                      className="opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 hover:text-danger"
                      onClick={() => setDialog({ kind: 'drop', name: d.name })}
                    >
                      <Trash2 />
                    </Button>
                  </Tooltip>
                ) : (
                  !readOnly &&
                  (d.system || d.connectionDefault) && (
                    <Tooltip
                      content={
                        d.system
                          ? 'MySQL system databases cannot be dropped'
                          : "The connection's default database cannot be dropped from S.T.A.R.K."
                      }
                    >
                      <span className="p-1 text-fg-subtle" aria-hidden>
                        <Lock className="size-3" />
                      </span>
                    </Tooltip>
                  )
                )}
              </li>
            );
          })}
        </ul>
      </div>
      <p className="shrink-0 border-t border-border px-3 py-1.5 text-2xs text-fg-subtle">
        Sizes come from MySQL's table statistics and can lag behind recent changes.
      </p>

      {dialog?.kind === 'create' && (
        <CreateDatabaseDialog onClose={() => setDialog(null)} onApplied={reload} />
      )}
      {dialog?.kind === 'drop' && (
        <ChangeDialog
          title={`Drop database ${dialog.name}`}
          operation={{ action: 'dropDatabase', name: dialog.name }}
          onClose={() => setDialog(null)}
          onApplied={reload}
          className="max-w-xl"
        />
      )}
    </section>
  );
}
