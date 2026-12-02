import { getModule } from '@jarvis/shared';
import { NavLink } from 'react-router';
import { MODULE_NAV } from '@/app/modules';
import { Tooltip } from '@/components/ui/tooltip';
import { AccountsMenu } from '@/features/friday/accounts-menu';
import { ChatButton } from '@/features/friday/chat/chat-button';
import { TerminalButton } from '@/features/friday/terminal/terminal-button';
import { useActiveModule } from '@/hooks/use-active-module';
import { altKeyLabel, cn } from '@/lib/utils';

/** The active module's views, shown above the main working area. */
export function WorkspaceTabs() {
  const module = useActiveModule();
  return (
    <nav
      aria-label={module === 'jarvis' ? 'Workspaces' : `${getModule(module).shortName} views`}
      // At large interface scales the tabs overflow: let a plain mouse wheel scroll them sideways.
      onWheel={(e) => {
        const nav = e.currentTarget;
        if (nav.scrollWidth > nav.clientWidth && Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
          nav.scrollLeft += e.deltaY;
        }
      }}
      className="flex h-9 shrink-0 items-stretch gap-0.5 overflow-x-auto border-b border-border bg-surface px-2 [scrollbar-width:none]"
    >
      {MODULE_NAV[module].map((workspace) => {
        const Icon = workspace.icon;
        return (
          <Tooltip
            key={workspace.id}
            content={workspace.description}
            shortcut={[altKeyLabel, workspace.shortcut]}
          >
            <NavLink
              to={workspace.path}
              // Static classes keyed on aria-current: the tooltip's Slot merges className as a
              // string, so NavLink's function form cannot be used here.
              className={cn(
                'relative flex shrink-0 items-center gap-1.5 px-2.5 text-xs font-medium whitespace-nowrap text-fg-muted transition-colors hover:text-fg focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset',
                'after:absolute after:inset-x-2 after:bottom-0 after:h-px after:bg-transparent after:transition-colors',
                'aria-[current=page]:text-fg aria-[current=page]:after:bg-accent aria-[current=page]:[&_svg]:text-accent',
              )}
            >
              <Icon className="size-3.5" />
              {workspace.label}
            </NavLink>
          </Tooltip>
        );
      })}
      {module === 'friday' && (
        <>
          <TerminalButton />
          <ChatButton />
          <AccountsMenu />
        </>
      )}
    </nav>
  );
}
