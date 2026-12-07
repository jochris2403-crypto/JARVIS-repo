import { Trash2 } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { appendConsole, clearConsole, useDebugServerStore } from '../debug/debug-client';
import { focusedSession, sessionRequest, useDebugSessions, useDebugStore } from './debug-store';

/**
 * The Debug Console: every session's output (Java and JavaScript), and expressions
 * evaluated in the selected frame (or, for a running JavaScript program, globally).
 */
export function DebugConsole() {
  const selected = useDebugStore((s) => s.selected);
  const lines = useDebugServerStore((s) => s.console);
  const sessions = useDebugSessions();
  const [expr, setExpr] = useState('');
  const [history, setHistory] = useState<string[]>([]);
  const [back, setBack] = useState(-1);
  const ref = useRef<HTMLPreElement>(null);
  const stick = useRef(true);
  useLayoutEffect(() => {
    const el = ref.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [lines]);
  useEffect(() => {
    stick.current = true;
  }, []);
  const live = focusedSession();
  const jsRunning = !!live && live.kind !== 'java' && live.state === 'running';
  const canEvaluate = !!selected || jsRunning;
  void sessions;
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="relative min-h-0 flex-1">
        <pre
          ref={ref}
          aria-label="Debug Console output"
          onScroll={(e) => {
            const el = e.currentTarget;
            stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
          }}
          className="h-full overflow-auto px-3 py-1.5 font-mono text-[11px] leading-[1.45] whitespace-pre-wrap text-fg-muted"
        >
          {lines.length ? (
            lines.join('\n')
          ) : (
            <span className="text-fg-subtle">Nothing here yet.</span>
          )}
        </pre>
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label="Clear the Debug Console"
          className="absolute top-1 right-3"
          onClick={clearConsole}
        >
          <Trash2 />
        </Button>
      </div>
      <form
        className="shrink-0 border-t border-border p-1"
        onSubmit={(e) => {
          e.preventDefault();
          const expression = expr.trim();
          const session = selected?.session ?? (jsRunning ? live.id : null);
          if (!expression || !session) return;
          setExpr('');
          setHistory((h) => [expression, ...h.filter((x) => x !== expression)].slice(0, 50));
          setBack(-1);
          appendConsole(`> ${expression}`, true);
          sessionRequest<{ result?: string }>(session, 'evaluate', {
            expression,
            ...(selected?.session === session ? { frameId: selected.frame.id } : {}),
            context: 'repl',
          })
            .then((r) => appendConsole(r.result ?? '', true))
            .catch((error: unknown) =>
              appendConsole(
                `[error] ${error instanceof Error ? error.message : String(error)}`,
                true,
              ),
            );
        }}
      >
        <Input
          aria-label="Evaluate an expression"
          placeholder={
            selected
              ? 'Evaluate an expression in the selected frame (↑ for history)'
              : jsRunning
                ? 'Evaluate an expression in the running program'
                : 'Pause the program to evaluate expressions'
          }
          disabled={!canEvaluate}
          value={expr}
          onChange={(e) => setExpr(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowUp' && history.length) {
              e.preventDefault();
              const i = Math.min(history.length - 1, back + 1);
              setBack(i);
              setExpr(history[i] ?? '');
            } else if (e.key === 'ArrowDown' && back >= 0) {
              e.preventDefault();
              const i = back - 1;
              setBack(i);
              setExpr(i >= 0 ? (history[i] ?? '') : '');
            }
          }}
          className="h-6 font-mono text-2xs"
          spellCheck={false}
        />
      </form>
    </div>
  );
}
