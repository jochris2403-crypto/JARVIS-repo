import type { TerminalInfo } from '@jarvis/shared';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { RepoTarget } from '@/api/git';
import * as api from '@/api/terminal';
import { notify } from '@/lib/notify';
import { keyOf, selectFridayTarget, useEdithStore } from '../../edith/edith-store';
import { useDockStore } from '../layout/dock-store';
import type { Protocol } from './protocols';
import { controllerOf, whenReady } from './terminal-io';

export interface TerminalRuntime {
  process: string;
  busy: boolean;
  exitCode: number | null;
  /** `gone`: the server no longer has this shell (it was restarted). */
  status: 'connecting' | 'open' | 'reconnecting' | 'gone';
}

interface TerminalState {
  info: TerminalInfo | null;
  infoError: string | null;
  /** Session ids per repository target (`repoId:worktree`). */
  tabs: Record<string, string[]>;
  active: Record<string, string | null>;
  /** Names given by the user. */
  names: Record<string, string>;
  /** Sessions created in this page, which print the greeting (not persisted). */
  fresh: Record<string, true>;
  runtime: Record<string, TerminalRuntime>;
  creating: boolean;
  fontSize: number;
  bootBanner: boolean;
  /** Commands that run longer than this tell you when they finish. */
  notifyAfterSeconds: number;
  /** Saved protocols per repository id. */
  protocols: Record<string, Protocol[]>;

  refreshInfo: () => Promise<TerminalInfo | null>;
  newTerminal: () => Promise<string | null>;
  close: (id: string) => Promise<void>;
  setActive: (id: string) => void;
  rename: (id: string, name: string) => void;
  setRuntime: (id: string, patch: Partial<TerminalRuntime>) => void;
  setFontSize: (size: number) => void;
  setBootBanner: (on: boolean) => void;
  setNotifyAfter: (seconds: number) => void;
  saveProtocol: (repoId: string, protocol: Omit<Protocol, 'id' | 'source'>) => void;
  removeProtocol: (repoId: string, id: string) => void;
}

const currentKey = () => keyOf(selectFridayTarget(useEdithStore.getState()));

/** The `newTerminal` request in progress, if any. */
let inflight: Promise<string | null> | null = null;

async function createSession(target: RepoTarget, key: string): Promise<string | null> {
  const set = useTerminalStore.setState;
  set({ creating: true });
  try {
    const session = await api.createTerminal(target, { cols: 100, rows: 30 });
    set((s) => ({
      tabs: { ...s.tabs, [key]: [...(s.tabs[key] ?? []), session.id] },
      active: { ...s.active, [key]: session.id },
      fresh: { ...s.fresh, [session.id]: true },
      runtime: {
        ...s.runtime,
        [session.id]: {
          process: session.process,
          busy: false,
          exitCode: null,
          status: 'connecting',
        },
      },
    }));
    return session.id;
  } catch (error) {
    notify('error', 'Could not open a terminal', {
      description: error instanceof Error ? error.message : String(error),
    });
    return null;
  } finally {
    set({ creating: false });
  }
}

/** Tells the disposer in the runtime module to drop a closed session's xterm. */
let onSessionGone: ((id: string) => void) | null = null;
export function setSessionGoneHandler(handler: (id: string) => void) {
  onSessionGone = handler;
}

export const useTerminalStore = create<TerminalState>()(
  persist(
    (set, get) => ({
      info: null,
      infoError: null,
      tabs: {},
      active: {},
      names: {},
      fresh: {},
      runtime: {},
      creating: false,
      fontSize: 12,
      bootBanner: true,
      notifyAfterSeconds: 10,
      protocols: {},

      refreshInfo: async () => {
        try {
          const info = await api.terminalInfo();
          // Drop tabs whose shells are gone (the server restarted, or they timed out).
          const alive = new Set(info.sessions.map((s) => s.id));
          set((s) => {
            const tabs: Record<string, string[]> = {};
            const active: Record<string, string | null> = {};
            for (const [key, ids] of Object.entries(s.tabs)) {
              const kept = ids.filter((id) => alive.has(id));
              if (kept.length) tabs[key] = kept;
              const was = s.active[key];
              active[key] = was && kept.includes(was) ? was : (kept[0] ?? null);
            }
            const runtime = { ...s.runtime };
            for (const session of info.sessions) {
              runtime[session.id] = {
                process: session.process,
                busy: session.busy,
                exitCode: session.exitCode,
                status: runtime[session.id]?.status ?? 'connecting',
              };
            }
            return { info, infoError: null, tabs, active, runtime };
          });
          return info;
        } catch (error) {
          set({ infoError: error instanceof Error ? error.message : String(error) });
          return null;
        }
      },

      newTerminal: () => {
        // A second request while one is starting (the panel and a shortcut at once) shares it.
        if (inflight) return inflight;
        const target = selectFridayTarget(useEdithStore.getState());
        const key = keyOf(target);
        if (!target || !key) return Promise.resolve(null);
        inflight = createSession(target, key).finally(() => {
          inflight = null;
        });
        return inflight;
      },

      close: async (id) => {
        set((s) => {
          const tabs: Record<string, string[]> = {};
          const active = { ...s.active };
          for (const [key, ids] of Object.entries(s.tabs)) {
            const i = ids.indexOf(id);
            const kept = ids.filter((x) => x !== id);
            if (kept.length) tabs[key] = kept;
            if (active[key] === id) active[key] = kept[Math.max(0, i - 1)] ?? null;
          }
          const { [id]: _r, ...runtime } = s.runtime;
          const { [id]: _n, ...names } = s.names;
          return { tabs, active, runtime, names };
        });
        onSessionGone?.(id);
        await api.closeTerminal(id).catch(() => undefined);
      },

      setActive: (id) => {
        const key = Object.entries(get().tabs).find(([, ids]) => ids.includes(id))?.[0];
        if (key) set((s) => ({ active: { ...s.active, [key]: id } }));
      },
      rename: (id, name) =>
        set((s) => {
          const names = { ...s.names };
          if (name.trim()) names[id] = name.trim().slice(0, 40);
          else delete names[id];
          return { names };
        }),
      setRuntime: (id, patch) =>
        set((s) => {
          const was = s.runtime[id];
          // Late frames from a closed session.
          if (!was) return s;
          return { runtime: { ...s.runtime, [id]: { ...was, ...patch } } };
        }),
      setFontSize: (fontSize) => set({ fontSize: Math.min(28, Math.max(9, Math.round(fontSize))) }),
      setBootBanner: (bootBanner) => set({ bootBanner }),
      setNotifyAfter: (notifyAfterSeconds) =>
        set({ notifyAfterSeconds: Math.min(3600, Math.max(1, Math.round(notifyAfterSeconds))) }),
      saveProtocol: (repoId, protocol) =>
        set((s) => ({
          protocols: {
            ...s.protocols,
            [repoId]: [
              ...(s.protocols[repoId] ?? []),
              { ...protocol, id: `custom:${crypto.randomUUID()}`, source: 'custom' },
            ],
          },
        })),
      removeProtocol: (repoId, id) =>
        set((s) => ({
          protocols: {
            ...s.protocols,
            [repoId]: (s.protocols[repoId] ?? []).filter((p) => p.id !== id),
          },
        })),
    }),
    {
      name: 'stark.friday.terminal',
      version: 1,
      partialize: (s) => ({
        tabs: s.tabs,
        active: s.active,
        names: s.names,
        fontSize: s.fontSize,
        bootBanner: s.bootBanner,
        notifyAfterSeconds: s.notifyAfterSeconds,
        protocols: s.protocols,
      }),
    },
  ),
);

/** The current repository's active terminal, if any. */
export function activeTerminalId(): string | null {
  const key = currentKey();
  return key ? (useTerminalStore.getState().active[key] ?? null) : null;
}

/** Resolves once no shell is being created (the panel may be opening one already). */
function creationSettled(): Promise<void> {
  if (!useTerminalStore.getState().creating) return Promise.resolve();
  return new Promise((resolve) => {
    const stop = useTerminalStore.subscribe((s) => {
      if (!s.creating) {
        stop();
        resolve();
      }
    });
  });
}

/** Shows the terminal and focuses the active shell, opening one if there is none. */
export async function focusTerminal(): Promise<string | null> {
  useDockStore.getState().setTerminalOpen(true);
  const store = useTerminalStore.getState();
  if (!store.info) await store.refreshInfo();
  if (!useTerminalStore.getState().info?.available) return null;
  await creationSettled();
  const id = activeTerminalId() ?? (await useTerminalStore.getState().newTerminal());
  if (!id) return null;
  (await whenReady(id))?.focus();
  return id;
}

/** Opens a new shell in the current repository and focuses it. */
export async function openNewTerminal(): Promise<void> {
  useDockStore.getState().setTerminalOpen(true);
  const store = useTerminalStore.getState();
  if (!store.info) await store.refreshInfo();
  if (!useTerminalStore.getState().info?.available) return;
  const id = await useTerminalStore.getState().newTerminal();
  if (id) (await whenReady(id))?.focus();
}

/** Types text into the active shell and runs it (Run selection, protocols). */
export async function runInTerminal(text: string, options: { run?: boolean } = {}): Promise<void> {
  const id = await focusTerminal();
  const controller = id ? (controllerOf(id) ?? (await whenReady(id))) : undefined;
  if (!controller) {
    const reason = useTerminalStore.getState().info?.reason;
    if (reason) notify('error', 'The terminal is not available', { description: reason });
    return;
  }
  const body = text.replace(/\r?\n$/, '');
  // Several lines go in as one paste, so the shell sees them together.
  if (body.includes('\n')) controller.paste(body);
  else controller.send(body);
  if (options.run !== false) controller.send('\r');
  controller.focus();
}

/**
 * Shows a shell the server started on its own (a Zoho Services task, like VS Code's
 * task terminals) as a tab of `repoId` (or of the current repository).
 */
export function adoptTerminal(
  session: string,
  repoId: string | null,
  name: string,
  focus: boolean,
) {
  const key = repoId ? `${repoId}:` : currentKey();
  if (!key) return;
  useTerminalStore.setState((s) => {
    const ids = s.tabs[key] ?? [];
    return {
      tabs: ids.includes(session) ? s.tabs : { ...s.tabs, [key]: [...ids, session] },
      active: focus || !s.active[key] ? { ...s.active, [key]: session } : s.active,
      names: { ...s.names, [session]: name.slice(0, 40) },
      runtime: s.runtime[session]
        ? s.runtime
        : {
            ...s.runtime,
            [session]: { process: name, busy: true, exitCode: null, status: 'connecting' },
          },
    };
  });
  if (focus) useDockStore.getState().setTerminalOpen(true);
}
