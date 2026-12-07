import type { ManagedKeyspace, ManagedKeyspaceList } from '@jarvis/shared';
import { CircleAlert, Database, Lock, Plus, RefreshCw, Settings2, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { Tooltip } from '@/components/ui/tooltip';
import { cn, formatCount } from '@/lib/utils';
import { useConnectionStore } from '@/stores/connection-store';
import { ChangeDialog } from '../change-dialog';
import { replicationLabel } from './cql-helpers';
import { KeyspaceDialog } from './keyspace-dialog';
import type { Loadable } from './use-keyspace-objects';

const count = (n: number, one: string, many = `${one}s`) =>
  `${formatCount(n)} ${n === 1 ? one : many}`;

function contents(k: ManagedKeyspace): string {
  return [
    count(k.tables, 'table'),
    k.views > 0 && count(k.views, 'view'),
    k.types > 0 && count(k.types, 'type'),
    k.functions > 0 && count(k.functions, 'function'),
    k.aggregates > 0 && count(k.aggregates, 'aggregate'),
  ]
    .filter(Boolean)
    .join(' · ');
}

type DialogState =
  | { kind: 'create' }
  | { kind: 'alter'; keyspace: ManagedKeyspace }
  | { kind: 'drop'; name: string };

/**
 * The keyspaces on the cluster, with their replication. Choosing one makes it the
 * active keyspace; create, alter and drop live here.
 */
export function KeyspacesPanel({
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
  state: Loadable<ManagedKeyspaceList>;
  reload: () => void;
}) {
  const activeDatabase = useConnectionStore((s) => s.activeDatabase);
  const selectDatabase = useConnectionStore((s) => s.selectDatabase);
  const [filter, setFilter] = useState('');
  const [showSystem, setShowSystem] = useState(false);
  const [dialog, setDialog] = useState<DialogState | null>(
    startCreating && !readOnly ? { kind: 'create' } : null,
  );

  const keyspaces = useMemo(() => (state.status === 'ready' ? state.data.keyspaces : []), [state]);
  const visible = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    return keyspaces.filter(
      (k) => (showSystem || !k.system) && (!needle || k.name.toLowerCase().includes(needle)),
    );
  }, [keyspaces, filter, showSystem]);
  const systemCount = keyspaces.filter((k) => k.system).length;

  return (
    <section
      aria-label="Keyspaces"
      className={cn('flex w-80 shrink-0 flex-col border-r border-border bg-surface', className)}
    >
      <div className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-2">
        <h2 className="text-xs font-semibold">Keyspaces</h2>
        {state.status === 'ready' && (
          <span className="text-2xs text-fg-subtle">{formatCount(keyspaces.length)}</span>
        )}
        <div className="ml-auto flex items-center gap-1">
          <Tooltip content="Refresh">
            <Button variant="ghost" size="icon-xs" aria-label="Refresh keyspaces" onClick={reload}>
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
              <Plus /> New keyspace
            </Button>
          )}
        </div>
      </div>
      <div className="flex shrink-0 flex-col gap-1.5 border-b border-border p-2">
        <Input
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder="Filter keyspaces"
          aria-label="Filter keyspaces"
          className="h-7 text-xs"
        />
        {systemCount > 0 && (
          <label className="flex items-center gap-1.5 text-2xs text-fg-muted">
            <Checkbox checked={showSystem} onChange={(e) => setShowSystem(e.target.checked)} />
            Show system keyspaces ({systemCount})
          </label>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {state.status === 'loading' && (
          <div role="status" className="flex items-center gap-2 p-3 text-xs text-fg-muted">
            <Spinner className="size-3.5" label="Loading keyspaces" /> Loading keyspaces…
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
          <p className="p-3 text-xs text-fg-muted">No keyspaces match.</p>
        )}
        <ul aria-label="Keyspace list" className="divide-y divide-border">
          {visible.map((k) => {
            const active = k.name === activeDatabase;
            return (
              <li
                key={k.name}
                className={cn(
                  'group flex items-start gap-2 px-3 py-2',
                  active && 'bg-accent-muted',
                )}
              >
                <button
                  type="button"
                  onClick={() => void selectDatabase(k.name)}
                  aria-current={active ? 'true' : undefined}
                  aria-label={`Use keyspace ${k.name}`}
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
                      {k.name}
                    </span>
                    {k.system && <Badge>System</Badge>}
                    {!k.durableWrites && <Badge tone="warning">No durable writes</Badge>}
                  </span>
                  <span className="text-2xs text-fg-muted">{contents(k)}</span>
                  <span className="font-mono text-2xs text-fg-subtle">{replicationLabel(k)}</span>
                </button>
                {!readOnly && !k.system && (
                  <div className="flex items-center opacity-0 group-focus-within:opacity-100 group-hover:opacity-100">
                    <Tooltip content="Alter keyspace">
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        aria-label={`Alter keyspace ${k.name}`}
                        onClick={() => setDialog({ kind: 'alter', keyspace: k })}
                      >
                        <Settings2 />
                      </Button>
                    </Tooltip>
                    <Tooltip content="Drop keyspace">
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        aria-label={`Drop keyspace ${k.name}`}
                        className="hover:text-danger"
                        onClick={() => setDialog({ kind: 'drop', name: k.name })}
                      >
                        <Trash2 />
                      </Button>
                    </Tooltip>
                  </div>
                )}
                {!readOnly && k.system && (
                  <Tooltip content="Cassandra's own keyspaces cannot be changed">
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
          {state.data.cluster.dataCenters
            .map((d) => `${d.name}: ${d.nodes} node${d.nodes === 1 ? '' : 's'}`)
            .join(' · ') || 'No data centres reported'}
          {state.data.cluster.releaseVersion
            ? ` · Cassandra ${state.data.cluster.releaseVersion}`
            : ''}
        </p>
      )}

      {state.status === 'ready' && dialog?.kind === 'create' && (
        <KeyspaceDialog
          cluster={state.data.cluster}
          onClose={() => setDialog(null)}
          onApplied={(result) => {
            reload();
            void selectDatabase(result.database);
          }}
        />
      )}
      {state.status === 'ready' && dialog?.kind === 'alter' && (
        <KeyspaceDialog
          cluster={state.data.cluster}
          keyspace={dialog.keyspace}
          onClose={() => setDialog(null)}
          onApplied={reload}
        />
      )}
      {dialog?.kind === 'drop' && (
        <ChangeDialog
          title={`Drop keyspace ${dialog.name}`}
          operation={{ action: 'dropKeyspace', name: dialog.name }}
          onClose={() => setDialog(null)}
          onApplied={reload}
          className="max-w-xl"
        />
      )}
    </section>
  );
}
