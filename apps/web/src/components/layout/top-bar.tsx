import {
  Command,
  LogOut,
  Palette,
  PanelLeft,
  Settings,
  SlidersHorizontal,
  ZoomIn,
} from 'lucide-react';
import { Fragment } from 'react';
import { useNavigate } from 'react-router';
import { SETTINGS_PATH } from '@/app/paths';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { ThemeSwatch } from '@/components/ui/theme-swatch';
import { Tooltip } from '@/components/ui/tooltip';
import { getTheme, THEME_FAMILIES, THEMES, themesInFamily } from '@/lib/themes';
import { modKeyLabel } from '@/lib/utils';
import { useAuthStore } from '@/stores/auth-store';
import { normalizeUiScale, UI_SCALES, useUiStore, type ThemePreference } from '@/stores/ui-store';
import { ConnectionSwitcher, DatabaseSwitcher } from '@/features/connections/connection-switcher';
import { RepoContext } from '@/features/edith/repo-context';
import { useActiveModule } from '@/hooks/use-active-module';
import { NotificationCenter } from './notification-center';

export function TopBar() {
  return (
    <header className="flex h-11 shrink-0 items-center gap-3 border-b border-border bg-surface px-3">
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
  return (
    <div className="flex shrink-0 items-center gap-1.5">
      <ConnectionSwitcher />
      <DatabaseSwitcher />
    </div>
  );
}

function SettingsMenu() {
  const navigate = useNavigate();
  const theme = useUiStore((s) => s.theme);
  const setTheme = useUiStore((s) => s.setTheme);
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
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>
            <Palette /> Theme
            <span className="ml-auto text-2xs text-fg-subtle">{getTheme(theme).label}</span>
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent className="max-h-[min(32rem,80vh)] w-52 overflow-y-auto">
            <DropdownMenuRadioGroup
              value={theme}
              onValueChange={(value) => setTheme(value as ThemePreference)}
            >
              <DropdownMenuLabel>Standard</DropdownMenuLabel>
              {THEMES.filter((t) => t.group === 'standard').map((t) => (
                <DropdownMenuRadioItem key={t.id} value={t.id}>
                  <ThemeSwatch colors={t.swatch} className="size-3.5" /> {t.label}
                </DropdownMenuRadioItem>
              ))}
              <DropdownMenuSeparator />
              {THEME_FAMILIES.map((family) => (
                <Fragment key={family.id}>
                  <DropdownMenuLabel>{family.label}</DropdownMenuLabel>
                  {themesInFamily(family.id).map((t) => (
                    <DropdownMenuRadioItem key={t.id} value={t.id}>
                      <ThemeSwatch colors={t.swatch} className="size-3.5" /> {t.variant}
                    </DropdownMenuRadioItem>
                  ))}
                </Fragment>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuSubContent>
        </DropdownMenuSub>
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
        <DropdownMenuItem onSelect={() => void navigate(SETTINGS_PATH)}>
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
