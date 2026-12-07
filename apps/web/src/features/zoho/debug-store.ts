import type { DebugBreakpoint, DebugKind, DebugSessionInfo } from '@jarvis/shared';
import { create } from 'zustand';
import { useShallow } from 'zustand/react/shallow';
import { notify } from '@/lib/notify';
import { errorMessage } from '@/lib/errors';
import {
  claimNextSession,
  claimSession,
  jsRequest,
  launchedHere,
  sendDebug,
  useDebugServerStore,
} from '../debug/debug-client';
import { debugRequest as zohoDebugRequest, sendZoho } from './zoho-client';
import { openAbsolute } from './zoho-editor';
import { useZohoStore } from './zoho-store';

/*
 * The debugger's view state in the browser, for every kind of session: Java (from Zoho
 * Services) and JavaScript (F.R.I.D.A.Y.'s own debugger). Call stacks, the selected
 * frame, watches; requests go to whichever debugger runs the session.
 */

export interface DebugFrame {
  id: number;
  name: string;
  line: number;
  column: number;
  /** A file on disk, or null when the debugger has the source only (a library, Node's own). */
  path: string | null;
  sourceName: string | null;
  /** A `jdt://` class or the debugger's source handle, for frames that are not files. */
  sourceUri?: string;
  sourceReference?: number;
  subtle?: boolean;
}

export interface DebugThread {
  id: number;
  name: string;
  frames: DebugFrame[] | null;
}

interface DebugUiState {
  /** The session the toolbar and console act on. */
  focused: string | null;
  threads: Record<string, DebugThread[]>;
  selected: { session: string; threadId: number; frame: DebugFrame } | null;
  /** Where each paused session is (its top frame), shown apart from the selected frame. */
  top: Record<string, { path: string | null; line: number; frameId: number }>;
  /** Watch expressions (kept for the browser session, like VS Code's per workspace). */
  watches: string[];
  focus: (session: string | null) => void;
  /** Loads the stopped thread's stack; `reveal` focuses it and opens its code. */
  loadStack: (session: string, threadId?: number, reveal?: boolean) => Promise<void>;
  selectFrame: (session: string, threadId: number, frame: DebugFrame) => void;
  clear: (session: string) => void;
  addWatch: (expression: string) => void;
  removeWatch: (index: number) => void;
  editWatch: (index: number, expression: string) => void;
}

interface DapFrame {
  id: number;
  name: string;
  line: number;
  column: number;
  source?: { path?: string; name?: string; sourceReference?: number };
  presentationHint?: string;
}

const isFile = (p: string | undefined) => !!p && (p.startsWith('/') || /^[A-Za-z]:[\\/]/.test(p));

export function toFrame(f: DapFrame): DebugFrame {
  const p = f.source?.path;
  return {
    id: f.id,
    name: f.name,
    line: f.line,
    column: f.column,
    path: isFile(p) ? p! : null,
    sourceName: f.source?.name ?? null,
    ...(p && !isFile(p) ? { sourceUri: p } : {}),
    ...(f.source?.sourceReference ? { sourceReference: f.source.sourceReference } : {}),
    ...(f.presentationHint === 'subtle' ? { subtle: true } : {}),
  };
}

// ── Sessions of every debugger ──────────────────────────────────────────────

const withKind = (s: DebugSessionInfo): DebugSessionInfo => (s.kind ? s : { ...s, kind: 'java' });

export function allSessions(): DebugSessionInfo[] {
  return [
    ...useZohoStore.getState().debugSessions.map(withKind),
    ...useDebugServerStore.getState().sessions,
  ];
}

/** Every debug session (Java and JavaScript), for the views. */
export function useDebugSessions(): DebugSessionInfo[] {
  const java = useZohoStore(useShallow((s) => s.debugSessions));
  const js = useDebugServerStore(useShallow((s) => s.sessions));
  return [...java.map(withKind), ...js];
}

export function sessionInfo(id: string): DebugSessionInfo | undefined {
  return allSessions().find((s) => s.id === id);
}

const isJs = (id: string) => useDebugServerStore.getState().sessions.some((s) => s.id === id);

/** A Debug Adapter Protocol request to a session (stack, variables, evaluate…). */
export function sessionRequest<T = Record<string, unknown>>(
  session: string,
  command: string,
  args: Record<string, unknown>,
): Promise<T> {
  if (isJs(session)) return jsRequest<T>(session, command, args);
  return zohoDebugRequest<T>(session, command as Parameters<typeof zohoDebugRequest>[1], args);
}

// ── The view state ──────────────────────────────────────────────────────────

const WATCHES_KEY = 'stark.debug.watches';
const savedWatches = (): string[] => {
  try {
    const v = JSON.parse(sessionStorage.getItem(WATCHES_KEY) ?? '[]') as unknown;
    return Array.isArray(v) ? v.map(String) : [];
  } catch {
    return [];
  }
};
const saveWatches = (w: string[]) => {
  try {
    sessionStorage.setItem(WATCHES_KEY, JSON.stringify(w));
  } catch {
    // Not kept.
  }
};

export const useDebugStore = create<DebugUiState>()((set, get) => ({
  focused: null,
  threads: {},
  selected: null,
  top: {},
  watches: savedWatches(),
  focus: (focused) => set({ focused }),
  selectFrame: (session, threadId, frame) => {
    if (isJs(session)) claimSession(session);
    set({ selected: { session, threadId, frame }, focused: session });
    // Every selection (a new pause, a click in the call stack) shows its code.
    void openFrameSource(session, frame);
  },
  clear: (session) =>
    set((s) => {
      const { [session]: _gone, ...threads } = s.threads;
      const { [session]: _top, ...top } = s.top;
      return {
        threads,
        top,
        selected: s.selected?.session === session ? null : s.selected,
        focused: s.focused === session ? null : s.focused,
      };
    }),
  addWatch: (expression) => {
    const watches = [...get().watches, expression];
    saveWatches(watches);
    set({ watches });
  },
  removeWatch: (index) => {
    const watches = get().watches.filter((_, i) => i !== index);
    saveWatches(watches);
    set({ watches });
  },
  editWatch: (index, expression) => {
    const watches = get().watches.map((w, i) => (i === index ? expression : w));
    saveWatches(watches);
    set({ watches });
  },
  loadStack: async (session, threadId, reveal = true) => {
    const { threads } = await sessionRequest<{ threads?: { id: number; name: string }[] }>(
      session,
      'threads',
      {},
    );
    const list: DebugThread[] = (threads ?? []).map((t) => ({
      id: t.id,
      name: t.name,
      frames: null,
    }));
    const stoppedId = threadId ?? list[0]?.id;
    const target = list.find((t) => t.id === stoppedId);
    if (target) {
      const st = await sessionRequest<{ stackFrames?: DapFrame[] }>(session, 'stackTrace', {
        threadId: target.id,
        startFrame: 0,
        levels: 200,
      });
      target.frames = (st.stackFrames ?? []).map(toFrame);
    }
    // The stopped thread first, like VS Code's call stack.
    list.sort((a, b) => (a.id === stoppedId ? -1 : b.id === stoppedId ? 1 : 0));
    const first = target?.frames?.[0];
    set((s) => ({
      threads: { ...s.threads, [session]: list },
      top: first
        ? { ...s.top, [session]: { path: first.path, line: first.line, frameId: first.id } }
        : s.top,
    }));
    // The first frame with code of yours (not Node's own or a library without source).
    const shown =
      target?.frames?.find((f) => f.path && !f.subtle) ??
      target?.frames?.find((f) => f.path) ??
      target?.frames?.[0];
    if (!shown || !target) return;
    if (reveal) get().selectFrame(session, target.id, shown);
    else if (!get().selected) set({ selected: { session, threadId: target.id, frame: shown } });
  },
}));

/** Loads another thread's frames (expanding it in the call stack). */
export async function loadThreadFrames(session: string, threadId: number) {
  const st = await sessionRequest<{ stackFrames?: DapFrame[] }>(session, 'stackTrace', {
    threadId,
    startFrame: 0,
    levels: 200,
  });
  useDebugStore.setState((s) => ({
    threads: {
      ...s.threads,
      [session]: (s.threads[session] ?? []).map((t) =>
        t.id === threadId ? { ...t, frames: (st.stackFrames ?? []).map(toFrame) } : t,
      ),
    },
  }));
}

/**
 * Opens a frame's code: its file, or (a library class, Node's own module) the source the
 * debugger has, saved read-only. Returns the path opened.
 */
export async function openFrameSource(session: string, frame: DebugFrame): Promise<string | null> {
  let file = frame.path;
  if (!file && (frame.sourceUri || frame.sourceReference)) {
    try {
      const r = await sessionRequest<{ path?: string }>(session, 'stark/saveSource', {
        ...(frame.sourceUri ? { path: frame.sourceUri } : {}),
        ...(frame.sourceReference ? { sourceReference: frame.sourceReference } : {}),
        name: frame.sourceName ?? '',
      });
      file = r.path ?? null;
    } catch (error) {
      notify('info', `The source of ${frame.sourceName ?? frame.name} is not available`, {
        description: errorMessage(error),
      });
      return null;
    }
  }
  if (!file) {
    notify('info', `No source for ${frame.name}`);
    return null;
  }
  // Remember it, so the paused line shows there too.
  const resolved = file;
  useDebugStore.setState((s) => {
    const fix = (f: DebugFrame) => (f.id === frame.id && !f.path ? { ...f, path: resolved } : f);
    return {
      threads: {
        ...s.threads,
        [session]: (s.threads[session] ?? []).map((t) => ({
          ...t,
          frames: t.frames?.map(fix) ?? null,
        })),
      },
      selected:
        s.selected?.session === session && s.selected.frame.id === frame.id
          ? { ...s.selected, frame: fix(s.selected.frame) }
          : s.selected,
      top:
        s.top[session]?.frameId === frame.id
          ? { ...s.top, [session]: { ...s.top[session]!, path: resolved } }
          : s.top,
    };
  });
  await openAbsolute(file, frame.line - 1, Math.max(0, frame.column - 1));
  return file;
}

// ── Breakpoints (F.R.I.D.A.Y.'s, for every debugger) ───────────────────────

export function breakpointsOf(file: string): DebugBreakpoint[] {
  return useDebugServerStore.getState().breakpoints[file] ?? [];
}

/** Toggles a breakpoint on a 1-based line of a file (absolute path). */
export function toggleBreakpoint(file: string, line: number) {
  const list = breakpointsOf(file);
  const exists = list.some((b) => b.line === line);
  const next = exists ? list.filter((b) => b.line !== line) : [...list, { line, enabled: true }];
  setFileBreakpoints(file, next);
}

/** Sets (or, with all fields empty, keeps plain) one breakpoint's condition, hit count, log message. */
export function editBreakpoint(
  file: string,
  line: number,
  edit: { condition?: string; hitCondition?: string; logMessage?: string },
) {
  const list = breakpointsOf(file);
  const plain = (b: DebugBreakpoint) => ({ line: b.line, enabled: b.enabled });
  const next = { line, enabled: true, ...trimmed(edit) };
  const others = list.filter((b) => b.line !== line);
  setFileBreakpoints(file, [...others.map((b) => ({ ...plain(b), ...trimmed(b) })), next]);
}

function trimmed(e: { condition?: string; hitCondition?: string; logMessage?: string }) {
  return {
    ...(e.condition?.trim() ? { condition: e.condition.trim() } : {}),
    ...(e.hitCondition?.trim() ? { hitCondition: e.hitCondition.trim() } : {}),
    ...(e.logMessage?.trim() ? { logMessage: e.logMessage.trim() } : {}),
  };
}

export function setFileBreakpoints(file: string, list: DebugBreakpoint[]) {
  // Shown at once; the server answers with the list and what each debugger said.
  useDebugServerStore.setState((s) => {
    const breakpoints = { ...s.breakpoints };
    if (list.length) breakpoints[file] = list;
    else delete breakpoints[file];
    return { breakpoints };
  });
  sendDebug({
    t: 'setBreakpoints',
    path: file,
    breakpoints: list.map((b) => ({
      line: b.line,
      enabled: b.enabled,
      ...trimmed(b),
    })),
  });
}

export function setExceptionFilters(kind: DebugKind, filters: string[]) {
  useDebugServerStore.setState((s) => ({
    exceptionFilters: { ...s.exceptionFilters, [kind]: filters },
  }));
  sendDebug({ t: 'exceptionFilters', kind, filters });
}

// ── Actions ─────────────────────────────────────────────────────────────────

export type DebugActionName =
  'continue' | 'next' | 'stepIn' | 'stepOut' | 'pause' | 'stop' | 'restart' | 'hotCodeReplace';

export function debugAction(session: string, action: DebugActionName) {
  const sel = useDebugStore.getState().selected;
  const threadId = sel?.session === session ? sel.threadId : undefined;
  if (isJs(session)) {
    if (action === 'restart') claimNextSession();
    sendDebug({ t: 'action', session, action, ...(threadId !== undefined ? { threadId } : {}) });
    return;
  }
  sendZoho({ t: 'debugAction', session, action, ...(threadId !== undefined ? { threadId } : {}) });
}

/**
 * The session the debug keys act on: the focused one, if it is Java or this page started
 * or picked it. A key pressed in another tab does not step someone else's session.
 */
export function keySession(): DebugSessionInfo | undefined {
  const s = focusedSession();
  if (!s || !isJs(s.id)) return s;
  return launchedHere(s.id) ? s : undefined;
}

/** The session the toolbar, keys and console act on. */
export function focusedSession(): DebugSessionInfo | undefined {
  const sessions = allSessions().filter((s) => s.state !== 'ended');
  const focused = useDebugStore.getState().focused;
  return sessions.find((s) => s.id === focused) ?? sessions[0];
}

/** Eclipse's Run to Line (Ctrl+R): continues to a line of a file. */
export async function runToLine(file: string, line: number): Promise<void> {
  const session = focusedSession();
  if (!session || session.state !== 'stopped') {
    notify('info', 'Run to Line works while the program is paused');
    return;
  }
  try {
    await sessionRequest(session.id, 'stark/runToLine', { path: file, line });
  } catch (error) {
    notify('warning', 'Could not run to that line', { description: errorMessage(error) });
  }
}

/** Eclipse's Drop to Frame: runs the frame again from its start. */
export async function restartFrame(session: string, frame: DebugFrame): Promise<void> {
  try {
    await sessionRequest(session, 'restartFrame', { frameId: frame.id });
  } catch (error) {
    notify('warning', 'Could not drop to that frame', { description: errorMessage(error) });
  }
}
