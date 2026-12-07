import type { DebugKind, DebugSessionInfo } from '@jarvis/shared';
import { ChevronRight, CircleDot, Copy, Pencil, Plus, RotateCcw, Trash2, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Tooltip } from '@/components/ui/tooltip';
import { errorMessage } from '@/lib/errors';
import { notify } from '@/lib/notify';
import { cn } from '@/lib/utils';
import { useDebugServerStore } from '../debug/debug-client';
import { useBreakpointEditor } from './debug-editor';
import {
  loadThreadFrames,
  restartFrame,
  sessionRequest,
  setExceptionFilters,
  setFileBreakpoints,
  useDebugSessions,
  useDebugStore,
  type DebugFrame,
  type DebugThread,
} from './debug-store';
import { openAbsolute } from './zoho-editor';

const base = (file: string) => file.split(/[\\/]/).pop() ?? file;

export type SectionComponent = (props: {
  title: string;
  defaultOpen?: boolean;
  children: React.ReactNode;
}) => React.ReactNode;

/** Run and Debug: sessions with their call stacks, variables, watches, breakpoints. */
export function DebugSections({ Section }: { Section: SectionComponent }) {
  const sessions = useDebugSessions();
  const paused = sessions.some((s) => s.state === 'stopped');
  return (
    <>
      <Section title="Variables">
        {paused ? (
          <VariablesView />
        ) : (
          <p className="px-3 py-1.5 text-2xs text-fg-subtle">
            Variables show while a program is paused.
          </p>
        )}
      </Section>
      <Section title="Watch">
        <WatchView />
      </Section>
      <Section title="Call Stack">
        {sessions.length ? (
          <ul aria-label="Call stack" className="pb-1">
            {sessions.map((s) => (
              <SessionNode key={s.id} session={s} />
            ))}
          </ul>
        ) : (
          <p className="px-3 py-1.5 text-2xs text-fg-subtle">Nothing is being debugged.</p>
        )}
      </Section>
      <Section title="Breakpoints">
        <BreakpointsView />
      </Section>
    </>
  );
}

// ── Call stack ──────────────────────────────────────────────────────────────

function SessionNode({ session }: { session: DebugSessionInfo }) {
  const threads = useDebugStore((s) => s.threads[session.id]);
  return (
    <li>
      <div className="flex h-6 items-center gap-1.5 px-2 text-xs font-medium text-fg">
        <CircleDot
          className={cn('size-3', session.state === 'stopped' ? 'text-warning' : 'text-success')}
        />
        <span className="truncate">{session.name}</span>
        <span className="ml-auto shrink-0 text-2xs text-fg-subtle uppercase">
          {session.state === 'stopped' ? `paused on ${session.reason ?? 'pause'}` : session.state}
        </span>
      </div>
      {session.state === 'stopped' && session.description && (
        <p className="truncate px-6 text-2xs text-warning" title={session.description}>
          {session.description}
        </p>
      )}
      {session.state === 'stopped' && threads && (
        <ul>
          {threads.map((t) => (
            <ThreadNode
              key={t.id}
              session={session}
              thread={t}
              stopped={t.id === session.threadId}
            />
          ))}
        </ul>
      )}
    </li>
  );
}

function ThreadNode({
  session,
  thread,
  stopped,
}: {
  session: DebugSessionInfo;
  thread: DebugThread;
  stopped: boolean;
}) {
  const [open, setOpen] = useState(stopped);
  const selected = useDebugStore((s) => s.selected);
  const selectFrame = useDebugStore((s) => s.selectFrame);
  const canDrop = !!session.capabilities?.restartFrame;
  return (
    <li>
      <button
        type="button"
        onClick={() => {
          if (!open && !thread.frames)
            void loadThreadFrames(session.id, thread.id).catch(() => undefined);
          setOpen(!open);
        }}
        className="flex h-6 w-full items-center gap-1 pr-2 pl-4 text-left text-xs text-fg hover:bg-surface-hover"
      >
        <ChevronRight className={cn('size-3.5 shrink-0 text-fg-subtle', open && 'rotate-90')} />
        <span className="truncate">{thread.name}</span>
        {stopped && <span className="ml-auto text-2xs text-warning">PAUSED</span>}
      </button>
      {open && thread.frames && (
        <ul aria-label={`${thread.name} frames`}>
          {thread.frames.map((f, i) => (
            <FrameRow
              key={`${f.id}:${i}`}
              frame={f}
              top={i === 0}
              selected={selected?.frame.id === f.id && selected.session === session.id}
              canDrop={canDrop && stopped && i > 0}
              onSelect={() => selectFrame(session.id, thread.id, f)}
              onDrop={() => void restartFrame(session.id, f)}
            />
          ))}
        </ul>
      )}
    </li>
  );
}

function FrameRow({
  frame,
  top,
  selected,
  canDrop,
  onSelect,
  onDrop,
}: {
  frame: DebugFrame;
  top: boolean;
  selected: boolean;
  canDrop: boolean;
  onSelect: () => void;
  onDrop: () => void;
}) {
  const openable = !!(frame.path || frame.sourceUri || frame.sourceReference);
  return (
    <li className="group relative">
      <button
        type="button"
        disabled={!openable}
        aria-current={selected || undefined}
        onClick={onSelect}
        title={frame.path ?? frame.sourceUri ?? frame.sourceName ?? ''}
        className={cn(
          'flex h-6 w-full items-center gap-2 pr-2 pl-9 text-left text-xs hover:bg-surface-hover disabled:opacity-60',
          selected && 'bg-accent-muted',
          frame.subtle && 'opacity-60',
        )}
      >
        {top && <span className="size-1.5 shrink-0 rounded-full bg-warning" aria-hidden />}
        <span className="truncate text-fg">{frame.name}</span>
        <span className="ml-auto shrink-0 text-2xs text-fg-subtle">
          {frame.sourceName ?? 'Unknown Source'}:{frame.line}
        </span>
      </button>
      {canDrop && (
        <Tooltip content="Drop to Frame (run it again from its start)">
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={`Drop to frame ${frame.name}`}
            className="absolute top-0 right-24 opacity-0 group-hover:opacity-100"
            onClick={onDrop}
          >
            <RotateCcw />
          </Button>
        </Tooltip>
      )}
    </li>
  );
}

// ── Variables ───────────────────────────────────────────────────────────────

interface DapVariable {
  name: string;
  value: string;
  type?: string;
  variablesReference: number;
  evaluateName?: string;
}

function VariablesView() {
  const selected = useDebugStore((s) => s.selected);
  const [scopes, setScopes] = useState<{
    key: string;
    list: { name: string; variablesReference: number; expensive?: boolean }[];
  } | null>(null);
  const session = selected?.session;
  const frameId = selected?.frame.id;
  const line = selected?.frame.line;
  const key = `${session}:${frameId}:${line}`;
  useEffect(() => {
    if (!session || frameId === undefined) return;
    let live = true;
    sessionRequest<{
      scopes?: { name: string; variablesReference: number; expensive?: boolean }[];
    }>(session, 'scopes', { frameId })
      .then((r) => live && setScopes({ key, list: r.scopes ?? [] }))
      .catch(() => live && setScopes({ key, list: [] }));
    return () => {
      live = false;
    };
  }, [session, frameId, key]);
  if (!selected) return <p className="px-3 py-1 text-2xs text-fg-subtle">Select a stack frame.</p>;
  if (scopes?.key !== key) return <p className="px-3 py-1 text-2xs text-fg-subtle">Loading…</p>;
  return (
    <ul aria-label="Variables" className="pb-1 font-mono text-[11px]">
      {scopes.list.map((scope, i) => (
        <VariableNode
          key={`${key}-${scope.name}`}
          session={selected.session}
          name={scope.name}
          reference={scope.variablesReference}
          parent={0}
          depth={0}
          initiallyOpen={i === 0 && !scope.expensive}
        />
      ))}
    </ul>
  );
}

function VariableNode({
  session,
  name,
  value,
  type,
  reference,
  parent,
  depth,
  initiallyOpen = false,
}: {
  session: string;
  name: string;
  value?: string;
  type?: string;
  reference: number;
  /** The container's reference (for Set Value); 0 for scopes. */
  parent: number;
  depth: number;
  initiallyOpen?: boolean;
}) {
  const [open, setOpen] = useState(initiallyOpen);
  const [children, setChildren] = useState<DapVariable[] | null>(null);
  const [shown, setShown] = useState(value);
  const [editing, setEditing] = useState(false);
  const canSet = !!useDebugSessions().find((s) => s.id === session)?.capabilities?.setVariable;
  const expandable = reference > 0;
  const wanted = open && expandable && children === null;
  useEffect(() => {
    if (!wanted) return;
    let live = true;
    sessionRequest<{ variables?: DapVariable[] }>(session, 'variables', {
      variablesReference: reference,
    })
      .then((r) => live && setChildren(r.variables ?? []))
      .catch(() => live && setChildren([]));
    return () => {
      live = false;
    };
  }, [wanted, session, reference]);
  const isScope = depth === 0 && value === undefined;
  const submit = async (text: string) => {
    setEditing(false);
    try {
      const r = await sessionRequest<{ value?: string }>(session, 'setVariable', {
        variablesReference: parent,
        name,
        value: text,
      });
      setShown(r.value ?? text);
    } catch (error) {
      notify('warning', `Could not set ${name}`, { description: errorMessage(error) });
    }
  };
  return (
    <li>
      <div
        className="group flex min-h-5 w-full items-start gap-1 pr-1 font-mono text-[11px] hover:bg-surface-hover"
        style={{ paddingLeft: 8 + depth * 12 }}
      >
        <button
          type="button"
          onClick={() => expandable && setOpen(!open)}
          onDoubleClick={() => !isScope && canSet && parent > 0 && setEditing(true)}
          title={type ? `${name}: ${type}` : name}
          className="flex min-w-0 flex-1 items-start gap-1 text-left"
        >
          {expandable ? (
            <ChevronRight
              className={cn('mt-0.5 size-3 shrink-0 text-fg-subtle', open && 'rotate-90')}
            />
          ) : (
            <span className="w-3 shrink-0" />
          )}
          <span
            className={cn(
              'shrink-0',
              isScope ? 'font-sans text-xs font-medium text-fg' : 'text-accent',
            )}
          >
            {name}
          </span>
          {shown !== undefined && !editing && (
            <span className="min-w-0 break-all text-fg">: {shown}</span>
          )}
        </button>
        {editing && (
          <form
            className="min-w-0 flex-1"
            onSubmit={(e) => {
              e.preventDefault();
              const input = e.currentTarget.elements.namedItem('value') as HTMLInputElement;
              void submit(input.value);
            }}
          >
            <input
              name="value"
              aria-label={`New value of ${name}`}
              defaultValue={shown}
              autoFocus
              onBlur={() => setEditing(false)}
              onKeyDown={(e) => e.key === 'Escape' && setEditing(false)}
              className="h-5 w-full rounded-sm border border-accent bg-bg px-1 text-[11px] text-fg outline-none"
            />
          </form>
        )}
        {!isScope && !editing && (
          <span className="flex shrink-0 opacity-0 group-hover:opacity-100">
            {canSet && parent > 0 && (
              <Tooltip content="Set Value">
                <Button
                  size="icon-xs"
                  variant="ghost"
                  aria-label={`Set the value of ${name}`}
                  className="size-5"
                  onClick={() => setEditing(true)}
                >
                  <Pencil />
                </Button>
              </Tooltip>
            )}
            <Tooltip content="Copy Value">
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={`Copy the value of ${name}`}
                className="size-5"
                onClick={() => void navigator.clipboard?.writeText(shown ?? '')}
              >
                <Copy />
              </Button>
            </Tooltip>
          </span>
        )}
      </div>
      {open && children && (
        <ul>
          {children.map((v, i) => (
            <VariableNode
              key={`${v.name}-${i}`}
              session={session}
              name={v.name}
              value={v.value}
              {...(v.type ? { type: v.type } : {})}
              reference={v.variablesReference}
              parent={reference}
              depth={depth + 1}
            />
          ))}
        </ul>
      )}
    </li>
  );
}

// ── Watch ───────────────────────────────────────────────────────────────────

function WatchView() {
  const watches = useDebugStore((s) => s.watches);
  const addWatch = useDebugStore((s) => s.addWatch);
  const [adding, setAdding] = useState(false);
  return (
    <div className="pb-1">
      <ul aria-label="Watch expressions" className="font-mono text-[11px]">
        {watches.map((w, i) => (
          <WatchRow key={`${i}:${w}`} index={i} expression={w} />
        ))}
      </ul>
      {adding ? (
        <form
          className="px-2 py-0.5"
          onSubmit={(e) => {
            e.preventDefault();
            const input = e.currentTarget.elements.namedItem('expr') as HTMLInputElement;
            if (input.value.trim()) addWatch(input.value.trim());
            setAdding(false);
          }}
        >
          <input
            name="expr"
            aria-label="Expression to watch"
            placeholder="Expression to watch"
            autoFocus
            onBlur={(e) => {
              if (e.currentTarget.value.trim()) addWatch(e.currentTarget.value.trim());
              setAdding(false);
            }}
            onKeyDown={(e) => e.key === 'Escape' && setAdding(false)}
            className="h-5 w-full rounded-sm border border-accent bg-bg px-1 font-mono text-[11px] text-fg outline-none"
          />
        </form>
      ) : (
        <button
          type="button"
          onClick={() => setAdding(true)}
          className="flex h-6 items-center gap-1 px-3 text-2xs text-fg-muted hover:text-fg"
        >
          <Plus className="size-3" /> Add expression
        </button>
      )}
    </div>
  );
}

function WatchRow({ index, expression }: { index: number; expression: string }) {
  const selected = useDebugStore((s) => s.selected);
  const removeWatch = useDebugStore((s) => s.removeWatch);
  const [result, setResult] = useState<{
    key: string;
    value: string;
    reference: number;
    error?: boolean;
  } | null>(null);
  const key = selected ? `${selected.session}:${selected.frame.id}:${selected.frame.line}` : '';
  useEffect(() => {
    if (!selected) return;
    let live = true;
    sessionRequest<{ result?: string; variablesReference?: number }>(selected.session, 'evaluate', {
      expression,
      frameId: selected.frame.id,
      context: 'watch',
    })
      .then(
        (r) =>
          live && setResult({ key, value: r.result ?? '', reference: r.variablesReference ?? 0 }),
      )
      .catch(
        (e: unknown) =>
          live && setResult({ key, value: errorMessage(e), reference: 0, error: true }),
      );
    return () => {
      live = false;
    };
  }, [selected, expression, key]);
  const current = result?.key === key ? result : null;
  return (
    <li className="group relative">
      {selected && current && current.reference > 0 ? (
        <VariableNode
          session={selected.session}
          name={expression}
          value={current.value}
          reference={current.reference}
          parent={0}
          depth={0}
        />
      ) : (
        <div className="flex min-h-5 items-start gap-1 pr-6 pl-5">
          <span className="shrink-0 text-accent">{expression}</span>
          <span className={cn('min-w-0 break-all', current?.error ? 'text-fg-subtle' : 'text-fg')}>
            : {selected ? (current?.value ?? '…') : 'not available'}
          </span>
        </div>
      )}
      <Button
        size="icon-xs"
        variant="ghost"
        aria-label={`Remove the watch ${expression}`}
        className="absolute top-0 right-0 size-5 opacity-0 group-hover:opacity-100"
        onClick={() => removeWatch(index)}
      >
        <X />
      </Button>
    </li>
  );
}

// ── Breakpoints and exception filters ───────────────────────────────────────

const DEFAULT_FILTERS: Record<'java' | 'node', { filter: string; label: string }[]> = {
  java: [
    { filter: 'caught', label: 'Caught Exceptions' },
    { filter: 'uncaught', label: 'Uncaught Exceptions' },
  ],
  node: [
    { filter: 'all', label: 'Caught Exceptions' },
    { filter: 'uncaught', label: 'Uncaught Exceptions' },
  ],
};

function ExceptionFilters() {
  const sessions = useDebugSessions();
  const chosen = useDebugServerStore((s) => s.exceptionFilters);
  const kinds: { kind: DebugKind; label: string; filters: { filter: string; label: string }[] }[] =
    [
      {
        kind: 'java',
        label: 'Java',
        filters:
          sessions.find((s) => s.kind === 'java')?.capabilities?.exceptionFilters ??
          DEFAULT_FILTERS.java,
      },
      { kind: 'node', label: 'JavaScript', filters: DEFAULT_FILTERS.node },
    ];
  return (
    <div className="flex flex-col gap-0.5 px-3 pb-1">
      {kinds.map(({ kind, label, filters }) => (
        <div key={kind} className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs">
          <span className="w-16 shrink-0 text-2xs text-fg-subtle">{label}</span>
          {filters.map((f) => {
            const on = (chosen[kind] ?? []).includes(f.filter);
            return (
              <label key={f.filter} className="flex cursor-pointer items-center gap-1 text-fg">
                <Checkbox
                  checked={on}
                  aria-label={`${label}: ${f.label}`}
                  onChange={(e) => {
                    const list = new Set(chosen[kind] ?? []);
                    if (e.target.checked) list.add(f.filter);
                    else list.delete(f.filter);
                    setExceptionFilters(kind, [...list]);
                    if (kind === 'node') setExceptionFilters('chrome', [...list]);
                  }}
                />
                {f.label}
              </label>
            );
          })}
        </div>
      ))}
    </div>
  );
}

function BreakpointsView() {
  const breakpoints = useDebugServerStore((s) => s.breakpoints);
  const edit = useBreakpointEditor((s) => s.open);
  const files = Object.entries(breakpoints).filter(([, list]) => list.length);
  return (
    <div>
      <ExceptionFilters />
      {!files.length ? (
        <p className="px-3 py-2 text-2xs text-fg-subtle">
          Click left of a line number to add a breakpoint; right-click it for a condition, hit count
          or log message.
        </p>
      ) : (
        <ul aria-label="Breakpoints" className="pb-1 text-xs">
          {files.flatMap(([file, list]) =>
            list.map((b) => (
              <li
                key={`${file}:${b.line}`}
                className="group flex h-6 items-center gap-1.5 px-3 hover:bg-surface-hover"
              >
                <Checkbox
                  checked={b.enabled}
                  aria-label={`Enable the breakpoint at ${base(file)}:${b.line}`}
                  onChange={(e) =>
                    setFileBreakpoints(
                      file,
                      list.map((x) =>
                        x.line === b.line ? { ...x, enabled: e.target.checked } : x,
                      ),
                    )
                  }
                />
                <button
                  type="button"
                  className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                  title={b.message ?? file}
                  onClick={() => void openAbsolute(file, b.line - 1)}
                >
                  <span className={cn('truncate', b.verified === false && 'text-fg-muted')}>
                    {base(file)}
                  </span>
                  <span className="text-2xs text-fg-subtle">{b.line}</span>
                  {b.condition && (
                    <span className="truncate text-2xs text-fg-subtle">when {b.condition}</span>
                  )}
                  {b.hitCondition && (
                    <span className="truncate text-2xs text-fg-subtle">hit {b.hitCondition}</span>
                  )}
                  {b.logMessage && (
                    <span className="truncate text-2xs text-fg-subtle">log “{b.logMessage}”</span>
                  )}
                </button>
                <Tooltip content="Edit the breakpoint">
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    aria-label={`Edit the breakpoint at ${base(file)}:${b.line}`}
                    className="opacity-0 group-hover:opacity-100"
                    onClick={(e) => {
                      const r = e.currentTarget.getBoundingClientRect();
                      edit({ file, line: b.line, x: r.left, y: r.bottom });
                    }}
                  >
                    <Pencil />
                  </Button>
                </Tooltip>
                <Tooltip content="Remove the breakpoint">
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    aria-label="Remove the breakpoint"
                    className="opacity-0 group-hover:opacity-100"
                    onClick={() =>
                      setFileBreakpoints(
                        file,
                        list.filter((x) => x.line !== b.line),
                      )
                    }
                  >
                    <Trash2 />
                  </Button>
                </Tooltip>
              </li>
            )),
          )}
        </ul>
      )}
    </div>
  );
}
