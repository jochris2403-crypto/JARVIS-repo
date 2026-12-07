import type { TerminalServerMessage } from '@jarvis/shared';
import { FitAddon } from '@xterm/addon-fit';
import { SearchAddon } from '@xterm/addon-search';
import { Unicode11Addon } from '@xterm/addon-unicode11';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { Terminal, type ITheme } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import { terminalSocketUrl } from '@/api/terminal';
import { notify } from '@/lib/notify';
import { isMac } from '@/lib/utils';
import { selectFridayTarget, useEdithStore } from '../../edith/edith-store';
import { useFridayStore } from '../friday-store';
import { bannerText } from './banner';
import { editingKeySequence } from './terminal-keys';
import { createResolver, findFileLinks, shellQuote } from './terminal-links';
import { PATH_DRAG_TYPE, registerController } from './terminal-io';
import { setSessionGoneHandler, useTerminalStore } from './terminal-store';
import { names } from '@/lib/names';

/** Asks the panel to confirm a multi-line paste; resolves with the user's answer. */
export type PasteGuard = (text: string) => Promise<boolean>;

interface Live {
  id: string;
  term: Terminal;
  fit: FitAddon;
  search: SearchAddon;
  /** Element xterm renders into; moved between containers, never re-created. */
  host: HTMLDivElement;
  ws: WebSocket | null;
  /** Keystrokes typed (or sent by Protocols / Claude) before the socket opened. */
  queued: string[];
  disposed: boolean;
  retries: number;
  /** The greeting is still to print before the first output. */
  banner: boolean;
  pasteGuard: PasteGuard | null;
  /** A shell opened in this page takes the focus when it first appears. */
  focusOnAttach: boolean;
  onFind: (() => void) | null;
  unregister: () => void;
}

const lives = new Map<string, Live>();

setSessionGoneHandler((id) => disposeLive(id));

// ── Theme ───────────────────────────────────────────────────────────────────

const probe = (() => {
  let ctx: CanvasRenderingContext2D | null = null;
  return (color: string): string | null => {
    ctx ??= document.createElement('canvas').getContext('2d', { willReadFrequently: true });
    if (!ctx || !color) return null;
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = '#000';
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, 1, 1);
    const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
    return `#${[r, g, b].map((v) => (v ?? 0).toString(16).padStart(2, '0')).join('')}`;
  };
})();

/** CSS colour tokens resolved to hex, which xterm understands. */
function token(name: string, fallback: string): string {
  const raw = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return probe(raw) ?? fallback;
}

export function currentTheme(): ITheme {
  const dark = document.documentElement.dataset.mode !== 'light';
  const bg = token('--bg', dark ? '#0a0c0f' : '#f6f7f9');
  const fg = token('--fg', dark ? '#e4e8ee' : '#10151b');
  const accent = token('--accent', '#3ab8f0');
  const red = token('--danger', '#f0686a');
  const green = token('--success', '#3ecf8e');
  const yellow = token('--warning', '#f0b545');
  const muted = token('--fg-subtle', '#5d6774');
  return {
    background: bg,
    foreground: fg,
    cursor: accent,
    cursorAccent: bg,
    selectionBackground: `${accent}55`,
    scrollbarSliderBackground: `${muted}40`,
    scrollbarSliderHoverBackground: `${muted}80`,
    black: dark ? '#20262e' : '#3b4048',
    red,
    green,
    yellow,
    blue: accent,
    magenta: dark ? '#c792ea' : '#9a3fb8',
    cyan: dark ? '#56d4dd' : '#0f8a94',
    white: dark ? '#c9d1d9' : '#5c6470',
    brightBlack: muted,
    brightRed: red,
    brightGreen: green,
    brightYellow: yellow,
    brightBlue: token('--accent-strong', accent),
    brightMagenta: dark ? '#dcb1ff' : '#b04fd1',
    brightCyan: dark ? '#7ee8ee' : '#11a3ae',
    brightWhite: dark ? '#ffffff' : '#10151b',
  };
}

/** Re-reads the theme into every terminal (after a theme switch). */
export function applyThemeToAll() {
  const theme = currentTheme();
  for (const live of lives.values()) live.term.options.theme = theme;
}

export function applyFontSizeToAll(size: number) {
  for (const live of lives.values()) {
    live.term.options.fontSize = size;
    if (live.host.isConnected) fitLive(live);
  }
}

// ── Sessions ────────────────────────────────────────────────────────────────

function fitLive(live: Live) {
  if (!live.host.isConnected || live.host.clientWidth === 0) return;
  try {
    live.fit.fit();
  } catch {
    // The terminal has no renderer yet.
  }
}

function sendFrame(live: Live, frame: { t: string; [key: string]: unknown }) {
  const data = JSON.stringify(frame);
  if (live.ws?.readyState === WebSocket.OPEN) live.ws.send(data);
  // Input is kept until the shell is reachable; sizes are sent again on open anyway.
  else if (frame.t === 'in' && live.queued.length < 1000) live.queued.push(data);
}

function formatDuration(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m}m ${s % 60}s` : `${Math.floor(m / 60)}h ${m % 60}m`;
}

function handleFrame(live: Live, message: TerminalServerMessage) {
  const store = useTerminalStore.getState();
  switch (message.t) {
    case 'replay':
      // A reattach replays everything kept: start from a clean screen.
      live.term.reset();
      if (live.banner) {
        live.banner = false;
        // Built now that the terminal knows its width.
        fitLive(live);
        live.term.write(greetingFor(live.term.cols));
      }
      if (message.d) {
        // Replay at the width the output was written for, then reflow to this panel.
        if (message.cols !== live.term.cols || message.rows !== live.term.rows) {
          live.term.resize(message.cols, message.rows);
        }
        live.term.write(message.d, () => fitLive(live));
      }
      return;
    case 'out':
      live.term.write(message.d);
      return;
    case 'state':
      store.setRuntime(live.id, { process: message.process, busy: message.busy });
      return;
    case 'done': {
      // Something may have changed files or the repository: let E.D.I.T.H. and the editor catch up.
      const edith = useEdithStore.getState();
      useEdithStore.setState({ version: edith.version + 1 });
      void edith.refreshStatus({ quiet: true });
      const watching =
        document.hasFocus() && live.host.isConnected && live.host.contains(document.activeElement);
      if (message.ms >= store.notifyAfterSeconds * 1000 && !watching) {
        const name = store.names[live.id];
        notify('success', `${message.process} finished in ${formatDuration(message.ms)}`, {
          description: name
            ? `In the terminal “${name}”`
            : `In the ${names().module('friday')} terminal`,
        });
      }
      return;
    }
    case 'exit':
      store.setRuntime(live.id, { exitCode: message.code, busy: false });
      live.term.write(`\r\n\x1b[2m[Process exited with code ${message.code}]\x1b[0m\r\n`);
      return;
  }
}

function greetingFor(cols: number): string {
  const edith = useEdithStore.getState();
  const repo = edith.repos.find((r) => r.id === selectFridayTarget(edith)?.repoId);
  const shell = (useTerminalStore.getState().info?.shell ?? '').split('/').pop() || 'shell';
  return bannerText({
    repo: repo?.name ?? 'repository',
    branch: edith.status?.branch ?? null,
    shell,
    cols,
    accent: token('--accent', '#3ab8f0'),
    accent2: '#c792ea',
  });
}

function connect(live: Live) {
  if (live.disposed) return;
  const ws = new WebSocket(terminalSocketUrl(live.id));
  live.ws = ws;
  const store = useTerminalStore.getState();
  store.setRuntime(live.id, { status: live.retries ? 'reconnecting' : 'connecting' });
  ws.onopen = () => {
    live.retries = 0;
    useTerminalStore.getState().setRuntime(live.id, { status: 'open' });
    fitLive(live);
    sendFrame(live, { t: 'resize', cols: live.term.cols, rows: live.term.rows });
    for (const data of live.queued.splice(0)) ws.send(data);
  };
  ws.onmessage = (event) => {
    try {
      handleFrame(live, JSON.parse(String(event.data)) as TerminalServerMessage);
    } catch {
      // Ignore a malformed frame.
    }
  };
  ws.onclose = (event) => {
    if (live.disposed || live.ws !== ws) return;
    live.ws = null;
    // 4000: closed on purpose. Otherwise retry a few times (server restart, network blip).
    if (event.code === 4000 || event.code === 4004 || live.retries >= 4) {
      void markGoneIfMissing(live);
      return;
    }
    live.retries++;
    useTerminalStore.getState().setRuntime(live.id, { status: 'reconnecting' });
    setTimeout(() => connect(live), 400 * 2 ** live.retries);
  };
}

async function markGoneIfMissing(live: Live) {
  const info = await useTerminalStore.getState().refreshInfo();
  if (info && !info.sessions.some((s) => s.id === live.id)) {
    useTerminalStore.getState().setRuntime(live.id, { status: 'gone' });
  } else if (!live.disposed) {
    live.retries = 0;
    setTimeout(() => connect(live), 1500);
  }
}

/** Opens a file reference from the output in the editor. */
function linkProvider(term: Terminal) {
  let resolver: { files: unknown; root: unknown; fn: (s: string) => string | null } | null = null;
  const resolve = (candidate: string) => {
    const files = useFridayStore.getState().files?.list ?? [];
    const root = useEdithStore.getState().status?.root ?? null;
    if (!resolver || resolver.files !== files || resolver.root !== root) {
      resolver = { files, root, fn: createResolver(files, root) };
    }
    return resolver.fn(candidate);
  };
  return term.registerLinkProvider({
    provideLinks(y, callback) {
      const line = term.buffer.active.getLine(y - 1);
      if (!line) return callback(undefined);
      const text = line.translateToString(true);
      const links = findFileLinks(text, resolve);
      callback(
        links.map((link) => ({
          range: { start: { x: link.start + 1, y }, end: { x: link.end, y } },
          text: text.slice(link.start, link.end),
          decorations: { pointerCursor: true, underline: true },
          activate: () => {
            void useFridayStore
              .getState()
              .open(link.path, link.line ? { line: link.line, column: link.column } : undefined);
          },
        })),
      );
    },
  });
}

/** Keys the terminal keeps from the browser, and the ones it handles itself. */
function keyHandler(live: Live) {
  return (event: KeyboardEvent): boolean => {
    if (event.type !== 'keydown') return true;
    const mod = isMac ? event.metaKey : event.ctrlKey;
    const store = useTerminalStore.getState();
    const stop = () => {
      event.preventDefault();
      event.stopPropagation();
      return false;
    };
    const sequence = editingKeySequence(event, isMac);
    if (sequence) {
      sendFrame(live, { t: 'in', d: sequence });
      live.term.scrollToBottom();
      return stop();
    }
    // Find in the output.
    if (mod && !event.altKey && !event.shiftKey && event.code === 'KeyF') {
      live.onFind?.();
      return stop();
    }
    // Clear: ⌘K on macOS, Ctrl+Shift+K elsewhere.
    if (
      event.code === 'KeyK' &&
      (isMac ? event.metaKey && !event.shiftKey : event.ctrlKey && event.shiftKey)
    ) {
      live.term.clear();
      return stop();
    }
    // Text size.
    if (mod && !event.altKey && (event.code === 'Equal' || event.code === 'NumpadAdd')) {
      store.setFontSize(store.fontSize + 1);
      return stop();
    }
    if (mod && !event.altKey && (event.code === 'Minus' || event.code === 'NumpadSubtract')) {
      store.setFontSize(store.fontSize - 1);
      return stop();
    }
    if (mod && !event.altKey && event.code === 'Digit0') {
      store.setFontSize(12);
      return stop();
    }
    // Copy on Windows / Linux (Ctrl+C stays the shell's interrupt).
    if (!isMac && event.ctrlKey && event.shiftKey && event.code === 'KeyC') {
      const selection = live.term.getSelection();
      if (selection) void navigator.clipboard?.writeText(selection);
      return stop();
    }
    return true;
  };
}

function createLive(id: string): Live {
  const store = useTerminalStore.getState();
  const host = document.createElement('div');
  host.className = 'stark-terminal-host';
  host.dataset.terminal = id;
  const term = new Terminal({
    allowProposedApi: true,
    fontFamily:
      getComputedStyle(document.documentElement).getPropertyValue('--font-mono') || 'monospace',
    fontSize: store.fontSize,
    lineHeight: 1.15,
    cursorBlink: true,
    cursorStyle: 'bar',
    scrollback: 5000,
    macOptionIsMeta: false,
    macOptionClickForcesSelection: true,
    rightClickSelectsWord: true,
    theme: currentTheme(),
  });
  const fit = new FitAddon();
  const search = new SearchAddon();
  term.loadAddon(fit);
  term.loadAddon(search);
  term.loadAddon(new Unicode11Addon());
  term.unicode.activeVersion = '11';
  term.loadAddon(
    new WebLinksAddon((event, uri) => {
      event.preventDefault();
      window.open(uri, '_blank', 'noopener,noreferrer');
    }),
  );
  term.open(host);

  const live: Live = {
    id,
    term,
    fit,
    search,
    host,
    ws: null,
    queued: [],
    disposed: false,
    retries: 0,
    banner: !!(store.fresh[id] && store.bootBanner),
    pasteGuard: null,
    focusOnAttach: !!store.fresh[id],
    onFind: null,
    unregister: () => {},
  };

  linkProvider(term);
  term.attachCustomKeyEventHandler(keyHandler(live));
  term.onData((d) => sendFrame(live, { t: 'in', d }));
  term.onResize(({ cols, rows }) => sendFrame(live, { t: 'resize', cols, rows }));

  // Multi-line pastes ask first: a stray newline runs a command.
  host.addEventListener(
    'paste',
    (event) => {
      const text = event.clipboardData?.getData('text/plain') ?? '';
      if (!live.pasteGuard || !text.replace(/\r?\n$/, '').includes('\n')) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      void live.pasteGuard(text).then((ok) => {
        if (ok) term.paste(text);
        term.focus();
      });
    },
    { capture: true },
  );
  // Files dragged from the explorer type their path.
  host.addEventListener('dragover', (event) => {
    if (event.dataTransfer?.types.includes(PATH_DRAG_TYPE)) {
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
    }
  });
  host.addEventListener('drop', (event) => {
    const path = event.dataTransfer?.getData(PATH_DRAG_TYPE);
    if (!path) return;
    event.preventDefault();
    sendFrame(live, { t: 'in', d: shellQuote(path) + ' ' });
    term.focus();
  });

  live.unregister = registerController(id, {
    send: (data) => sendFrame(live, { t: 'in', d: data }),
    paste: (text) => term.paste(text),
    focus: () => term.focus(),
    clear: () => term.clear(),
    openFind: () => live.onFind?.(),
    hasFocus: () => host.contains(document.activeElement),
  });
  connect(live);
  return live;
}

/** The xterm for a session, created and connected on first use. */
export function getLive(id: string): Live {
  return lives.get(id) ?? (lives.set(id, createLive(id)), lives.get(id)!);
}

export function fit(id: string) {
  const live = lives.get(id);
  if (live) fitLive(live);
}

/** Called once the terminal is on screen. */
export function attached(id: string) {
  const live = lives.get(id);
  if (!live) return;
  fitLive(live);
  if (live.focusOnAttach) {
    live.focusOnAttach = false;
    live.term.focus();
  }
}

/**
 * Takes the terminal off screen; it stays alive and connected. Moving it to another
 * dock (which re-mounts it) keeps the keyboard focus where it was.
 */
export function detached(id: string, container: HTMLElement) {
  const live = lives.get(id);
  if (!live || live.host.parentElement !== container) return;
  if (live.host.contains(document.activeElement)) live.focusOnAttach = true;
  container.removeChild(live.host);
}

export function setPanelHooks(id: string, hooks: { paste: PasteGuard; find: () => void }) {
  const live = lives.get(id);
  if (!live) return;
  live.pasteGuard = hooks.paste;
  live.onFind = hooks.find;
}

export function searchTerminal(
  id: string,
  query: string,
  direction: 'next' | 'previous',
  options: { caseSensitive?: boolean; regex?: boolean } = {},
): boolean {
  const live = lives.get(id);
  if (!live || !query) return false;
  const opts = {
    ...options,
    decorations: {
      matchBackground: '#f0b54555',
      activeMatchBackground: '#f0b545',
      matchOverviewRuler: '#f0b545',
      activeMatchColorOverviewRuler: '#f0b545',
    },
  };
  return direction === 'next'
    ? live.search.findNext(query, opts)
    : live.search.findPrevious(query, opts);
}

export function clearSearch(id: string) {
  lives.get(id)?.search.clearDecorations();
}

export function disposeLive(id: string) {
  const live = lives.get(id);
  if (!live) return;
  live.disposed = true;
  live.unregister();
  live.ws?.close();
  live.term.dispose();
  live.host.remove();
  lives.delete(id);
}
