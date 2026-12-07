import {
  CHAT_MODELS,
  DEFAULT_CHAT_AGENT,
  DEFAULT_CHAT_MODEL,
  type ChatAgentId,
  type ChatAttachment,
  type ChatChange,
  type ChatEvent,
  type ChatStatus,
} from '@jarvis/shared';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';

export interface ChatThread {
  events: ChatEvent[];
  busy: boolean;
  /** History received from the server (after attaching). */
  loaded: boolean;
}

/** Something from the editor waiting to go with the next message. */
export type PendingAttachment = ChatAttachment & {
  /** Shown on its chip, e.g. `src/a.ts` or `src/a.ts:3-9`. */
  label: string;
  key: string;
};

interface ChatState {
  status: ChatStatus | null;
  agent: ChatAgentId;
  /** The model picked for each agent (`default`: the CLI's own setting). */
  modelByAgent: Record<string, string>;
  /** Let the agent run commands without asking (it may always edit files). */
  allowCommands: boolean;
  /** The conversation open for each repository / worktree (`keyOf(target)`). */
  conversationByTarget: Record<string, string>;
  threads: Record<string, ChatThread>;
  /** The agent's changes still to keep or undo, per conversation. */
  changes: Record<string, ChatChange[]>;
  attachments: PendingAttachment[];
  connected: boolean;
  setStatus: (status: ChatStatus) => void;
  setAgent: (agent: ChatAgentId) => void;
  setModel: (model: string) => void;
  setAllowCommands: (allow: boolean) => void;
  setConversation: (target: string, id: string) => void;
  setConnected: (connected: boolean) => void;
  history: (id: string, events: ChatEvent[], busy: boolean) => void;
  event: (id: string, event: ChatEvent) => void;
  setBusy: (id: string, busy: boolean) => void;
  setChanges: (id: string, files: ChatChange[]) => void;
  attach: (a: ChatAttachment) => void;
  detach: (key: string) => void;
  clearAttachments: () => void;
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

export function attachmentLabel(a: ChatAttachment): string {
  if (a.kind === 'file') return a.path;
  return `${a.path}:${a.fromLine}${a.toLine !== a.fromLine ? `-${a.toLine}` : ''}`;
}

/** The model to send: the one picked for this agent, if it still offers it. */
export function modelFor(agent: ChatAgentId, picked: Record<string, string>): string {
  const model = picked[agent];
  return model && CHAT_MODELS[agent].some((m) => m.id === model) ? model : DEFAULT_CHAT_MODEL;
}

export const useChatStore = create<ChatState>()(
  persist(
    (set) => ({
      status: null,
      agent: DEFAULT_CHAT_AGENT,
      modelByAgent: {},
      allowCommands: false,
      conversationByTarget: {},
      threads: {},
      changes: {},
      attachments: [],
      connected: false,
      setStatus: (status) => set({ status }),
      setAgent: (agent) => set({ agent }),
      setModel: (model) => set((s) => ({ modelByAgent: { ...s.modelByAgent, [s.agent]: model } })),
      setAllowCommands: (allowCommands) => set({ allowCommands }),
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
      setChanges: (id, files) => set((s) => ({ changes: { ...s.changes, [id]: files } })),
      attach: (a) =>
        set((s) => {
          const label = attachmentLabel(a);
          const key = `${a.kind}:${label}`;
          // The same file or lines again replaces the earlier one (its text may be newer).
          return {
            attachments: [...s.attachments.filter((x) => x.key !== key), { ...a, label, key }],
          };
        }),
      detach: (key) => set((s) => ({ attachments: s.attachments.filter((a) => a.key !== key) })),
      clearAttachments: () => set({ attachments: [] }),
      forget: (id) =>
        set((s) => {
          const threads = { ...s.threads };
          const changes = { ...s.changes };
          delete threads[id];
          delete changes[id];
          return { threads, changes };
        }),
    }),
    {
      name: 'stark.friday.chat',
      version: 2,
      // Conversations live on the server; only which one is open and the choices are kept.
      partialize: (s) => ({
        agent: s.agent,
        modelByAgent: s.modelByAgent,
        allowCommands: s.allowCommands,
        conversationByTarget: s.conversationByTarget,
      }),
      migrate: (old) => {
        const o = (old ?? {}) as { conversationByTarget?: Record<string, string> };
        return {
          agent: DEFAULT_CHAT_AGENT,
          modelByAgent: {},
          allowCommands: false,
          conversationByTarget: o.conversationByTarget ?? {},
        };
      },
    },
  ),
);

/** Events grouped for display: a tool call with its result. */
export type ChatItem =
  | { kind: 'user'; text: string; key: string; attachments: string[] }
  | { kind: 'text'; text: string; key: string }
  | {
      kind: 'tool';
      key: string;
      name: string;
      input: Record<string, unknown>;
      result: { ok: boolean; output: string } | null;
    }
  | { kind: 'denied'; key: string; tools: { name: string; detail: string }[] }
  | { kind: 'done'; key: string; costUsd: number | null; error: string | null }
  | { kind: 'error'; key: string; message: string };

export function chatItems(events: ChatEvent[]): ChatItem[] {
  const items: ChatItem[] = [];
  const tools = new Map<string, Extract<ChatItem, { kind: 'tool' }>>();
  events.forEach((e, i) => {
    const key = String(i);
    switch (e.kind) {
      case 'user':
        items.push({ kind: 'user', text: e.text, key, attachments: e.attachments ?? [] });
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
      case 'denied':
        items.push({ kind: 'denied', key, tools: e.tools });
        break;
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
