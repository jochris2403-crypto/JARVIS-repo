import { TerminalSquare } from 'lucide-react';
import { Tooltip } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import { toggleTerminal, useDockStore } from '../layout/dock-store';
import { shortcutHint } from '../shortcuts';

/** Shows or hides the F.R.I.D.A.Y. terminal; sits at the end of the module's view tabs. */
export function TerminalButton() {
  const open = useDockStore((s) => s.terminalOpen);
  return (
    <Tooltip
      content={open ? 'Hide the terminal' : 'Open the terminal'}
      shortcut={[shortcutHint('toggleTerminal')]}
    >
      <button
        type="button"
        aria-pressed={open}
        onClick={() => {
          // Loaded on demand, like the terminal itself.
          if (toggleTerminal()) void import('./terminal-store').then((m) => m.focusTerminal());
        }}
        className={cn(
          'relative ml-auto flex shrink-0 items-center gap-1.5 px-2.5 text-xs font-medium whitespace-nowrap text-fg-muted transition-colors hover:text-fg focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset',
          'after:absolute after:inset-x-2 after:bottom-0 after:h-px after:bg-transparent after:transition-colors',
          'aria-pressed:text-fg aria-pressed:after:bg-accent aria-pressed:[&_svg]:text-accent',
        )}
      >
        <TerminalSquare className="size-3.5" />
        Terminal
      </button>
    </Tooltip>
  );
}
