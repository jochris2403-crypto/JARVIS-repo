import {
  Bookmark,
  DatabaseZap,
  FolderOpen,
  FolderGit2,
  ChevronRight,
  Database,
  History,
  PanelLeftClose,
  PanelLeftOpen,
  Plug,
  Plus,
  Settings,
  type LucideIcon,
} from 'lucide-react';
import { MODULES, SUITE_NAME, SUITE_TAGLINE, type ModuleId } from '@jarvis/shared';
import type { ReactNode } from 'react';
import { NavLink } from 'react-router';
import { MODULE_HOME } from '@/app/modules';
import { MODULE_ICONS } from '@/app/module-icons';
import { LogoMark, Wordmark } from '@/components/brand/logo';
import { Button } from '@/components/ui/button';
import { Tooltip } from '@/components/ui/tooltip';
import { ConnectionList } from '@/features/connections/connection-list';
import { AddRepositoryButton, RepositoryList } from '@/features/edith/repository-list';
import { useActiveModule } from '@/hooks/use-active-module';
import { ExplorerList } from '@/features/explorer/explorer-list';
import {
  AddRedisConnectionButton,
  RedisConnectionList,
} from '@/features/homer/redis-connection-list';
import { KarenCollections, NewCollectionButton } from '@/features/karen/karen-sidebar';
import { RecentActivity } from '@/features/history/recent-activity';
import { NewFolderButton, SavedList } from '@/features/saved/saved-list';
import { cn, modKeyLabel } from '@/lib/utils';
import { useConnectionStore } from '@/stores/connection-store';
import { useSystemStore } from '@/stores/system-store';
import { useUiStore, type SidebarSectionId } from '@/stores/ui-store';
import { useNames } from '@/lib/names';

interface SidebarSection {
  id: SidebarSectionId;
  label: string;
  icon: LucideIcon;
  render: () => ReactNode;
  /** Optional control shown at the right of the section header. */
  action?: () => ReactNode;
}

function NewConnectionButton() {
  const openDialog = useConnectionStore((s) => s.openDialog);
  return (
    <Tooltip content="New connection" side="right">
      <Button
        variant="ghost"
        size="icon-xs"
        aria-label="New connection"
        onClick={() => openDialog({ mode: 'create' })}
      >
        <Plus />
      </Button>
    </Tooltip>
  );
}

/**
 * Sidebar sections (PROMPT.md §4). A section whose feature is not built yet
 * shows an honest empty state, never fake data.
 */
const JARVIS_SECTIONS: readonly SidebarSection[] = [
  {
    id: 'connections',
    label: 'Connections',
    icon: Plug,
    render: () => <ConnectionList />,
    action: () => <NewConnectionButton />,
  },
  {
    id: 'explorer',
    label: 'Explorer',
    icon: Database,
    render: () => <ExplorerList />,
  },
  {
    id: 'saved',
    label: 'Saved queries',
    icon: Bookmark,
    render: () => <SavedList />,
    action: () => <NewFolderButton />,
  },
  {
    id: 'recent',
    label: 'Recent activity',
    icon: History,
    render: () => <RecentActivity />,
  },
];

const EDITH_SECTIONS: readonly SidebarSection[] = [
  {
    id: 'repositories',
    label: 'Repositories',
    icon: FolderGit2,
    render: () => <RepositoryList />,
    action: () => <AddRepositoryButton />,
  },
];

const HOMER_SECTIONS: readonly SidebarSection[] = [
  {
    id: 'redis',
    label: 'Redis connections',
    icon: DatabaseZap,
    render: () => <RedisConnectionList />,
    action: () => <AddRedisConnectionButton />,
  },
];

const KAREN_SECTIONS: readonly SidebarSection[] = [
  {
    id: 'collections',
    label: 'Collections',
    icon: FolderOpen,
    render: () => <KarenCollections />,
    action: () => <NewCollectionButton />,
  },
];

const SECTIONS: Record<ModuleId, readonly SidebarSection[]> = {
  jarvis: JARVIS_SECTIONS,
  edith: EDITH_SECTIONS,
  // F.R.I.D.A.Y. edits the same repositories E.D.I.T.H. manages.
  friday: EDITH_SECTIONS,
  homer: HOMER_SECTIONS,
  karen: KAREN_SECTIONS,
};

export function Sidebar() {
  const collapsed = useUiStore((s) => s.sidebarCollapsed);
  return (
    <aside
      aria-label="Sidebar"
      data-collapsed={collapsed}
      className={cn(
        'flex h-full shrink-0 flex-col border-r border-border bg-surface-chrome transition-[width] duration-200 ease-smooth',
        collapsed ? 'w-12' : 'w-64',
      )}
    >
      {collapsed ? <CollapsedRail /> : <ExpandedSidebar />}
    </aside>
  );
}

function Brand({ compact = false }: { compact?: boolean }) {
  const checking = useSystemStore((s) => s.apiStatus === 'checking');
  const module = useActiveModule();
  return (
    // The suite's expansion is always one hover (or keyboard focus) away.
    <Tooltip content={`${SUITE_NAME} — ${SUITE_TAGLINE}`} side={compact ? 'right' : 'bottom'}>
      <NavLink
        to={MODULE_HOME[module]}
        aria-label="STARK home"
        aria-description={SUITE_TAGLINE}
        className="flex items-center gap-2.5 rounded-md focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
      >
        <LogoMark active={checking} />
        {!compact && <Wordmark />}
      </NavLink>
    </Tooltip>
  );
}

/** Switches between the suite's modules; each opens at its home view. */
function ModuleSwitcher({ compact = false }: { compact?: boolean }) {
  const active = useActiveModule();
  const n = useNames();
  return (
    <nav
      aria-label="Modules"
      // Each module gets room in proportion to its name, so the long ones are not cut.
      style={
        compact
          ? undefined
          : {
              gridTemplateColumns: MODULES.map(
                (m) => `minmax(0, ${Math.max(5, n.short(m.id).length)}fr)`,
              ).join(' '),
            }
      }
      className={cn(
        'shrink-0 gap-0.5 border-b border-border-subtle',
        compact
          ? 'flex flex-col items-center p-1.5'
          : 'm-2 grid rounded-lg border border-border-subtle bg-surface-sunken p-0.5',
      )}
    >
      {MODULES.map((m) => {
        const Icon = MODULE_ICONS[m.id];
        const current = m.id === active;
        return (
          <Tooltip
            key={m.id}
            content={
              <span className="flex flex-col gap-0.5">
                <span className="font-medium">{n.module(m.id)}</span>
                <span className="text-fg-muted">{n.stark ? m.tagline : m.description}</span>
              </span>
            }
            side={compact ? 'right' : 'bottom'}
          >
            <NavLink
              to={MODULE_HOME[m.id]}
              aria-current={current ? 'page' : undefined}
              aria-label={compact ? n.module(m.id) : undefined}
              className={cn(
                'flex items-center justify-center rounded-md font-semibold transition-[color,background-color,box-shadow] duration-150 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
                compact
                  ? 'size-8'
                  : 'h-11 min-w-0 flex-col gap-1 text-[0.5625rem] tracking-[0.02em]',
                current
                  ? 'bg-surface-raised text-fg shadow-[inset_0_1px_0_var(--hairline-top),var(--elev-raised)] ring-1 ring-border-strong [&_svg]:text-accent [&_svg]:drop-shadow-[0_0_6px_var(--accent-glow)]'
                  : 'text-fg-subtle hover:bg-surface-hover/70 hover:text-fg',
              )}
            >
              <Icon className="size-4" />
              {!compact && <span className="max-w-full truncate px-0.5">{n.short(m.id)}</span>}
            </NavLink>
          </Tooltip>
        );
      })}
    </nav>
  );
}

function ExpandedSidebar() {
  const sections = useUiStore((s) => s.sidebarSections);
  const toggleSection = useUiStore((s) => s.toggleSidebarSection);
  const toggleSidebar = useUiStore((s) => s.toggleSidebar);
  const module = useActiveModule();

  return (
    <>
      <div className="flex h-11 shrink-0 items-center justify-between border-b border-border-subtle pr-2 pl-3">
        <Brand />
        <Tooltip content="Collapse sidebar" shortcut={[modKeyLabel, 'B']} side="right">
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Collapse sidebar"
            onClick={toggleSidebar}
          >
            <PanelLeftClose />
          </Button>
        </Tooltip>
      </div>
      <ModuleSwitcher />

      <nav aria-label="Sidebar sections" className="min-h-0 flex-1 overflow-y-auto py-1.5">
        {SECTIONS[module].map((section) => {
          const open = sections[section.id];
          const panelId = `sidebar-section-${section.id}`;
          return (
            <section key={section.id} className="px-1.5">
              <div className="flex h-7 items-center gap-1">
                <button
                  type="button"
                  aria-expanded={open}
                  aria-controls={panelId}
                  onClick={() => toggleSection(section.id)}
                  className="flex h-full min-w-0 flex-1 items-center gap-1.5 rounded-md px-1.5 text-2xs font-semibold tracking-[0.08em] text-fg-subtle uppercase transition-colors hover:bg-surface-hover hover:text-fg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                >
                  <ChevronRight
                    className={cn(
                      'size-3 transition-transform duration-200 ease-smooth',
                      open && 'rotate-90',
                    )}
                  />
                  {section.label}
                </button>
                {section.action?.()}
              </div>
              {open && (
                <div id={panelId} className="animate-in pb-1.5 duration-150 fade-in-0">
                  {section.render()}
                </div>
              )}
            </section>
          );
        })}
      </nav>

      <div className="shrink-0 border-t border-border-subtle p-1.5">
        <button
          type="button"
          onClick={() => useUiStore.getState().setSettingsOpen(true)}
          className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-sm text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        >
          <Settings className="size-4" />
          Settings
        </button>
      </div>
    </>
  );
}

function CollapsedRail() {
  const setCollapsed = useUiStore((s) => s.setSidebarCollapsed);
  const sections = useUiStore((s) => s.sidebarSections);
  const toggleSection = useUiStore((s) => s.toggleSidebarSection);
  const module = useActiveModule();

  const openSection = (id: SidebarSectionId) => {
    if (!sections[id]) toggleSection(id);
    setCollapsed(false);
  };

  return (
    <>
      <div className="flex h-11 shrink-0 items-center justify-center border-b border-border-subtle">
        <Brand compact />
      </div>
      <ModuleSwitcher compact />
      <nav
        aria-label="Sidebar sections"
        className="flex min-h-0 flex-1 flex-col items-center gap-1 py-2"
      >
        <Tooltip content="Expand sidebar" shortcut={[modKeyLabel, 'B']} side="right">
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Expand sidebar"
            onClick={() => setCollapsed(false)}
          >
            <PanelLeftOpen />
          </Button>
        </Tooltip>
        <span aria-hidden className="my-1 h-px w-5 bg-border" />
        {SECTIONS[module].map(({ id, label, icon: Icon }) => (
          <Tooltip key={id} content={label} side="right">
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={label}
              onClick={() => openSection(id)}
            >
              <Icon />
            </Button>
          </Tooltip>
        ))}
      </nav>
      <div className="flex shrink-0 justify-center border-t border-border-subtle py-2">
        <Tooltip content="Settings" shortcut={[modKeyLabel, ',']} side="right">
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Settings"
            onClick={() => useUiStore.getState().setSettingsOpen(true)}
          >
            <Settings />
          </Button>
        </Tooltip>
      </div>
    </>
  );
}
