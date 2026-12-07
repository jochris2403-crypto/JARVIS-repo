import { useState } from 'react';
import { createPortal } from 'react-dom';
import { Button } from '@/components/ui/button';
import { breakpointsOf, editBreakpoint, setFileBreakpoints } from '../zoho/debug-store';
import { useBreakpointEditor } from '../zoho/debug-editor';
import { getActiveView } from '../friday/friday-store';

/**
 * Edits one breakpoint, as VS Code's "Edit Breakpoint…" and Eclipse's Breakpoint
 * Properties: stop only when an expression is true, after a hit count, or log a message
 * (`{expression}` parts are filled in) and go on.
 */
export function BreakpointEditor() {
  const editing = useBreakpointEditor((s) => s.editing);
  if (!editing) return null;
  return createPortal(
    <Editor key={`${editing.file}:${editing.line}`} {...editing} />,
    document.body,
  );
}

function Editor({ file, line, x, y }: { file: string; line: number; x: number; y: number }) {
  const existing = breakpointsOf(file).find((b) => b.line === line);
  const [condition, setCondition] = useState(existing?.condition ?? '');
  const [hit, setHit] = useState(existing?.hitCondition ?? '');
  const [log, setLog] = useState(existing?.logMessage ?? '');
  const close = () => {
    useBreakpointEditor.getState().open(null);
    getActiveView()?.focus();
  };
  const name = file.split(/[\\/]/).pop() ?? file;
  return (
    <div
      role="dialog"
      aria-label={`Breakpoint at ${name}:${line}`}
      className="fixed z-50 flex w-80 flex-col gap-2 rounded-md border border-border bg-surface-raised p-3 text-xs shadow-lg"
      style={{
        left: Math.min(x, window.innerWidth - 340),
        top: Math.min(y + 4, window.innerHeight - 260),
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          close();
        }
      }}
    >
      <p className="font-medium text-fg">
        Breakpoint at {name}:{line}
      </p>
      <form
        className="flex flex-col gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          editBreakpoint(file, line, { condition, hitCondition: hit, logMessage: log });
          close();
        }}
      >
        <label className="flex flex-col gap-0.5">
          <span className="text-2xs text-fg-muted">Stop only when (expression is true)</span>
          <input
            autoFocus
            value={condition}
            onChange={(e) => setCondition(e.target.value)}
            placeholder="e.g. count > 10"
            spellCheck={false}
            className="h-7 rounded border border-border bg-bg px-2 font-mono text-xs text-fg outline-none focus:border-accent"
          />
        </label>
        <label className="flex flex-col gap-0.5">
          <span className="text-2xs text-fg-muted">Hit count (5, &gt;5, %5)</span>
          <input
            value={hit}
            onChange={(e) => setHit(e.target.value)}
            placeholder="Stop on that hit"
            spellCheck={false}
            className="h-7 rounded border border-border bg-bg px-2 font-mono text-xs text-fg outline-none focus:border-accent"
          />
        </label>
        <label className="flex flex-col gap-0.5">
          <span className="text-2xs text-fg-muted">
            Log message instead of stopping ({'{expression}'} is filled in)
          </span>
          <input
            value={log}
            onChange={(e) => setLog(e.target.value)}
            placeholder="e.g. total is {total}"
            spellCheck={false}
            className="h-7 rounded border border-border bg-bg px-2 font-mono text-xs text-fg outline-none focus:border-accent"
          />
        </label>
        <div className="flex justify-end gap-2 pt-1">
          {existing && (
            <Button
              type="button"
              size="xs"
              variant="ghost"
              onClick={() => {
                setFileBreakpoints(
                  file,
                  breakpointsOf(file).filter((b) => b.line !== line),
                );
                close();
              }}
            >
              Remove
            </Button>
          )}
          <Button type="button" size="xs" variant="secondary" onClick={close}>
            Cancel
          </Button>
          <Button type="submit" size="xs" variant="primary">
            {existing ? 'Save' : 'Add'}
          </Button>
        </div>
      </form>
    </div>
  );
}
