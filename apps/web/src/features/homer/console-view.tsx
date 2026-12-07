import { Eraser, TerminalSquare } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { fetchRedisCommandNames, runRedisCommand } from '@/api/homer';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { errorMessage } from '@/lib/errors';
import { cn } from '@/lib/utils';
import { selectActiveConnection, selectDb, useHomerStore } from './homer-store';
import { completions, formatReply } from './model';

let commandNames: Promise<string[]> | null = null;
function loadCommandNames(): Promise<string[]> {
  commandNames ??= fetchRedisCommandNames().catch(() => {
    commandNames = null;
    return [];
  });
  return commandNames;
}

/** A redis-cli style console with history, completion and confirmation for dangerous commands. */
export function ConsoleView() {
  const active = useHomerStore(selectActiveConnection)!;
  const db = useHomerStore(selectDb);
  const setDb = useHomerStore((s) => s.setDb);
  const transcript = useHomerStore((s) => s.transcript);
  const history = useHomerStore((s) => s.commandHistory);
  const remember = useHomerStore((s) => s.remember);
  const addEntry = useHomerStore((s) => s.addEntry);
  const clear = useHomerStore((s) => s.clearTranscript);
  const bump = useHomerStore((s) => s.bump);

  const [line, setLine] = useState('');
  const [busy, setBusy] = useState(false);
  const [names, setNames] = useState<string[]>([]);
  const [cursor, setCursor] = useState<number | null>(null);
  const [confirm, setConfirm] = useState<{ command: string; reason: string } | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const bottom = useRef<HTMLDivElement>(null);

  useEffect(() => {
    void loadCommandNames().then(setNames);
  }, []);
  useEffect(() => {
    bottom.current?.scrollIntoView({ block: 'end' });
  }, [transcript.length]);

  const hints = useMemo(() => completions(line, names), [line, names]);

  const execute = async (command: string, confirmed = false) => {
    setBusy(true);
    try {
      const result = await runRedisCommand(active.id, { db, command, confirmed });
      if (result.status === 'confirm') {
        setConfirm({ command, reason: result.reason });
        return;
      }
      addEntry({
        db,
        command,
        output: formatReply(result.reply),
        tone: result.reply.kind === 'error' ? 'error' : 'ok',
        durationMs: result.durationMs,
      });
      // Anything typed here may have changed keys the Keys view shows.
      bump();
    } catch (error) {
      addEntry({ db, command, output: `(error) ${errorMessage(error)}`, tone: 'error' });
    } finally {
      setBusy(false);
      input.current?.focus();
    }
  };

  const submit = () => {
    const command = line.trim();
    if (!command || busy) return;
    setLine('');
    setCursor(null);
    remember(command);
    const lower = command.toLowerCase();
    if (lower === 'clear' || lower === 'cls') {
      clear();
      return;
    }
    if (lower === 'help') {
      addEntry({
        db,
        command,
        tone: 'muted',
        output:
          'Type any Redis command, e.g. GET key, HGETALL user:1, SCAN 0 MATCH user:* COUNT 100.\n' +
          'Quote arguments with spaces: SET greeting "hello world". \\xHH is a raw byte.\n' +
          'SELECT n switches the database. ↑/↓ walk the history, Tab completes a command, clear empties this screen.\n' +
          'Blocking and connection-state commands (SUBSCRIBE, MONITOR, MULTI, BLPOP…) are not available here.',
      });
      return;
    }
    const select = /^select\s+(\d+)$/i.exec(command);
    if (select) {
      const n = Number(select[1]);
      if (n <= 255) {
        setDb(n);
        addEntry({ db: n, command, output: 'OK', tone: 'ok' });
        return;
      }
    }
    void execute(command);
  };

  const walk = (dir: -1 | 1) => {
    if (history.length === 0) return;
    const next = cursor === null ? (dir === -1 ? history.length - 1 : null) : cursor + dir;
    if (next === null || next >= history.length) {
      setCursor(null);
      setLine('');
      return;
    }
    const i = Math.max(0, next);
    setCursor(i);
    setLine(history[i] ?? '');
  };

  return (
    <div
      className="flex h-full flex-col bg-bg font-mono text-xs"
      onClick={() => input.current?.focus()}
    >
      <header className="flex items-center gap-2 border-b border-border px-3 py-1.5 font-sans">
        <TerminalSquare className="size-3.5 text-fg-muted" />
        <span className="text-xs text-fg-muted">
          {active.host}:{active.port} · db{db}
          {active.readOnly && <span className="ml-2 text-warning">read-only</span>}
        </span>
        <div className="flex-1" />
        <Button size="xs" variant="ghost" onClick={clear} disabled={transcript.length === 0}>
          <Eraser /> Clear
        </Button>
      </header>
      <div
        className="min-h-0 flex-1 overflow-auto px-3 py-2"
        role="log"
        aria-label="Console output"
      >
        {transcript.length === 0 && (
          <p className="pb-2 font-sans text-xs text-fg-subtle">
            Connected to {active.name}. Type <span className="font-mono">help</span> for tips.
          </p>
        )}
        {transcript.map((entry) => (
          <div key={entry.id} className="mb-2">
            <div className="flex items-baseline gap-2">
              <span className="text-accent">
                {active.host}:{active.port}
                {entry.db ? `[${entry.db}]` : ''}&gt;
              </span>
              <span className="break-all whitespace-pre-wrap text-fg">{entry.command}</span>
              {entry.durationMs !== undefined && (
                <span className="ml-auto shrink-0 text-2xs text-fg-subtle">
                  {entry.durationMs} ms
                </span>
              )}
            </div>
            <pre
              className={cn(
                'break-all whitespace-pre-wrap',
                entry.tone === 'error'
                  ? 'text-danger'
                  : entry.tone === 'muted'
                    ? 'text-fg-muted'
                    : 'text-fg',
              )}
            >
              {entry.output}
            </pre>
          </div>
        ))}
        <div ref={bottom} />
      </div>
      <div className="relative border-t border-border">
        {hints.length > 0 && (
          <div className="absolute bottom-full left-3 mb-1 flex flex-wrap gap-1 rounded-md border border-border bg-surface-raised p-1 shadow-raised">
            {hints.map((h) => (
              <button
                key={h}
                type="button"
                className="rounded px-1.5 py-0.5 text-2xs text-fg-muted hover:bg-surface-hover hover:text-fg"
                onClick={() => {
                  setLine(`${h} `);
                  input.current?.focus();
                }}
              >
                {h}
              </button>
            ))}
          </div>
        )}
        <label className="flex items-center gap-2 px-3 py-2">
          <span className="shrink-0 text-accent">
            {active.host}:{active.port}
            {db ? `[${db}]` : ''}&gt;
          </span>
          <input
            ref={input}
            autoFocus
            aria-label="Redis command"
            value={line}
            disabled={busy}
            spellCheck={false}
            autoComplete="off"
            onChange={(e) => {
              setLine(e.target.value);
              setCursor(null);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                submit();
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                walk(-1);
              } else if (e.key === 'ArrowDown') {
                e.preventDefault();
                walk(1);
              } else if (e.key === 'Tab' && hints.length > 0) {
                e.preventDefault();
                setLine(`${hints[0]} `);
              } else if (e.key === 'l' && e.ctrlKey) {
                e.preventDefault();
                clear();
              }
            }}
            className="min-w-0 flex-1 bg-transparent text-fg outline-none placeholder:text-fg-subtle"
            placeholder={busy ? 'Running…' : 'Type a command'}
          />
        </label>
      </div>
      <ConfirmDialog
        open={confirm !== null}
        onOpenChange={(o) => !o && setConfirm(null)}
        title="Run this command?"
        description={
          <>
            <code className="mb-2 block font-mono break-all text-fg">{confirm?.command}</code>
            {confirm?.reason}
          </>
        }
        confirmLabel="Run it"
        destructive
        onConfirm={() => {
          if (confirm) void execute(confirm.command, true);
        }}
      />
    </div>
  );
}
