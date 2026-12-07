import type { ZohoClientMessage, ZohoServerMessage, ZohoTreeNode } from '@jarvis/shared';
import { fetchZohoStatus, zohoSocketUrl } from '@/api/zoho';
import { appendConsole } from '../debug/debug-client';
import { useZohoStore } from './zoho-store';

/**
 * The browser's end of Zoho Services: one WebSocket that carries what the extension
 * shows and what the user does. It reconnects by itself while Zoho Services is on.
 */

type Effect = Extract<
  ZohoServerMessage,
  { t: 'notify' | 'openFile' | 'openTerminal' | 'showChannel' | 'revealView' }
>;

let socket: WebSocket | null = null;
let retry: ReturnType<typeof setTimeout> | null = null;
let wanted = false;
let seq = 0;
const queue: ZohoClientMessage[] = [];
const pendingChildren = new Map<
  string,
  { resolve: (nodes: ZohoTreeNode[]) => void; reject: (error: Error) => void }
>();
const pendingDebug = new Map<
  string,
  { resolve: (body: unknown) => void; reject: (error: Error) => void }
>();
const pendingJava = new Map<
  string,
  { resolve: (body: unknown) => void; reject: (error: Error) => void }
>();
const effectListeners = new Set<(effect: Effect) => void>();

export function onZohoEffect(listener: (effect: Effect) => void): () => void {
  effectListeners.add(listener);
  return () => effectListeners.delete(listener);
}

/** Whether the socket to Zoho Services is open. */
export function zohoConnected(): boolean {
  return socket?.readyState === WebSocket.OPEN;
}

export function sendZoho(message: ZohoClientMessage) {
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
  else if (wanted) queue.push(message);
}

/** A tree view's children, asked of the extension. */
export function treeChildren(view: string, parent: string): Promise<ZohoTreeNode[]> {
  const req = `c${++seq}`;
  return new Promise((resolve, reject) => {
    pendingChildren.set(req, { resolve, reject });
    sendZoho({ t: 'treeChildren', req, view, parent });
    setTimeout(() => {
      if (pendingChildren.delete(req)) reject(new Error('Zoho Services did not answer'));
    }, 60_000);
  });
}

type DebugCommand = Extract<ZohoClientMessage, { t: 'debugRequest' }>['command'];

/** A Debug Adapter Protocol request to a session (stack, variables, evaluate). */
export function debugRequest<T = Record<string, unknown>>(
  session: string,
  command: DebugCommand,
  args: Record<string, unknown>,
): Promise<T> {
  const req = `d${++seq}`;
  return new Promise<T>((resolve, reject) => {
    pendingDebug.set(req, { resolve: resolve as (b: unknown) => void, reject });
    sendZoho({ t: 'debugRequest', req, session, command, args });
    setTimeout(() => {
      if (pendingDebug.delete(req)) reject(new Error('The debugger did not answer'));
    }, 60_000);
  });
}

/** A Java language request (definition, references, call hierarchy…), answered by JDT LS. */
export function javaRequest<T = unknown>(method: string, params: unknown): Promise<T> {
  const req = `j${++seq}`;
  return new Promise<T>((resolve, reject) => {
    pendingJava.set(req, { resolve: resolve as (b: unknown) => void, reject });
    if (!zohoConnected()) {
      pendingJava.delete(req);
      reject(new Error('Turn on Zoho Services to use Java navigation'));
      return;
    }
    sendZoho({ t: 'javaRequest', req, method, params });
    setTimeout(() => {
      if (pendingJava.delete(req)) reject(new Error('The Java language server did not answer'));
    }, 45_000);
  });
}

function receive(message: ZohoServerMessage) {
  if (message.t === 'javaReply') {
    const waiting = pendingJava.get(message.req);
    if (!waiting) return;
    pendingJava.delete(message.req);
    if (message.error) waiting.reject(new Error(message.error));
    else waiting.resolve(message.body ?? null);
    return;
  }
  if (message.t === 'debugReply') {
    const waiting = pendingDebug.get(message.req);
    if (!waiting) return;
    pendingDebug.delete(message.req);
    if (message.error) waiting.reject(new Error(message.error));
    else waiting.resolve(message.body ?? {});
    return;
  }
  if (message.t === 'debugOutput') {
    // F.R.I.D.A.Y.'s Debug Console shows every debugger's output.
    appendConsole(message.text);
    return;
  }
  if (message.t === 'treeChildren') {
    const waiting = pendingChildren.get(message.req);
    if (!waiting) return;
    pendingChildren.delete(message.req);
    if (message.error) waiting.reject(new Error(message.error));
    else waiting.resolve(message.nodes);
    return;
  }
  if (
    message.t === 'notify' ||
    message.t === 'openFile' ||
    message.t === 'openTerminal' ||
    message.t === 'showChannel' ||
    message.t === 'revealView'
  ) {
    for (const listener of effectListeners) listener(message);
    return;
  }
  useZohoStore.getState().apply(message);
}

function connect() {
  if (socket || !wanted) return;
  const ws = new WebSocket(zohoSocketUrl());
  socket = ws;
  ws.onopen = () => {
    useZohoStore.getState().setConnected(true);
    for (const m of queue.splice(0)) ws.send(JSON.stringify(m));
  };
  ws.onmessage = (e) => {
    try {
      receive(JSON.parse(String(e.data)) as ZohoServerMessage);
    } catch {
      // Ignore a malformed frame.
    }
  };
  ws.onclose = () => {
    if (socket !== ws) return;
    socket = null;
    useZohoStore.getState().setConnected(false);
    for (const { reject } of pendingChildren.values()) reject(new Error('Disconnected'));
    pendingChildren.clear();
    for (const { reject } of pendingDebug.values()) reject(new Error('Disconnected'));
    pendingDebug.clear();
    if (wanted) retry = setTimeout(connect, 2000);
  };
}

/** Opens the socket (Zoho Services is on); closing it again when it is turned off. */
export function setZohoConnection(on: boolean) {
  wanted = on;
  if (on) {
    connect();
    return;
  }
  if (retry) clearTimeout(retry);
  retry = null;
  const ws = socket;
  socket = null;
  ws?.close();
  useZohoStore.getState().setConnected(false);
}

/** Reads the status and connects when Zoho Services is on (at start-up). */
export async function syncZohoConnection() {
  try {
    const status = await fetchZohoStatus();
    useZohoStore.getState().setStatus(status);
    setZohoConnection(status.available && status.enabled);
  } catch {
    // The server is not reachable; the health monitor reports it.
  }
}
