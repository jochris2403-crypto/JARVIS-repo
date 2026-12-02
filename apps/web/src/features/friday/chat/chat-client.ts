import type { ChatClientMessage, ChatServerMessage, ChatTarget } from '@jarvis/shared';
import { chatSocketUrl } from '@/api/chat';
import { keyOf, selectTarget, useEdithStore } from '../../edith/edith-store';
import { useChatStore } from './chat-store';

/**
 * The browser's end of the chat: one WebSocket for every conversation. It reconnects
 * by itself and re-attaches to the conversations it was showing.
 */
let socket: WebSocket | null = null;
let retry: ReturnType<typeof setTimeout> | null = null;
let users = 0;
const attached = new Set<string>();
const queue: ChatClientMessage[] = [];

function raw(message: ChatClientMessage) {
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
  else queue.push(message);
}

function connect() {
  if (socket || users === 0) return;
  const ws = new WebSocket(chatSocketUrl());
  socket = ws;
  ws.onopen = () => {
    useChatStore.getState().setConnected(true);
    for (const id of attached) ws.send(JSON.stringify({ t: 'attach', conversation: id }));
    for (const m of queue.splice(0)) ws.send(JSON.stringify(m));
  };
  ws.onmessage = (e) => {
    let m: ChatServerMessage;
    try {
      m = JSON.parse(String(e.data)) as ChatServerMessage;
    } catch {
      return;
    }
    const store = useChatStore.getState();
    if (m.t === 'history') store.history(m.conversation, m.events, m.busy);
    else if (m.t === 'event') store.event(m.conversation, m.event);
    else if (m.t === 'busy') store.setBusy(m.conversation, m.busy);
  };
  ws.onclose = () => {
    if (socket !== ws) return;
    socket = null;
    useChatStore.getState().setConnected(false);
    if (users > 0) retry = setTimeout(connect, 1500);
  };
}

/** Keeps the socket open while the chat panel is shown. Returns the release. */
export function holdChatSocket(): () => void {
  users++;
  connect();
  return () => {
    users--;
    if (users > 0) return;
    if (retry) clearTimeout(retry);
    retry = null;
    const ws = socket;
    socket = null;
    ws?.close();
    useChatStore.getState().setConnected(false);
  };
}

export function attach(conversation: string) {
  if (attached.has(conversation)) return;
  attached.add(conversation);
  raw({ t: 'attach', conversation });
}

export function sendMessage(conversation: string, target: ChatTarget, model: string, text: string) {
  attach(conversation);
  useChatStore.getState().setBusy(conversation, true);
  raw({ t: 'send', conversation, target, model, text });
}

export function answerPermission(conversation: string, id: string, allow: boolean, always = false) {
  raw({ t: 'permission', conversation, id, allow, always });
}

export function stopTurn(conversation: string) {
  raw({ t: 'stop', conversation });
}

export function closeConversation(conversation: string) {
  attached.delete(conversation);
  raw({ t: 'close', conversation });
  useChatStore.getState().forget(conversation);
}

/** Starts a new conversation for the current repository (the old one is ended). */
export function newConversation() {
  const key = keyOf(selectTarget(useEdithStore.getState()));
  if (!key) return;
  const old = useChatStore.getState().conversationByTarget[key];
  if (old) closeConversation(old);
  useChatStore.getState().setConversation(key, crypto.randomUUID());
}
