import type { ChatAgentStatus, ChatStatus } from '@jarvis/shared';
import { useEffect } from 'react';
import { chatStatus } from '@/api/chat';
import { useChatStore } from './chat-store';

/** Asks the server for the agent CLIs once, and again on request (after setting one up). */
export function refreshChatStatus(force = true): Promise<void> {
  return chatStatus(force).then(
    (s) => useChatStore.getState().setStatus(s),
    () => {},
  );
}

export function useChatStatus(): ChatStatus | null {
  const status = useChatStore((s) => s.status);
  useEffect(() => {
    void refreshChatStatus(false);
  }, []);
  return status;
}

/** Whether an agent can take messages: installed, and not known to be signed out. */
export const agentReady = (a: ChatAgentStatus | undefined) =>
  !!a?.installed && a.signedIn !== false;
