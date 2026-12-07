import { CircleUserRound } from 'lucide-react';
import { useEffect } from 'react';
import { copilotStatus } from '@/api/copilot';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Tooltip } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import { ChatAccount } from './chat/chat-account';
import { agentReady } from './chat/chat-status';
import { useChatStore } from './chat/chat-store';
import { CopilotAccount } from './copilot/copilot-account';
import { useCopilotStore } from './copilot/copilot-store';

/**
 * The accounts F.R.I.D.A.Y. uses, as in VS Code's Accounts menu: the chat's coding agent
 * CLI (Claude Code or Copilot CLI, signed in on their own) and GitHub Copilot's inline
 * suggestions (GitHub's device sign-in).
 */
export function AccountsMenu() {
  const chat = useChatStore((s) => s.status);
  const agent = useChatStore((s) => s.agent);
  const copilot = useCopilotStore((s) => s.status);
  const setCopilot = useCopilotStore((s) => s.setStatus);
  useEffect(() => {
    if (!copilot) void copilotStatus(true).then(setCopilot, () => {});
  }, [copilot, setCopilot]);
  const copilotOk = copilot?.auth === 'OK' || copilot?.auth === 'MaybeOK';
  const claudeOk = agentReady(chat?.agents.find((a) => a.id === agent));
  // A dot when something can still be connected.
  const todo =
    (chat?.available && !claudeOk) || (copilot?.available && copilot.installed && !copilotOk);
  return (
    <Popover>
      <Tooltip content="Accounts: the chat's coding agent and GitHub Copilot">
        <PopoverTrigger asChild>
          <button
            type="button"
            aria-label="Accounts"
            className={cn(
              'relative flex shrink-0 items-center px-2 text-fg-muted transition-colors hover:text-fg focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset',
            )}
          >
            <CircleUserRound className="size-4" />
            {todo && (
              <span className="absolute top-1.5 right-1.5 size-1.5 rounded-full bg-accent" />
            )}
          </button>
        </PopoverTrigger>
      </Tooltip>
      <PopoverContent className="w-96 p-0">
        <section className="flex flex-col gap-2 border-b border-border p-3">
          <h3 className="flex items-center gap-1.5 text-xs font-semibold text-fg">
            Coding agent
            <span className="font-normal text-fg-subtle">· chat panel</span>
          </h3>
          <ChatAccount compact />
        </section>
        <section className="flex flex-col gap-2 p-3">
          <h3 className="flex items-center gap-1.5 text-xs font-semibold text-fg">
            GitHub Copilot
            <span className="font-normal text-fg-subtle">· inline suggestions</span>
          </h3>
          <CopilotAccount />
        </section>
      </PopoverContent>
    </Popover>
  );
}
