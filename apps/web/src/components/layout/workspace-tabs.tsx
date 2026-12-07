import { Link, useLocation } from 'react-router';
import { Tooltip } from '@/components/ui/tooltip';
import { AccountsMenu } from '@/features/friday/accounts-menu';
import { ChatButton } from '@/features/friday/chat/chat-button';
import { ModulesMenu } from '@/features/friday/modules/modules-menu';
import { TerminalButton } from '@/features/friday/terminal/terminal-button';
import { useActiveModule } from '@/hooks/use-active-module';
import { useModuleNav } from '@/hooks/use-module-nav';
import { altKeyLabel, cn } from '@/lib/utils';
import { useNames } from '@/lib/names';

/** The active module's views, shown above the main working area. */
export function WorkspaceTabs() {
  const module = useActiveModule();
  const items = useModuleNav(module);
  const n = useNames();
  const { pathname } = useLocation();
  const under = (path: string) => pathname === path || pathname.startsWith(`${path}/`);
  return (
    <nav
      aria-label={module === 'jarvis' ? 'Workspaces' : `${n.short(module)} views`}
      // At large interface scales the tabs overflow: let a plain mouse wheel scroll them sideways.
      onWheel={(e) => {
        const nav = e.currentTarget;
        if (nav.scrollWidth > nav.clientWidth && Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
          nav.scrollLeft += e.deltaY;
        }
      }}
      className="flex h-9 shrink-0 items-stretch gap-0.5 overflow-x-auto border-b border-border bg-surface-chrome px-2 [scrollbar-width:none]"
    >
      {items.map((workspace) => {
        const Icon = workspace.icon;
        const current = under(workspace.path) || !!workspace.alsoActiveAt?.some(under);
        return (
          <Tooltip
            key={workspace.id}
            content={workspace.description}
            shortcut={[altKeyLabel, workspace.shortcut]}
          >
            <Link
              to={workspace.path}
              aria-current={current ? 'page' : undefined}
              // Static classes keyed on aria-current: the tooltip's Slot merges className as a
              // string. A tab is current on its own path and on its other views' paths.
              className={cn(
                'relative isolate flex shrink-0 items-center gap-1.5 px-2.5 text-xs font-medium whitespace-nowrap text-fg-muted hover:text-fg focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset',
                // A soft plate on hover, and a lit bar under the current tab.
                'before:absolute before:inset-x-0.5 before:inset-y-1.5 before:-z-10 before:rounded-md before:transition-colors before:duration-150 hover:before:bg-surface-hover',
                'after:absolute after:inset-x-2 after:bottom-0 after:h-0.5 after:scale-x-50 after:rounded-full after:bg-transparent after:opacity-0 after:transition-[transform,opacity,background-color] after:duration-200 after:ease-smooth',
                'aria-[current=page]:text-fg aria-[current=page]:after:scale-x-100 aria-[current=page]:after:bg-accent aria-[current=page]:after:opacity-100 aria-[current=page]:after:shadow-[0_0_8px_var(--accent-glow)] aria-[current=page]:[&_svg]:text-accent',
              )}
            >
              <Icon className="size-3.5" />
              {workspace.label}
            </Link>
          </Tooltip>
        );
      })}
      {module === 'friday' && (
        <>
          <ModulesMenu />
          <TerminalButton />
          <ChatButton />
          <AccountsMenu />
        </>
      )}
    </nav>
  );
}
