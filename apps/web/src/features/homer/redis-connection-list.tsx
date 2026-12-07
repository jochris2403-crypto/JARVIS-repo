import type { RedisConnection } from '@jarvis/shared';
import { DatabaseZap, Ellipsis, Lock, Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { MODULE_HOME, moduleOfPath } from '@/app/modules';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { EmptyState } from '@/components/ui/empty-state';
import { Spinner } from '@/components/ui/spinner';
import { Tooltip } from '@/components/ui/tooltip';
import { errorMessage } from '@/lib/errors';
import { notify } from '@/lib/notify';
import { cn } from '@/lib/utils';
import { useHomerStore } from './homer-store';
import { names } from '@/lib/names';

/** Sidebar header action: add a Redis connection. */
export function AddRedisConnectionButton() {
  const openDialog = useHomerStore((s) => s.openDialog);
  return (
    <Tooltip content="New Redis connection" side="right">
      <Button
        variant="ghost"
        size="icon-xs"
        aria-label="New Redis connection"
        onClick={() => openDialog({ mode: 'create' })}
      >
        <Plus />
      </Button>
    </Tooltip>
  );
}

/** Sidebar list of saved Redis connections. */
export function RedisConnectionList() {
  const connections = useHomerStore((s) => s.connections);
  const loaded = useHomerStore((s) => s.loaded);
  const loadError = useHomerStore((s) => s.loadError);
  const activeId = useHomerStore((s) => s.activeId);
  const load = useHomerStore((s) => s.load);
  const select = useHomerStore((s) => s.select);
  const openDialog = useHomerStore((s) => s.openDialog);
  const remove = useHomerStore((s) => s.remove);
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [removing, setRemoving] = useState<RedisConnection | null>(null);

  if (!loaded) {
    return (
      <div className="flex items-center gap-2 px-3 py-3 text-xs text-fg-subtle">
        <Spinner className="size-3.5" label="Loading connections" /> Loading connections…
      </div>
    );
  }
  if (loadError) {
    return (
      <div className="flex flex-col items-start gap-2 px-3 py-2.5">
        <p className="text-xs text-danger">Could not load connections. {loadError}</p>
        <Button size="xs" onClick={() => void load()}>
          <RefreshCw /> Retry
        </Button>
      </div>
    );
  }
  if (connections.length === 0) {
    return (
      <EmptyState
        size="sm"
        icon={DatabaseZap}
        title="No Redis connections"
        description="Add a Redis server to browse keys and run commands."
        actions={
          <Button size="xs" variant="primary" onClick={() => openDialog({ mode: 'create' })}>
            <Plus /> Add connection
          </Button>
        }
      />
    );
  }

  const open = (c: RedisConnection) => {
    select(c.id);
    if (moduleOfPath(pathname) !== 'homer') void navigate(MODULE_HOME.homer);
  };

  return (
    <>
      <ul className="flex flex-col gap-px px-0.5" aria-label="Redis connections">
        {connections.map((c) => {
          const active = c.id === activeId;
          return (
            <li key={c.id} className="group relative">
              <button
                type="button"
                onClick={() => open(c)}
                aria-current={active ? 'true' : undefined}
                className={cn(
                  'flex w-full items-center gap-2 rounded-md py-1 pr-7 pl-2 text-left text-xs transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
                  active
                    ? 'bg-surface-active text-fg'
                    : 'text-fg-muted hover:bg-surface-hover hover:text-fg',
                )}
              >
                <DatabaseZap className={cn('size-3.5 shrink-0', active && 'text-accent')} />
                <span className="flex min-w-0 flex-col">
                  <span className="flex items-center gap-1 truncate font-medium">
                    {c.name}
                    {c.readOnly && (
                      <Lock aria-label="Read-only" className="size-3 shrink-0 text-warning" />
                    )}
                  </span>
                  <span className="truncate font-mono text-2xs text-fg-subtle">
                    {c.tls ? 'rediss' : 'redis'}://{c.host}:{c.port}
                  </span>
                </span>
              </button>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label={`Actions for ${c.name}`}
                    className="absolute top-1/2 right-0.5 -translate-y-1/2 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100"
                  >
                    <Ellipsis />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start" side="right">
                  <DropdownMenuItem onSelect={() => openDialog({ mode: 'edit', id: c.id })}>
                    <Pencil /> Edit
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem className="text-danger" onSelect={() => setRemoving(c)}>
                    <Trash2 /> Delete
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </li>
          );
        })}
      </ul>
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(o) => !o && setRemoving(null)}
        title={`Delete ${removing?.name ?? ''}?`}
        description={`${names().actor('homer')} forgets this connection and its saved password. Nothing on the Redis server changes.`}
        confirmLabel="Delete connection"
        destructive
        onConfirm={async () => {
          if (!removing) return;
          try {
            await remove(removing.id);
          } catch (err) {
            notify('error', 'Could not delete', { description: errorMessage(err) });
          }
        }}
      />
    </>
  );
}
