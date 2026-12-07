import { useEffect } from 'react';
import { useNavigate } from 'react-router';
import { moduleNav } from '@/app/modules';
import { activeEngine } from '@/hooks/use-module-nav';
import { isInTerminal } from '@/features/friday/terminal/terminal-io';
import { useUiStore } from '@/stores/ui-store';

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName);
}

/**
 * Application-wide keyboard shortcuts:
 * - Mod+K         command palette
 * - Mod+B         toggle sidebar
 * - Alt+1 … Alt+9 switch view within the active module (Cmd/Ctrl+digit is reserved by browsers for tabs)
 * - Mod+,         settings (a dialog)
 */
export function useGlobalShortcuts(): void {
  const navigate = useNavigate();

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      // Control keys typed in F.R.I.D.A.Y.'s terminal belong to the shell (Ctrl+K, Ctrl+B…).
      if (!event.metaKey && isInTerminal(event.target)) return;
      const mod = event.metaKey || event.ctrlKey;
      const ui = useUiStore.getState();

      if (mod && !event.altKey && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        ui.setCommandPaletteOpen(!ui.commandPaletteOpen);
        return;
      }
      if (mod && !event.altKey && event.key.toLowerCase() === 'b') {
        event.preventDefault();
        ui.toggleSidebar();
        return;
      }
      if (mod && event.key === ',') {
        event.preventDefault();
        ui.setSettingsOpen(true);
        return;
      }
      if (event.altKey && !mod && !isEditableTarget(event.target)) {
        // Use `code` — on macOS, Option+digit produces a symbol in `key`.
        const match = /^Digit([1-9])$/.exec(event.code);
        // The shell keeps lastModule in step with the route, so it is the module on screen.
        const items = moduleNav(ui.lastModule, activeEngine());
        const item = match ? items.find((w) => w.shortcut === match[1]) : undefined;
        if (item) {
          event.preventDefault();
          void navigate(item.path);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [navigate]);
}
