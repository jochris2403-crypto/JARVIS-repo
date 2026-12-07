import {
  ArrowDown,
  ArrowUp,
  CaseSensitive,
  Regex,
  RotateCcw,
  TerminalSquare,
  X,
} from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { cn } from '@/lib/utils';
import { useUiStore } from '@/stores/ui-store';
import { keyOf, selectFridayTarget, useEdithStore } from '../../edith/edith-store';
import { useFridayStore } from '../friday-store';
import { shortcutHint } from '../shortcuts';
import {
  applyFontSizeToAll,
  applyThemeToAll,
  clearSearch,
  attached,
  detached,
  fit,
  getLive,
  searchTerminal,
  setPanelHooks,
} from './terminal-runtime';
import { useTerminalStore, type TerminalRuntime } from './terminal-store';

const NO_TABS: string[] = [];

/** The terminal panel: a tab per shell of the current repository. Loaded on first open. */
export default function TerminalPanel() {
  const key = useEdithStore((s) => keyOf(selectFridayTarget(s)));
  const info = useTerminalStore((s) => s.info);
  const infoError = useTerminalStore((s) => s.infoError);
  const tabs = useTerminalStore((s) => (key ? s.tabs[key] : undefined)) ?? NO_TABS;
  const active = useTerminalStore((s) => (key ? (s.active[key] ?? null) : null));
  const creating = useTerminalStore((s) => s.creating);
  const fontSize = useTerminalStore((s) => s.fontSize);
  const theme = useUiStore((s) => s.theme);
  /** The repository whose shells were checked against the server. */
  const [syncedKey, setSyncedKey] = useState<string | null>(null);

  // Learn which shells still run on the server (after a reload), and the file list for links.
  useEffect(() => {
    let live = true;
    void useTerminalStore
      .getState()
      .refreshInfo()
      .then(() => {
        if (live) setSyncedKey(key);
      });
    void useFridayStore.getState().loadFiles();
    return () => {
      live = false;
    };
  }, [key]);

  // An empty panel opens a shell, as an IDE would.
  useEffect(() => {
    if (syncedKey === key && info?.available && key && tabs.length === 0 && !creating) {
      void useTerminalStore.getState().newTerminal();
    }
  }, [syncedKey, info, key, tabs.length, creating]);

  useEffect(() => applyFontSizeToAll(fontSize), [fontSize]);
  // The theme attribute changes in an effect of its own; read the colours after it.
  useEffect(() => {
    const frame = requestAnimationFrame(applyThemeToAll);
    return () => cancelAnimationFrame(frame);
  }, [theme]);

  if (infoError && !info) return <Message>Cannot reach the terminal service: {infoError}</Message>;
  if (!info) {
    return (
      <Message>
        <Spinner className="size-4" /> Starting the terminal…
      </Message>
    );
  }
  if (!info.available) {
    return (
      <Message>
        <TerminalSquare className="size-6 text-fg-subtle" />
        <span className="max-w-md text-center">{info.reason}</span>
      </Message>
    );
  }

  return (
    <div className="flex h-full flex-col bg-bg">
      <TabStrip tabs={tabs} active={active} />
      <div className="relative min-h-0 flex-1">
        {active ? (
          <TerminalView key={active} id={active} />
        ) : (
          <Message>
            <Spinner className="size-4" /> Opening a shell…
          </Message>
        )}
      </div>
    </div>
  );
}

function Message({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-2 bg-bg p-4 text-xs text-fg-muted">
      {children}
    </div>
  );
}

function tabTitle(runtime: TerminalRuntime | undefined, name: string | undefined, index: number) {
  if (name) return name;
  return `${index + 1}: ${runtime?.process || 'shell'}`;
}

function TabStrip({ tabs, active }: { tabs: string[]; active: string | null }) {
  const runtime = useTerminalStore((s) => s.runtime);
  const names = useTerminalStore((s) => s.names);
  const setActive = useTerminalStore((s) => s.setActive);
  const close = useTerminalStore((s) => s.close);
  const rename = useTerminalStore((s) => s.rename);
  const [editing, setEditing] = useState<string | null>(null);
  if (tabs.length === 0) return null;
  return (
    <div
      role="tablist"
      aria-label="Terminals"
      className="flex h-7 shrink-0 items-stretch gap-px overflow-x-auto border-b border-border bg-surface px-1"
    >
      {tabs.map((id, i) => {
        const rt = runtime[id];
        const title = tabTitle(rt, names[id], i);
        const selected = id === active;
        return (
          <div
            key={id}
            role="tab"
            aria-selected={selected}
            tabIndex={selected ? 0 : -1}
            title={`${title}${rt?.busy ? ' — running' : ''}\nDouble-click to rename`}
            onClick={() => setActive(id)}
            onDoubleClick={() => setEditing(id)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') setActive(id);
              if (e.key === 'F2') setEditing(id);
            }}
            className={cn(
              'group flex max-w-48 min-w-0 shrink-0 cursor-pointer items-center gap-1.5 rounded-t-sm px-2 text-xs',
              selected ? 'bg-bg text-fg' : 'text-fg-muted hover:bg-surface-hover hover:text-fg',
            )}
          >
            <ArcReactor busy={!!rt?.busy} state={rt} />
            {editing === id ? (
              <input
                autoFocus
                aria-label="Terminal name"
                defaultValue={names[id] ?? ''}
                placeholder={title}
                onClick={(e) => e.stopPropagation()}
                onBlur={(e) => {
                  rename(id, e.target.value);
                  setEditing(null);
                }}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.key === 'Enter') e.currentTarget.blur();
                  if (e.key === 'Escape') setEditing(null);
                }}
                className="w-28 rounded-sm border border-border-strong bg-surface-raised px-1 text-xs outline-none"
              />
            ) : (
              <span className="truncate font-mono">{title}</span>
            )}
            <button
              type="button"
              aria-label={`Close ${title}`}
              onClick={(e) => {
                e.stopPropagation();
                void close(id);
              }}
              className="rounded-sm p-0.5 text-fg-subtle opacity-0 group-hover:opacity-100 group-aria-selected:opacity-100 hover:bg-surface-active hover:text-fg focus-visible:opacity-100"
            >
              <X className="size-3" />
            </button>
          </div>
        );
      })}
    </div>
  );
}

/** A tiny arc reactor: glows while a command runs, dims when the shell is idle. */
function ArcReactor({ busy, state }: { busy: boolean; state: TerminalRuntime | undefined }) {
  const offline = state?.status === 'gone' || state?.exitCode != null;
  const label = offline ? 'Stopped' : busy ? `Running ${state?.process ?? ''}` : 'Idle';
  return (
    <span
      role="img"
      aria-label={label}
      className={cn(
        'relative inline-flex size-2.5 shrink-0 items-center justify-center rounded-full border',
        offline
          ? 'border-fg-subtle/50'
          : busy
            ? 'stark-reactor border-accent bg-accent/30'
            : 'border-accent/50',
      )}
    >
      <span
        className={cn(
          'size-1 rounded-full',
          offline ? 'bg-fg-subtle/50' : busy ? 'bg-accent' : 'bg-accent/50',
        )}
      />
    </span>
  );
}

function TerminalView({ id }: { id: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const runtime = useTerminalStore((s) => s.runtime[id]);
  const close = useTerminalStore((s) => s.close);
  const newTerminal = useTerminalStore((s) => s.newTerminal);
  const [finding, setFinding] = useState(false);
  const [paste, setPaste] = useState<{ text: string; resolve: (ok: boolean) => void } | null>(null);

  useLayoutEffect(() => {
    const container = ref.current;
    if (!container) return;
    const live = getLive(id);
    container.appendChild(live.host);
    setPanelHooks(id, {
      paste: (text) => new Promise((resolve) => setPaste({ text, resolve })),
      find: () => setFinding(true),
    });
    attached(id);
    const observer = new ResizeObserver(() => fit(id));
    observer.observe(container);
    return () => {
      observer.disconnect();
      // Keep the terminal alive (and connected) while it is off screen.
      detached(id, container);
    };
  }, [id]);

  const restart = async () => {
    await close(id);
    await newTerminal();
  };

  const stopped = runtime?.status === 'gone' || runtime?.exitCode != null;
  return (
    <div className="absolute inset-0 flex flex-col">
      {finding && <FindBar id={id} onClose={() => setFinding(false)} />}
      <div ref={ref} className="stark-terminal min-h-0 flex-1 px-2 pt-1" />
      {runtime?.status === 'reconnecting' && (
        <Banner tone="warning">
          <Spinner className="size-3" /> Reconnecting to the shell…
        </Banner>
      )}
      {stopped && (
        <Banner tone="muted">
          {runtime?.status === 'gone'
            ? 'This shell is no longer running (the server was restarted or it was idle too long).'
            : `The shell exited with code ${runtime?.exitCode}.`}
          <Button size="xs" variant="primary" onClick={() => void restart()}>
            <RotateCcw /> Start a new shell
          </Button>
          <Button size="xs" variant="ghost" onClick={() => void close(id)}>
            Close
          </Button>
        </Banner>
      )}
      {paste && (
        <Banner tone="warning">
          <span>
            Paste {paste.text.replace(/\r?\n$/, '').split('\n').length} lines into the shell? Each
            line may run as a command.
          </span>
          <Button
            size="xs"
            variant="primary"
            autoFocus
            onClick={() => {
              paste.resolve(true);
              setPaste(null);
            }}
          >
            Paste
          </Button>
          <Button
            size="xs"
            variant="ghost"
            onClick={() => {
              paste.resolve(false);
              setPaste(null);
            }}
          >
            Cancel
          </Button>
        </Banner>
      )}
    </div>
  );
}

function Banner({ tone, children }: { tone: 'warning' | 'muted'; children: React.ReactNode }) {
  return (
    <div
      role="status"
      className={cn(
        'flex shrink-0 flex-wrap items-center gap-2 border-t px-3 py-1.5 text-xs',
        tone === 'warning'
          ? 'border-warning/40 bg-warning-muted text-fg'
          : 'border-border bg-surface text-fg-muted',
      )}
    >
      {children}
    </div>
  );
}

function FindBar({ id, onClose }: { id: string; onClose: () => void }) {
  const [query, setQuery] = useState('');
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [regex, setRegex] = useState(false);
  const [missing, setMissing] = useState(false);
  const run = (direction: 'next' | 'previous', q = query) => {
    setMissing(q !== '' && !searchTerminal(id, q, direction, { caseSensitive, regex }));
  };
  const done = () => {
    clearSearch(id);
    onClose();
    getLive(id).term.focus();
  };
  return (
    <div className="flex shrink-0 items-center gap-1 border-b border-border bg-surface px-2 py-1">
      <input
        autoFocus
        aria-label="Find in terminal output"
        placeholder={`Find in output (${shortcutHint('terminalFind')})`}
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          run('next', e.target.value);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') run(e.shiftKey ? 'previous' : 'next');
          if (e.key === 'Escape') done();
        }}
        className={cn(
          'h-6 min-w-0 flex-1 rounded-sm border bg-surface-raised px-2 font-mono text-xs outline-none',
          missing ? 'border-danger' : 'border-border-strong focus:border-accent',
        )}
      />
      <Button
        size="icon-xs"
        variant="ghost"
        aria-pressed={caseSensitive}
        aria-label="Match case"
        className={cn(caseSensitive && 'bg-accent-muted text-accent')}
        onClick={() => setCaseSensitive(!caseSensitive)}
      >
        <CaseSensitive />
      </Button>
      <Button
        size="icon-xs"
        variant="ghost"
        aria-pressed={regex}
        aria-label="Regular expression"
        className={cn(regex && 'bg-accent-muted text-accent')}
        onClick={() => setRegex(!regex)}
      >
        <Regex />
      </Button>
      <Button
        size="icon-xs"
        variant="ghost"
        aria-label="Previous match"
        onClick={() => run('previous')}
      >
        <ArrowUp />
      </Button>
      <Button size="icon-xs" variant="ghost" aria-label="Next match" onClick={() => run('next')}>
        <ArrowDown />
      </Button>
      <Button size="icon-xs" variant="ghost" aria-label="Close find" onClick={done}>
        <X />
      </Button>
    </div>
  );
}
