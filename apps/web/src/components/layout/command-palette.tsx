import { getModule, MODULES } from '@jarvis/shared';
import {
  ArrowRightLeft,
  FilePlus,
  FileSearch,
  Monitor,
  Moon,
  LayoutPanelLeft,
  PanelLeft,
  SquareTerminal,
  TerminalSquare,
  Plug,
  Plus,
  RefreshCw,
  Save,
  TextSearch,
  Settings,
  Sun,
  Unplug,
  ZoomIn,
  GitPullRequestArrow,
  MessageSquare,
  Sparkles,
} from 'lucide-react';
import { useNavigate } from 'react-router';
import { fridayViewPath, MODULE_HOME, MODULE_NAV } from '@/app/modules';
import { SETTINGS_PATH } from '@/app/paths';
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { Kbd } from '@/components/ui/kbd';
import { ThemeSwatch } from '@/components/ui/theme-swatch';
import type { FridayStore } from '@/features/friday/friday-store';
import { ZONE_ICON, ZONE_LABEL } from '@/features/friday/layout/zones';
import type * as TerminalStoreModule from '@/features/friday/terminal/terminal-store';
import { openRebaseOnto } from '@/features/edith/rebase-onto-store';
import { DOCK_ZONES, toggleTerminal, useDockStore } from '@/features/friday/layout/dock-store';
import { shortcutHint } from '@/features/friday/shortcuts';
import { useActiveModule } from '@/hooks/use-active-module';
import { THEMES } from '@/lib/themes';
import { healthMonitor } from '@/lib/health-monitor';
import { altKeyLabel, modKeyLabel } from '@/lib/utils';
import { useConnectionStore } from '@/stores/connection-store';
import { UI_SCALES, useUiStore } from '@/stores/ui-store';

/** Global command palette (Mod+K): navigation and application commands. */
export function CommandPalette() {
  const open = useUiStore((s) => s.commandPaletteOpen);
  const setOpen = useUiStore((s) => s.setCommandPaletteOpen);
  const setTheme = useUiStore((s) => s.setTheme);
  const setUiScale = useUiStore((s) => s.setUiScale);
  const toggleSidebar = useUiStore((s) => s.toggleSidebar);
  const navigate = useNavigate();
  const module = useActiveModule();
  const profiles = useConnectionStore((s) => s.profiles);
  const activeId = useConnectionStore((s) => s.activeId);
  const connect = useConnectionStore((s) => s.connect);
  const activate = useConnectionStore((s) => s.activate);
  const disconnect = useConnectionStore((s) => s.disconnect);
  const openDialog = useConnectionStore((s) => s.openDialog);

  /** Loaded on demand: the F.R.I.D.A.Y. store brings the editor with it. */
  const terminal = (action: (m: typeof TerminalStoreModule) => unknown) =>
    import('@/features/friday/terminal/terminal-store').then(action);
  const friday = (action: (store: FridayStore) => void) =>
    void import('@/features/friday/friday-store').then((m) => action(m.useFridayStore.getState()));

  const run = (action: () => void) => () => {
    setOpen(false);
    action();
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent showClose={false} className="top-[14%] max-w-xl overflow-hidden p-0">
        <DialogTitle className="sr-only">Command palette</DialogTitle>
        <DialogDescription className="sr-only">
          Search for a workspace or command.
        </DialogDescription>
        <Command loop>
          <CommandInput placeholder="Search views and commands…" />
          <CommandList>
            <CommandEmpty>No matching commands.</CommandEmpty>
            <CommandGroup heading={`${getModule(module).name} views`}>
              {MODULE_NAV[module].map((workspace) => {
                const Icon = workspace.icon;
                return (
                  <CommandItem
                    key={workspace.id}
                    value={`${workspace.label} ${workspace.description}`}
                    onSelect={run(() => void navigate(workspace.path))}
                  >
                    <Icon />
                    <span>{workspace.label}</span>
                    <span className="truncate text-xs text-fg-subtle">{workspace.description}</span>
                    <Shortcut keys={[altKeyLabel, workspace.shortcut]} />
                  </CommandItem>
                );
              })}
            </CommandGroup>
            <CommandGroup heading="Modules">
              {MODULES.filter((m) => m.id !== module).map((m) => (
                <CommandItem
                  key={m.id}
                  value={`Switch module ${m.shortName} ${m.name} ${m.tagline} ${m.description}`}
                  onSelect={run(() => void navigate(MODULE_HOME[m.id]))}
                >
                  <ArrowRightLeft /> Switch to {m.name}
                  <span className="truncate text-xs text-fg-subtle">{m.description}</span>
                </CommandItem>
              ))}
            </CommandGroup>
            {module !== 'jarvis' && (
              <CommandGroup heading="Git">
                <CommandItem
                  value="Rebase current branch onto another branch git rebase"
                  onSelect={run(() => openRebaseOnto())}
                >
                  <GitPullRequestArrow /> Rebase the current branch onto…
                </CommandItem>
              </CommandGroup>
            )}
            {module === 'friday' && (
              <CommandGroup heading="Files">
                <CommandItem
                  value="Open file by name quick open go to file"
                  onSelect={run(() => friday((f) => f.setQuickOpen(true)))}
                >
                  <FileSearch /> Open file…
                  <Kbd className="ml-auto">{shortcutHint('quickOpen')}</Kbd>
                </CommandItem>
                <CommandItem
                  value="Search in all files find in files"
                  onSelect={run(() => {
                    friday((f) => f.requestSearch());
                    void navigate(fridayViewPath('search'));
                  })}
                >
                  <TextSearch /> Search in files
                  <Kbd className="ml-auto">{shortcutHint('searchFiles')}</Kbd>
                </CommandItem>
                <CommandItem
                  value="New file create"
                  onSelect={run(() => {
                    friday((f) => f.requestNewFile());
                    void navigate(fridayViewPath('explorer'));
                  })}
                >
                  <FilePlus /> New file…
                  <Kbd className="ml-auto">{shortcutHint('newFile')}</Kbd>
                </CommandItem>
                <CommandItem
                  value="Save all files"
                  onSelect={run(() => friday((f) => void f.saveAll()))}
                >
                  <Save /> Save all
                  <Kbd className="ml-auto">{shortcutHint('saveAll')}</Kbd>
                </CommandItem>
              </CommandGroup>
            )}
            {module === 'friday' && (
              <CommandGroup heading="Terminal and layout">
                <CommandItem
                  value="Toggle terminal show hide shell console"
                  onSelect={run(() => {
                    if (toggleTerminal()) void terminal((t) => t.focusTerminal());
                  })}
                >
                  <TerminalSquare /> Show / hide the terminal
                  <Kbd className="ml-auto">{shortcutHint('toggleTerminal')}</Kbd>
                </CommandItem>
                <CommandItem
                  value="Claude chat AI assistant panel open"
                  onSelect={run(
                    () =>
                      void import('@/features/friday/chat/chat-focus').then((m) =>
                        m.toggleChatPanel(),
                      ),
                  )}
                >
                  <MessageSquare /> Chat with Claude
                  <Kbd className="ml-auto">{shortcutHint('toggleChat')}</Kbd>
                </CommandItem>
                <CommandItem
                  value="New Claude chat conversation"
                  onSelect={run(
                    () =>
                      void import('@/features/friday/chat/chat-client').then((m) => {
                        m.newConversation();
                        void import('@/features/friday/chat/chat-focus').then((f) =>
                          f.toggleChatPanel(),
                        );
                      }),
                  )}
                >
                  <MessageSquare /> New Claude chat
                </CommandItem>
                <CommandItem
                  value="Start Claude Code AI assistant in terminal"
                  onSelect={run(
                    () =>
                      void import('@/features/friday/claude/claude-actions').then((m) =>
                        m.startClaude(),
                      ),
                  )}
                >
                  <Sparkles /> Start Claude Code
                </CommandItem>
                <CommandItem
                  value="Send selection to Claude Code mention"
                  onSelect={run(
                    () =>
                      void import('@/features/friday/claude/claude-bridge').then((m) =>
                        m.mentionSelection(),
                      ),
                  )}
                >
                  <Sparkles /> Send the selection to Claude
                  <Kbd className="ml-auto">{shortcutHint('mentionClaude')}</Kbd>
                </CommandItem>
                <CommandItem
                  value="New terminal shell"
                  onSelect={run(() => void terminal((t) => t.openNewTerminal()))}
                >
                  <SquareTerminal /> New terminal
                  <Kbd className="ml-auto">{shortcutHint('newTerminal')}</Kbd>
                </CommandItem>
                {DOCK_ZONES.map((zone) => {
                  const ZoneIcon = ZONE_ICON[zone];
                  return (
                    <CommandItem
                      key={`terminal-${zone}`}
                      value={`Move terminal to the ${zone} dock panel`}
                      onSelect={run(() => useDockStore.getState().move('terminal', zone))}
                    >
                      <ZoneIcon /> Move the terminal to the {ZONE_LABEL[zone].toLowerCase()}
                    </CommandItem>
                  );
                })}
                {DOCK_ZONES.map((zone) => {
                  const ZoneIcon = ZONE_ICON[zone];
                  return (
                    <CommandItem
                      key={`side-${zone}`}
                      value={`Move side panel explorer to the ${zone} dock`}
                      onSelect={run(() => useDockStore.getState().move('side', zone))}
                    >
                      <ZoneIcon /> Move the side panel to the {ZONE_LABEL[zone].toLowerCase()}
                    </CommandItem>
                  );
                })}
                <CommandItem
                  value="Reset panel layout default"
                  onSelect={run(() => useDockStore.getState().resetLayout())}
                >
                  <LayoutPanelLeft /> Reset the panel layout
                </CommandItem>
              </CommandGroup>
            )}
            {module === 'jarvis' && (
              <CommandGroup heading="Connections">
                <CommandItem
                  value="New connection add MySQL server"
                  onSelect={run(() => openDialog({ mode: 'create' }))}
                >
                  <Plus /> New connection…
                </CommandItem>
                {profiles
                  .filter((profile) => profile.id !== activeId)
                  .map((profile) => (
                    <CommandItem
                      key={profile.id}
                      value={`${profile.connected ? 'Switch to' : 'Connect to'} ${profile.name} ${profile.host}`}
                      onSelect={run(
                        () => void (profile.connected ? activate(profile.id) : connect(profile.id)),
                      )}
                    >
                      <Plug /> {profile.connected ? 'Switch to' : 'Connect to'} {profile.name}
                      <span className="truncate font-mono text-xs text-fg-subtle">
                        {profile.host}:{profile.port}
                      </span>
                    </CommandItem>
                  ))}
                {activeId && (
                  <CommandItem
                    value="Disconnect active connection"
                    onSelect={run(() => void disconnect(activeId))}
                  >
                    <Unplug /> Disconnect
                  </CommandItem>
                )}
              </CommandGroup>
            )}
            <CommandGroup heading="Appearance">
              <CommandItem value="Theme Dark" onSelect={run(() => setTheme('dark'))}>
                <Moon /> Theme: Dark
              </CommandItem>
              <CommandItem value="Theme Light" onSelect={run(() => setTheme('light'))}>
                <Sun /> Theme: Light
              </CommandItem>
              <CommandItem value="Theme System" onSelect={run(() => setTheme('system'))}>
                <Monitor /> Theme: Match system
              </CommandItem>
              {THEMES.filter((t) => t.group === 'marvel').map((t) => (
                <CommandItem
                  key={t.id}
                  value={`Marvel theme ${t.label}`}
                  keywords={['marvel']}
                  onSelect={run(() => setTheme(t.id))}
                >
                  <ThemeSwatch colors={t.swatch} /> Theme: {t.label}
                </CommandItem>
              ))}
              {UI_SCALES.map((scale) => (
                <CommandItem
                  key={scale}
                  value={`Interface scale ${Math.round(scale * 100)}% zoom`}
                  onSelect={run(() => setUiScale(scale))}
                >
                  <ZoomIn /> Interface scale: {Math.round(scale * 100)}%
                </CommandItem>
              ))}
            </CommandGroup>
            <CommandGroup heading="Application">
              <CommandItem value="Toggle sidebar" onSelect={run(toggleSidebar)}>
                <PanelLeft /> Toggle sidebar
                <Shortcut keys={[modKeyLabel, 'B']} />
              </CommandItem>
              <CommandItem
                value="Open settings preferences"
                onSelect={run(() => void navigate(SETTINGS_PATH))}
              >
                <Settings /> Open settings
                <Shortcut keys={[modKeyLabel, ',']} />
              </CommandItem>
              <CommandItem
                value="Check server status health"
                onSelect={run(() => void healthMonitor.check())}
              >
                <RefreshCw /> Check server status
              </CommandItem>
            </CommandGroup>
          </CommandList>
        </Command>
      </DialogContent>
    </Dialog>
  );
}

function Shortcut({ keys }: { keys: string[] }) {
  return (
    <span className="ml-auto flex shrink-0 gap-0.5 pl-3">
      {keys.map((key) => (
        <Kbd key={key}>{key}</Kbd>
      ))}
    </span>
  );
}
