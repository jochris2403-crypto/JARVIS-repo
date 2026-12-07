import {
  Command,
  LogOut,
  Palette,
  PanelLeft,
  Settings,
  SlidersHorizontal,
  ZoomIn,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Tooltip } from '@/components/ui/tooltip';
import { HomerContext } from '@/features/homer/homer-context';
import { KarenContext } from '@/features/karen/karen-context';
import { getTheme } from '@/lib/themes';
import { modKeyLabel } from '@/lib/utils';
import { useAuthStore } from '@/stores/auth-store';
import { normalizeUiScale, UI_SCALES, useUiStore } from '@/stores/ui-store';
import { ConnectionSwitcher, DatabaseSwitcher } from '@/features/connections/connection-switcher';
import { RepoContext } from '@/features/edith/repo-context';
import { useActiveModule } from '@/hooks/use-active-module';
import { NotificationCenter } from './notification-center';

export function TopBar() {
  return (
    <header className="flex h-11 shrink-0 items-center gap-3 border-b border-border-subtle bg-surface-chrome px-3">
      <ConnectionContext />

      <div className="min-w-0 flex-1" />

      <div className="flex shrink-0 items-center gap-0.5">
        <NotificationCenter />
        <SettingsMenu />
      </div>
    </header>
  );
}

function ConnectionContext() {
  const module = useActiveModule();
  if (module === 'edith' || module === 'friday') return <RepoContext />;
  if (module === 'homer') return <HomerContext />;
  if (module === 'karen') return <KarenContext />;
  return (
    <div className="flex shrink-0 items-center gap-1.5">
      <ConnectionSwitcher />
      <DatabaseSwitcher />
    </div>
  );
}

function SettingsMenu() {
  const theme = useUiStore((s) => s.theme);
  const toggleSidebar = useUiStore((s) => s.toggleSidebar);
  const uiScale = useUiStore((s) => s.uiScale);
  const setUiScale = useUiStore((s) => s.setUiScale);
  const openPalette = useUiStore((s) => s.setCommandPaletteOpen);
  const authRequired = useAuthStore((s) => s.authRequired);
  const username = useAuthStore((s) => s.username);
  const signOut = useAuthStore((s) => s.signOut);

  return (
    <DropdownMenu>
      <Tooltip content="Application settings">
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon-sm" aria-label="Application settings">
            <SlidersHorizontal />
          </Button>
        </DropdownMenuTrigger>
      </Tooltip>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuItem onSelect={() => useUiStore.getState().setSettingsOpen(true)}>
          <Palette /> Theme…
          <span className="ml-auto text-2xs text-fg-subtle">{getTheme(theme).label}</span>
        </DropdownMenuItem>
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>
            <ZoomIn /> Interface scale
            <span className="ml-auto text-2xs text-fg-subtle">{Math.round(uiScale * 100)}%</span>
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent className="max-h-80 w-32 overflow-y-auto">
            <DropdownMenuRadioGroup
              value={String(uiScale)}
              onValueChange={(value) => setUiScale(normalizeUiScale(Number(value)))}
            >
              {UI_SCALES.map((scale) => (
                <DropdownMenuRadioItem key={scale} value={String(scale)}>
                  {Math.round(scale * 100)}%
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => openPalette(true)}>
          <Command /> Command palette
          <DropdownMenuShortcut>{modKeyLabel} K</DropdownMenuShortcut>
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={toggleSidebar}>
          <PanelLeft /> Toggle sidebar
          <DropdownMenuShortcut>{modKeyLabel} B</DropdownMenuShortcut>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => useUiStore.getState().setSettingsOpen(true)}>
          <Settings /> Settings
          <DropdownMenuShortcut>{modKeyLabel} ,</DropdownMenuShortcut>
        </DropdownMenuItem>
        {authRequired && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => void signOut()}>
              <LogOut /> Sign out
              {username && <span className="ml-auto truncate text-fg-subtle">{username}</span>}
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
