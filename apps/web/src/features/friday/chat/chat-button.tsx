import { MessageSquare } from 'lucide-react';
import { Tooltip } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import { useDockStore } from '../layout/dock-store';
import { focusChat } from './chat-focus';
import { shortcutHint } from '../shortcuts';

/** Shows or hides the agent chat; sits beside the terminal button. */
export function ChatButton() {
  const open = useDockStore((s) => s.chatOpen);
  return (
    <Tooltip
      content={open ? 'Hide the chat' : 'Chat with a coding agent'}
      shortcut={[shortcutHint('toggleChat')]}
    >
      <button
        type="button"
        aria-pressed={open}
        onClick={() => {
          const dock = useDockStore.getState();
          if (dock.chatOpen) dock.setChatOpen(false);
          else {
            dock.setChatOpen(true);
            focusChat();
          }
        }}
        className={cn(
          'relative flex shrink-0 items-center gap-1.5 px-2.5 text-xs font-medium whitespace-nowrap text-fg-muted transition-colors hover:text-fg focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset',
          'after:absolute after:inset-x-2 after:bottom-0 after:h-px after:bg-transparent after:transition-colors',
          'aria-pressed:text-fg aria-pressed:after:bg-accent aria-pressed:[&_svg]:text-accent',
        )}
      >
        <MessageSquare className="size-3.5" />
        Chat
      </button>
    </Tooltip>
  );
}
