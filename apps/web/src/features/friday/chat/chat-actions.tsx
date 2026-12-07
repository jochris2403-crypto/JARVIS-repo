import { CHAT_MODELS } from '@jarvis/shared';
import { Button } from '@/components/ui/button';
import { newConversation } from './chat-client';
import { modelFor, useChatStore } from './chat-store';

const select =
  'h-5 max-w-32 cursor-pointer rounded-sm border border-border bg-surface px-1 text-2xs text-fg-muted hover:text-fg focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none';

/** Header controls of the chat panel: which agent and model, and whether it may run commands. */
export function ChatActions() {
  const status = useChatStore((s) => s.status);
  const agent = useChatStore((s) => s.agent);
  const setAgent = useChatStore((s) => s.setAgent);
  const picked = useChatStore((s) => s.modelByAgent);
  const setModel = useChatStore((s) => s.setModel);
  const allowCommands = useChatStore((s) => s.allowCommands);
  const setAllowCommands = useChatStore((s) => s.setAllowCommands);
  const agents = status?.agents ?? [];
  return (
    <>
      {agents.length > 0 && (
        <select
          aria-label="Agent"
          value={agent}
          onChange={(e) => setAgent(e.target.value as typeof agent)}
          className={select}
        >
          {agents.map((a) => (
            <option key={a.id} value={a.id}>
              {a.label}
              {a.installed ? '' : ' (not installed)'}
            </option>
          ))}
        </select>
      )}
      <select
        aria-label="Model"
        value={modelFor(agent, picked)}
        onChange={(e) => setModel(e.target.value)}
        className={select}
      >
        {CHAT_MODELS[agent].map((m) => (
          <option key={m.id} value={m.id}>
            {m.label}
          </option>
        ))}
      </select>
      <label
        className="flex cursor-pointer items-center gap-1 text-2xs text-fg-muted hover:text-fg"
        title="Let the agent run shell commands without asking. It may always edit files: you keep or undo each change."
      >
        <input
          type="checkbox"
          aria-label="Allow commands"
          checked={allowCommands}
          onChange={(e) => setAllowCommands(e.target.checked)}
        />
        Commands
      </label>
      <Button size="xs" variant="ghost" onClick={newConversation} title="Start a new conversation">
        New chat
      </Button>
    </>
  );
}
