import type { RedisDatabases } from '@jarvis/shared';
import { ChevronDown, Database, DatabaseZap, Lock, Pencil, Plus } from 'lucide-react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { fetchRedisDatabases } from '@/api/homer';
import { ComboboxList, type ComboboxItem } from '@/components/ui/combobox-list';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';
import { RedisConnectionDialog } from './connection-dialog';
import { selectActiveConnection, selectDb, useHomerStore } from './homer-store';

const triggerClass =
  'flex h-7 max-w-56 items-center gap-2 rounded-md border border-border px-2.5 text-xs transition-colors hover:border-border-strong hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none data-[state=open]:bg-surface-hover';

/** Top-bar context for H.O.M.E.R.: the Redis connection and the logical database. */
export function HomerContext() {
  const loaded = useHomerStore((s) => s.loaded);
  const load = useHomerStore((s) => s.load);
  useEffect(() => {
    if (!loaded) void load();
  }, [loaded, load]);
  return (
    <div className="flex shrink-0 items-center gap-1.5">
      <ConnectionPicker />
      <DatabasePicker />
      <RedisConnectionDialog />
    </div>
  );
}

function ConnectionPicker() {
  const connections = useHomerStore((s) => s.connections);
  const active = useHomerStore(selectActiveConnection);
  const select = useHomerStore((s) => s.select);
  const openDialog = useHomerStore((s) => s.openDialog);
  const [open, setOpen] = useState(false);

  const items = useMemo<ComboboxItem[]>(
    () =>
      connections.map((c) => ({
        value: c.id,
        label: c.name,
        keywords: `${c.host}:${c.port}`,
        group: 'Redis connections',
        render: (
          <span className="flex min-w-0 flex-col">
            <span className="truncate">{c.name}</span>
            <span className="truncate font-mono text-2xs font-normal text-fg-subtle">
              {c.host}:{c.port}
            </span>
          </span>
        ),
      })),
    [connections],
  );

  const act = (fn: () => void) => () => {
    setOpen(false);
    fn();
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        className={triggerClass}
        aria-label={active ? `Redis connection: ${active.name}` : 'No Redis connection'}
      >
        <DatabaseZap
          className={cn('size-3.5 shrink-0', active ? 'text-accent' : 'text-fg-muted')}
        />
        <span className={cn('truncate', active ? 'font-medium text-fg' : 'text-fg-muted')}>
          {active?.name ?? 'No Redis connection'}
        </span>
        {active?.readOnly && (
          <Lock aria-label="Read-only" className="size-3 shrink-0 text-warning" />
        )}
        <ChevronDown className="size-3 shrink-0 text-fg-subtle" />
      </PopoverTrigger>
      <PopoverContent align="start" sideOffset={6} className="w-72 overflow-hidden">
        {connections.length > 0 && (
          <ComboboxList
            items={items}
            value={active?.id}
            label="Redis connections"
            searchPlaceholder="Search connections…"
            onSelect={(id) => {
              setOpen(false);
              select(id);
            }}
          />
        )}
        <div
          className={cn('flex flex-col p-1', connections.length > 0 && 'border-t border-border')}
        >
          <Action onClick={act(() => openDialog({ mode: 'create' }))}>
            <Plus /> New Redis connection…
          </Action>
          {active && (
            <Action onClick={act(() => openDialog({ mode: 'edit', id: active.id }))}>
              <Pencil /> Edit {active.name}…
            </Action>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}

function DatabasePicker() {
  const active = useHomerStore(selectActiveConnection);
  const db = useHomerStore(selectDb);
  const setDb = useHomerStore((s) => s.setDb);
  const version = useHomerStore((s) => s.version);
  const [open, setOpen] = useState(false);
  const [info, setInfo] = useState<{ id: string; data: RedisDatabases } | null>(null);
  const activeId = active?.id;

  useEffect(() => {
    if (!activeId) return;
    let live = true;
    fetchRedisDatabases(activeId).then(
      (data) => live && setInfo({ id: activeId, data }),
      () => live && setInfo({ id: activeId, data: { count: 16, databases: [] } }),
    );
    return () => {
      live = false;
    };
    // Reload when the picker opens so key counts are fresh.
  }, [activeId, open, version]);

  const databases = info && info.id === activeId ? info.data : null;
  const items = useMemo<ComboboxItem[]>(() => {
    const count = Math.max(databases?.count ?? 16, db + 1);
    const keys = new Map(databases?.databases.map((d) => [d.index, d.keys]));
    return Array.from({ length: count }, (_, index) => {
      const n = keys.get(index);
      return {
        value: String(index),
        label: `db${index}`,
        className: cn('font-mono', n === undefined && 'text-fg-muted'),
        render: (
          <span className="flex w-full items-center gap-2 pr-5">
            <span>db{index}</span>
            <span className="ml-auto text-2xs text-fg-subtle">
              {n === undefined ? 'empty' : `${n.toLocaleString()} keys`}
            </span>
          </span>
        ),
      };
    });
  }, [databases, db]);

  if (!active) return null;
  const n = databases?.databases.find((d) => d.index === db)?.keys;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger className={triggerClass} aria-label={`Redis database: db${db}`}>
        <Database className="size-3.5 shrink-0 text-fg-muted" />
        <span className="font-mono text-fg">db{db}</span>
        {n !== undefined && <span className="text-2xs text-fg-subtle">{n.toLocaleString()}</span>}
        <ChevronDown className="size-3 shrink-0 text-fg-subtle" />
      </PopoverTrigger>
      <PopoverContent align="start" sideOffset={6} className="w-56 overflow-hidden">
        <ComboboxList
          items={items}
          value={String(db)}
          label="Databases"
          searchPlaceholder="Database number…"
          onSelect={(v) => {
            setOpen(false);
            setDb(Number(v));
          }}
        />
      </PopoverContent>
    </Popover>
  );
}

function Action({ onClick, children }: { onClick: () => void; children: ReactNode }) {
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
