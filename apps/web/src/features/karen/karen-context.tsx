import { GLOBALS_ENVIRONMENT_ID } from '@jarvis/shared';
import { ChevronDown, Layers, Settings2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router';
import { karenViewPath } from '@/app/modules';
import { ComboboxList, type ComboboxItem } from '@/components/ui/combobox-list';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';
import { useKarenStore } from './karen-store';

const NONE = '__none__';
const triggerClass =
  'flex h-7 max-w-56 items-center gap-2 rounded-md border border-border px-2.5 text-xs transition-colors hover:border-border-strong hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none data-[state=open]:bg-surface-hover';

/** Top-bar context for K.A.R.E.N.: the active environment. */
export function KarenContext() {
  const environments = useKarenStore((s) => s.environments);
  const environmentId = useKarenStore((s) => s.environmentId);
  const setEnvironment = useKarenStore((s) => s.setEnvironment);
  const loadEnvironments = useKarenStore((s) => s.loadEnvironments);
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!environments) void loadEnvironments();
  }, [environments, loadEnvironments]);

  const active = environments?.environments.find((e) => e.id === environmentId) ?? null;
  const items = useMemo<ComboboxItem[]>(
    () => [
      {
        value: NONE,
        label: 'No environment',
        className: 'text-fg-muted',
        render: (
          <span>
            No environment <span className="text-2xs text-fg-subtle">(globals only)</span>
          </span>
        ),
      },
      ...(environments?.environments ?? []).map((e) => ({
        value: e.id,
        label: e.name,
        group: 'Environments',
        render: (
          <span className="flex w-full items-center gap-2 pr-5">
            <span className="truncate">{e.name}</span>
            <span className="ml-auto text-2xs text-fg-subtle">{e.variables.length} vars</span>
          </span>
        ),
      })),
    ],
    [environments],
  );

  return (
    <div className="flex shrink-0 items-center gap-1.5">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger
          className={triggerClass}
          aria-label={active ? `Environment: ${active.name}` : 'No environment'}
        >
          <Layers className={cn('size-3.5 shrink-0', active ? 'text-accent' : 'text-fg-muted')} />
          <span className={cn('truncate', active ? 'font-medium text-fg' : 'text-fg-muted')}>
            {active?.name ?? 'No environment'}
          </span>
          <ChevronDown className="size-3 shrink-0 text-fg-subtle" />
        </PopoverTrigger>
        <PopoverContent align="start" sideOffset={6} className="w-64 overflow-hidden">
          <ComboboxList
            items={items}
            value={environmentId ?? NONE}
            label="Environments"
            searchPlaceholder="Search environments…"
            onSelect={(id) => {
              setOpen(false);
              setEnvironment(id === NONE || id === GLOBALS_ENVIRONMENT_ID ? null : id);
            }}
          />
          <div className="border-t border-border p-1">
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                void navigate(karenViewPath('environments'));
              }}
              className="flex h-7 w-full items-center gap-2 rounded-md px-2 text-left text-xs outline-none hover:bg-surface-hover focus-visible:bg-surface-hover"
            >
              <Settings2 className="size-3.5 text-fg-muted" /> Manage environments…
            </button>
          </div>
        </PopoverContent>
      </Popover>
    </div>
  );
}
