import {
  API_PREFIX,
  type DebugBreakpoint,
  type DebugClientMessage,
  type DebugKind,
  type DebugLaunch,
  type DebugServerMessage,
  type DebugSessionInfo,
} from '@jarvis/shared';
import { create } from 'zustand';
import { notify } from '@/lib/notify';

/*
 * The browser's end of F.R.I.D.A.Y.'s debugger: a WebSocket that is open while the IDE
 * is, whether Zoho Services is on or not. It carries every debugger's breakpoints, the
 * JavaScript sessions (Node.js, Chrome) and their output. Java sessions come over the
 * Zoho Services socket; `debug-store.ts` puts both together.
 */

const MAX_CONSOLE_LINES = 5000;

interface DebugServerState {
  connected: boolean;
  sessions: DebugSessionInfo[];
  breakpoints: Record<string, DebugBreakpoint[]>;
  exceptionFilters: Partial<Record<DebugKind, string[]>>;
  /** The Debug Console: every session's output and evaluated expressions. */
  console: string[];
}

export const useDebugServerStore = create<DebugServerState>()(() => ({
  connected: false,
  sessions: [],
  breakpoints: {},
  exceptionFilters: {},
  console: [],
}));

let partial = '';

/** Adds program output (which may end mid-line) or whole lines to the Debug Console. */
export function appendConsole(text: string, whole = false) {
  const chunk = whole ? `${partial ? '\n' : ''}${text}\n` : text;
  const all = partial + chunk;
  const parts = all.split(/\r?\n/);
  partial = parts.pop() ?? '';
  if (!parts.length) return;
  useDebugServerStore.setState((s) => {
    const lines = [...s.console, ...parts];
    return { console: lines.length > MAX_CONSOLE_LINES ? lines.slice(-MAX_CONSOLE_LINES) : lines };
  });
}

export function clearConsole() {
  partial = '';
  useDebugServerStore.setState({ console: [] });
}

let socket: WebSocket | null = null;
let retry: ReturnType<typeof setTimeout> | null = null;
let users = 0;
let seq = 0;
const queue: DebugClientMessage[] = [];
const pending = new Map<string, { resolve: (b: unknown) => void; reject: (e: Error) => void }>();

function url() {
  const scheme = location.protocol === 'https:' ? 'wss' : 'ws';
  return `${scheme}://${location.host}${API_PREFIX}/debug/socket`;
}

export function sendDebug(message: DebugClientMessage) {
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
  else queue.push(message);
}

function ask<T>(make: (req: string) => DebugClientMessage, timeoutMs = 60_000): Promise<T> {
  const req = `d${++seq}`;
  return new Promise<T>((resolve, reject) => {
    pending.set(req, { resolve: resolve as (b: unknown) => void, reject });
    sendDebug(make(req));
    setTimeout(() => {
      if (pending.delete(req)) reject(new Error('The debugger did not answer'));
    }, timeoutMs);
  });
}

/** A request to a JavaScript session (the DAP subset the views make). */
export function jsRequest<T = Record<string, unknown>>(
  session: string,
  command: string,
  args: Record<string, unknown>,
): Promise<T> {
  return ask<T>((req) => ({ t: 'request', req, session, command, args }));
}

// Sessions are the server's and every page lists them, but only the page that started
// one jumps to where it pauses: another tab or window is left where it is.
// Kept per tab across reloads (sessionStorage), so a refresh while paused still shows
// the paused line and the keys still step.
const MINE_KEY = 'stark.debug.mine';
const mine = new Set<string>(readMine());
let claims = 0;

function readMine(): string[] {
  try {
    const v: unknown = JSON.parse(sessionStorage.getItem(MINE_KEY) ?? '[]');
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function saveMine() {
  try {
    sessionStorage.setItem(MINE_KEY, JSON.stringify([...mine]));
  } catch {
    // Storage is full or off: ownership lasts until the page reloads.
  }
}

/** Marks a session as this page's (started here, or picked in its call stack). */
export function claimSession(id: string): void {
  if (mine.has(id)) return;
  mine.add(id);
  saveMine();
}

/** Forgets sessions that ended. */
function pruneMine(sessions: DebugSessionInfo[]) {
  const live = new Set(sessions.map((x) => x.id));
  let changed = false;
  for (const id of mine) {
    if (!live.has(id)) {
      mine.delete(id);
      changed = true;
    }
  }
  if (changed) saveMine();
}

/** Whether this page started or picked the session (a launch, attach or restart here). */
export function launchedHere(id: string): boolean {
  return mine.has(id);
}

/** The next new session is this page's (a restart from here starts a new one). */
export function claimNextSession(): void {
  claims++;
  setTimeout(() => {
    if (claims > 0) claims--;
  }, 30_000);
}

/** Starts a JavaScript session; resolves when it runs. */
export function launchDebug(config: DebugLaunch): Promise<DebugSessionInfo> {
  claimNextSession();
  return ask<DebugSessionInfo>((req) => ({ t: 'launch', req, config }), 120_000).then((info) => {
    claimSession(info.id);
    return info;
  });
}

function receive(m: DebugServerMessage) {
  switch (m.t) {
    case 'snapshot':
      useDebugServerStore.setState({
        sessions: m.snapshot.sessions,
        breakpoints: m.snapshot.breakpoints,
        exceptionFilters: m.snapshot.exceptionFilters,
      });
      pruneMine(m.snapshot.sessions);
      return;
    case 'sessions': {
      const known = new Set(useDebugServerStore.getState().sessions.map((x) => x.id));
      for (const x of m.sessions) {
        if (claims > 0 && !known.has(x.id) && !mine.has(x.id)) {
          claimSession(x.id);
          claims--;
        }
      }
      pruneMine(m.sessions);
      useDebugServerStore.setState({ sessions: m.sessions });
      return;
    }
    case 'breakpoints':
      useDebugServerStore.setState({ breakpoints: m.breakpoints });
      return;
    case 'exceptionFilters':
      useDebugServerStore.setState({ exceptionFilters: m.exceptionFilters });
      return;
    case 'output':
      appendConsole(m.text);
      return;
    case 'reply': {
      const waiting = pending.get(m.req);
      if (!waiting) return;
      pending.delete(m.req);
      if (m.error) waiting.reject(new Error(m.error));
      else waiting.resolve(m.body ?? {});
      return;
    }
    case 'notify':
      notify(m.level, 'Debugger', { description: m.message });
      return;
    default:
      return;
  }
}

function connect() {
  if (socket || users === 0) return;
  const ws = new WebSocket(url());
  socket = ws;
  ws.onopen = () => {
    useDebugServerStore.setState({ connected: true });
    for (const m of queue.splice(0)) ws.send(JSON.stringify(m));
  };
  ws.onmessage = (e) => {
    try {
      receive(JSON.parse(String(e.data)) as DebugServerMessage);
    } catch {
      // Ignore a malformed frame.
    }
  };
  ws.onclose = () => {
    if (socket !== ws) return;
    socket = null;
    useDebugServerStore.setState({ connected: false });
    for (const { reject } of pending.values()) reject(new Error('Disconnected'));
    pending.clear();
    if (users > 0) retry = setTimeout(connect, 2000);
  };
}

/** Keeps the socket open while something (the IDE) uses it; returns the release. */
export function startDebugConnection(): () => void {
  users++;
  connect();
  return () => {
    users = Math.max(0, users - 1);
    if (users > 0) return;
    if (retry) clearTimeout(retry);
    retry = null;
    const ws = socket;
    socket = null;
    ws?.close();
    useDebugServerStore.setState({ connected: false });
  };
}
