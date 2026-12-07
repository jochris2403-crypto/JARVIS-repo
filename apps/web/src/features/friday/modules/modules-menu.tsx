import { LayoutGrid } from 'lucide-react';
import { MODULE_ICONS } from '@/app/module-icons';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Tooltip } from '@/components/ui/tooltip';
import { useNames } from '@/lib/names';
import { cn } from '@/lib/utils';
import { MODULE_PANELS, useDockStore } from '../layout/dock-store';

/** Adds the other modules to F.R.I.D.A.Y. as small panels; sits beside Terminal and Chat. */
export function ModulesMenu() {
  const modules = useDockStore((s) => s.modules);
  const setModuleOpen = useDockStore((s) => s.setModuleOpen);
  const setAllModules = useDockStore((s) => s.setAllModules);
  const n = useNames();
  const shown = MODULE_PANELS.filter((id) => modules[id]).length;
  return (
    <DropdownMenu>
      <Tooltip content="Add other modules as panels">
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label="Module panels"
            className={cn(
              'relative flex shrink-0 items-center gap-1.5 px-2.5 text-xs font-medium whitespace-nowrap text-fg-muted transition-colors hover:text-fg focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset',
              shown > 0 && '[&_svg]:text-accent',
            )}
          >
            <LayoutGrid className="size-3.5" />
            Modules
            {shown > 0 && <span className="text-2xs text-fg-subtle tabular-nums">{shown}</span>}
          </button>
        </DropdownMenuTrigger>
      </Tooltip>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuLabel>Panels in {n.module('friday')}</DropdownMenuLabel>
        {MODULE_PANELS.map((id) => {
          const Icon = MODULE_ICONS[id];
          return (
            <DropdownMenuCheckboxItem
              key={id}
              checked={modules[id]}
              onCheckedChange={(on) => setModuleOpen(id, on === true)}
              onSelect={(e) => e.preventDefault()}
            >
              <Icon /> {n.module(id)}
            </DropdownMenuCheckboxItem>
          );
        })}
        <DropdownMenuSeparator />
        <DropdownMenuItem
          disabled={shown === MODULE_PANELS.length}
          onSelect={() => setAllModules(true)}
        >
          Show all
        </DropdownMenuItem>
        <DropdownMenuItem disabled={shown === 0} onSelect={() => setAllModules(false)}>
          Hide all
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
