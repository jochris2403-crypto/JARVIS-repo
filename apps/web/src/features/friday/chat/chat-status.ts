import type { ChatStatus } from '@jarvis/shared';
import { useEffect } from 'react';
import { chatStatus } from '@/api/chat';
import { useChatStore } from './chat-store';

/** Loads the chat's status once, and polls while the agent downloads. */
export function useChatStatus(): ChatStatus | null {
  const status = useChatStore((s) => s.status);
  const setStatus = useChatStore((s) => s.setStatus);
  useEffect(() => {
    void chatStatus().then(setStatus, () => {});
  }, [setStatus]);
  useEffect(() => {
    if (!status?.installing) return;
    const timer = setInterval(() => void chatStatus().then(setStatus, () => {}), 2000);
    return () => clearInterval(timer);
  }, [status?.installing, setStatus]);
  return status;
}
