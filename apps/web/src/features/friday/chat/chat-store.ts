import { DEFAULT_CHAT_MODEL, type ChatEvent, type ChatStatus } from '@jarvis/shared';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';

export interface ChatThread {
  events: ChatEvent[];
  busy: boolean;
  /** History received from the server (after attaching). */
  loaded: boolean;
}

interface ChatState {
  status: ChatStatus | null;
  model: string;
  /** The conversation open for each repository / worktree (`keyOf(target)`). */
  conversationByTarget: Record<string, string>;
  threads: Record<string, ChatThread>;
  connected: boolean;
  setStatus: (status: ChatStatus) => void;
  setModel: (model: string) => void;
  setConversation: (target: string, id: string) => void;
  setConnected: (connected: boolean) => void;
  history: (id: string, events: ChatEvent[], busy: boolean) => void;
  event: (id: string, event: ChatEvent) => void;
  setBusy: (id: string, busy: boolean) => void;
  forget: (id: string) => void;
}

const empty: ChatThread = { events: [], busy: false, loaded: false };

/** Applies one event; text deltas are merged into the block they extend. */
export function applyEvent(events: ChatEvent[], event: ChatEvent): ChatEvent[] {
  const last = events.at(-1);
  if (event.kind === 'text' && last?.kind === 'text' && last.id === event.id) {
    return [...events.slice(0, -1), { ...last, delta: last.delta + event.delta }];
  }
  return [...events, event];
}

export const useChatStore = create<ChatState>()(
  persist(
    (set) => ({
      status: null,
      model: DEFAULT_CHAT_MODEL,
      conversationByTarget: {},
      threads: {},
      connected: false,
      setStatus: (status) => set({ status }),
      setModel: (model) => set({ model }),
      setConversation: (target, id) =>
        set((s) => ({ conversationByTarget: { ...s.conversationByTarget, [target]: id } })),
      setConnected: (connected) => set({ connected }),
      history: (id, events, busy) =>
        set((s) => ({ threads: { ...s.threads, [id]: { events, busy, loaded: true } } })),
      event: (id, event) =>
        set((s) => {
          const t = s.threads[id] ?? empty;
          return { threads: { ...s.threads, [id]: { ...t, events: applyEvent(t.events, event) } } };
        }),
      setBusy: (id, busy) =>
        set((s) => ({ threads: { ...s.threads, [id]: { ...(s.threads[id] ?? empty), busy } } })),
      forget: (id) =>
        set((s) => {
          const threads = { ...s.threads };
          delete threads[id];
          return { threads };
        }),
    }),
    {
      name: 'stark.friday.chat',
      version: 1,
      // Conversations live on the server; only which one is open is kept here.
      partialize: (s) => ({ model: s.model, conversationByTarget: s.conversationByTarget }),
    },
  ),
);

/** Events grouped for display: a tool call with its result and permission prompt. */
export type ChatItem =
  | { kind: 'user'; text: string; key: string }
  | { kind: 'text'; text: string; key: string }
  | {
      kind: 'tool';
      key: string;
      name: string;
      input: Record<string, unknown>;
      result: { ok: boolean; output: string } | null;
    }
  | {
      kind: 'permission';
      key: string;
      event: Extract<ChatEvent, { kind: 'permission' }>;
      answered: boolean | null;
    }
  | { kind: 'done'; key: string; costUsd: number | null; error: string | null }
  | { kind: 'error'; key: string; message: string };

export function chatItems(events: ChatEvent[]): ChatItem[] {
  const items: ChatItem[] = [];
  const tools = new Map<string, Extract<ChatItem, { kind: 'tool' }>>();
  const asks = new Map<string, Extract<ChatItem, { kind: 'permission' }>>();
  events.forEach((e, i) => {
    const key = String(i);
    switch (e.kind) {
      case 'user':
        items.push({ kind: 'user', text: e.text, key });
        break;
      case 'text':
        items.push({ kind: 'text', text: e.delta, key: e.id });
        break;
      case 'tool': {
        const item = {
          kind: 'tool' as const,
          key: e.id,
          name: e.name,
          input: e.input,
          result: null,
        };
        tools.set(e.id, item);
        items.push(item);
        break;
      }
      case 'toolResult': {
        const tool = tools.get(e.id);
        if (tool) tool.result = { ok: e.ok, output: e.output };
        break;
      }
      case 'permission': {
        const item = { kind: 'permission' as const, key: e.id, event: e, answered: null };
        asks.set(e.id, item);
        items.push(item);
        break;
      }
      case 'permissionDone': {
        const ask = asks.get(e.id);
        if (ask) ask.answered = e.allowed;
        break;
      }
      case 'done':
        items.push({ kind: 'done', key, costUsd: e.costUsd, error: e.error });
        break;
      case 'error':
        items.push({ kind: 'error', key, message: e.message });
        break;
      default:
        break;
    }
  });
  return items;
}
