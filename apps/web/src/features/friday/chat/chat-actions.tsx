import { CHAT_MODELS } from '@jarvis/shared';
import { Button } from '@/components/ui/button';
import { newConversation } from './chat-client';
import { useChatStore } from './chat-store';

/** Header buttons of the chat panel. */
export function ChatActions() {
  const model = useChatStore((s) => s.model);
  const setModel = useChatStore((s) => s.setModel);
  return (
    <>
      <select
        aria-label="Model"
        value={model}
        onChange={(e) => setModel(e.target.value)}
        className="h-5 max-w-36 cursor-pointer rounded-sm border border-border bg-surface px-1 text-2xs text-fg-muted hover:text-fg focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
      >
        {CHAT_MODELS.map((m) => (
          <option key={m.id} value={m.id}>
            {m.label}
          </option>
        ))}
      </select>
      <Button size="xs" variant="ghost" onClick={newConversation} title="Start a new conversation">
        New chat
      </Button>
    </>
  );
}
