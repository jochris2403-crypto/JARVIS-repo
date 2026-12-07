import { getEngine } from '@jarvis/shared';
import { ChevronDown, Database, DatabaseZap, Lock, Plus, RefreshCw, Unplug } from 'lucide-react';
import { useActiveEngine } from '@/hooks/use-module-nav';
import { EngineMark } from './engine-mark';
import { ManageDatabasesDialog } from './manage-databases-dialog';
import { useMemo, useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { ComboboxList, type ComboboxItem } from '@/components/ui/combobox-list';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Spinner } from '@/components/ui/spinner';
import { StatusDot } from '@/components/ui/status-dot';
import { Tooltip } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import { selectActiveProfile, useConnectionStore } from '@/stores/connection-store';

const triggerClass =
  'flex h-7 max-w-52 items-center gap-2 rounded-md border border-border px-2.5 text-xs transition-colors hover:border-border-strong hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none data-[state=open]:bg-surface-hover';

/** Top-bar control showing the active connection; switches, opens and closes connections. */
export function ConnectionSwitcher() {
  const profiles = useConnectionStore((s) => s.profiles);
  const active = useConnectionStore(selectActiveProfile);
  const connect = useConnectionStore((s) => s.connect);
  const activate = useConnectionStore((s) => s.activate);
  const disconnect = useConnectionStore((s) => s.disconnect);
  const openDialog = useConnectionStore((s) => s.openDialog);
  const [open, setOpen] = useState(false);

  const items = useMemo<ComboboxItem[]>(
    () =>
      profiles.map((profile) => ({
        value: profile.id,
        label: profile.name,
        keywords: `${profile.host}:${profile.port}`,
        group: 'Connections',
        className: 'pr-2',
        render: (
          <>
            <StatusDot tone={profile.connected ? 'online' : 'idle'} />
            <EngineMark engine={profile.engine} />
            <span className="flex min-w-0 flex-col">
              <span className="truncate">{profile.name}</span>
              <span className="truncate font-mono text-2xs font-normal text-fg-subtle">
                {profile.host}:{profile.port}
              </span>
            </span>
            {profile.id === active?.id && (
              <span className="ml-auto pr-5 text-2xs text-accent">Active</span>
            )}
          </>
        ),
      })),
    [profiles, active?.id],
  );

  const act = (fn: () => void) => () => {
    setOpen(false);
    fn();
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        className={triggerClass}
        aria-label={active ? `Active connection: ${active.name}` : 'No connection'}
      >
        <StatusDot tone={active ? 'online' : 'idle'} />
        <span className={cn('truncate', active ? 'font-medium text-fg' : 'text-fg-muted')}>
          {active?.name ?? 'No connection'}
        </span>
        {active?.readOnly && (
          <Lock aria-label="Read-only" className="size-3 shrink-0 text-warning" />
        )}
        <ChevronDown className="size-3 shrink-0 text-fg-subtle" />
      </PopoverTrigger>
      <PopoverContent align="start" sideOffset={6} className="w-72 overflow-hidden">
        {profiles.length > 0 && (
          <ComboboxList
            items={items}
            value={active?.id}
            label="Connections"
            searchPlaceholder="Search connections…"
            onSelect={(id) => {
              setOpen(false);
              const profile = profiles.find((p) => p.id === id);
              if (!profile || profile.id === active?.id) return;
              void (profile.connected ? activate(profile.id) : connect(profile.id));
            }}
          />
        )}
        <div className={cn('flex flex-col p-1', profiles.length > 0 && 'border-t border-border')}>
          <SwitcherAction onClick={act(() => openDialog({ mode: 'create' }))}>
            <Plus /> New connection…
          </SwitcherAction>
          {active && (
            <SwitcherAction onClick={act(() => void disconnect(active.id))}>
              <Unplug /> Disconnect from {active.name}
            </SwitcherAction>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}

function SwitcherAction({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex h-7 items-center gap-2 rounded-md px-2 text-left text-xs outline-none hover:bg-surface-hover focus-visible:bg-surface-hover [&_svg]:size-3.5 [&_svg]:shrink-0 [&_svg]:text-fg-muted"
    >
      <span className="flex min-w-0 items-center gap-2 truncate">{children}</span>
    </button>
  );
}

/**
 * Database (PostgreSQL schema, Cassandra keyspace) picker for the active connection,
 * with create, rename and drop behind "Manage…", plus a schema refresh control.
 */
export function DatabaseSwitcher({ className }: { className?: string }) {
  const hasActive = useConnectionStore((s) => s.activeId !== null);
  const databases = useConnectionStore((s) => s.databases);
  const databasesStatus = useConnectionStore((s) => s.databasesStatus);
  const activeDatabase = useConnectionStore((s) => s.activeDatabase);
  const schemaLoading = useConnectionStore((s) => s.schemaStatus === 'loading');
  const selectDatabase = useConnectionStore((s) => s.selectDatabase);
  const engine = getEngine(useActiveEngine());
  const noun = engine.databaseNoun;
  const nouns = engine.databaseNounPlural;
  const Nouns = nouns[0]!.toUpperCase() + nouns.slice(1);
  const refreshSchema = useConnectionStore((s) => s.refreshSchema);
  const readOnly = useConnectionStore(selectActiveProfile)?.readOnly ?? false;
  const [open, setOpen] = useState(false);
  // Which way the manage dialog opened: on the list, or creating straight away.
  const [managing, setManaging] = useState<'list' | 'create' | null>(null);
  const manage = (how: 'list' | 'create') => {
    setOpen(false);
    setManaging(how);
  };

  // User databases first, then system ones, each under a heading.
  const items = useMemo<ComboboxItem[]>(
    () =>
      [...databases.filter((d) => !d.system), ...databases.filter((d) => d.system)].map((db) => ({
        value: db.name,
        label: db.name,
        group: db.system ? 'System' : Nouns,
        className: cn('font-mono', db.system && 'text-fg-muted'),
      })),
    [databases, Nouns],
  );

  if (!hasActive) {
    return (
      <span
        className={cn(
          'hidden h-7 items-center gap-1.5 px-1 text-xs text-fg-subtle md:flex',
          className,
        )}
      >
        <Database className="size-3.5" /> No {noun}
      </span>
    );
  }

  const loading = databasesStatus === 'loading';

  return (
    <div className={cn('flex items-center gap-0.5', className)}>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger
          className={triggerClass}
          aria-label={activeDatabase ? `Active ${noun}: ${activeDatabase}` : `Select a ${noun}`}
          disabled={loading}
        >
          {loading ? (
            <Spinner className="size-3.5" label={`Loading ${nouns}`} />
          ) : (
            <Database className="size-3.5 shrink-0 text-fg-muted" />
          )}
          <span className={cn('truncate font-mono', activeDatabase ? 'text-fg' : 'text-fg-muted')}>
            {activeDatabase ?? (loading ? 'Loading…' : `Select ${noun}`)}
          </span>
          <ChevronDown className="size-3 shrink-0 text-fg-subtle" />
        </PopoverTrigger>
        <PopoverContent align="start" sideOffset={6} className="w-64 overflow-hidden">
          {databases.length === 0 ? (
            <p className="px-2 py-3 text-center text-xs text-fg-muted">
              {databasesStatus === 'error'
                ? `Could not list ${nouns}.`
                : `This account cannot see any ${nouns}.`}
            </p>
          ) : (
            <ComboboxList
              items={items}
              value={activeDatabase ?? undefined}
              label={Nouns}
              searchPlaceholder={`Search ${nouns}…`}
              onSelect={(name) => {
                setOpen(false);
                if (name !== activeDatabase) void selectDatabase(name);
              }}
            />
          )}
          <div className="flex flex-col border-t border-border p-1">
            {!readOnly && engine.ddlTools && (
              <SwitcherAction onClick={() => manage('create')}>
                <Plus /> New {noun}…
              </SwitcherAction>
            )}
            {engine.ddlTools && (
              <SwitcherAction onClick={() => manage('list')}>
                <DatabaseZap /> Manage {nouns}…
              </SwitcherAction>
            )}
          </div>
        </PopoverContent>
      </Popover>
      {managing && (
        <ManageDatabasesDialog
          open
          startCreating={managing === 'create'}
          onOpenChange={(next) => !next && setManaging(null)}
        />
      )}
      <Tooltip content={activeDatabase ? 'Reload schema from the server' : `Reload ${noun} list`}>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Refresh schema"
          disabled={schemaLoading || loading}
          onClick={() => void refreshSchema()}
        >
          <RefreshCw
            className={cn(schemaLoading && 'animate-[jarvis-spin_0.8s_linear_infinite]')}
          />
        </Button>
      </Tooltip>
    </div>
  );
}
