import {
  ArrowDownToLine,
  ArrowRight,
  ArrowUpFromLine,
  Flame,
  Pause,
  Play,
  RotateCw,
  Square,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Tooltip } from '@/components/ui/tooltip';
import { debugAction, useDebugSessions, useDebugStore } from './debug-store';

/** VS Code's floating debug toolbar: continue / pause, step, restart, stop, hot code replace. */
export function DebugToolbar() {
  const sessions = useDebugSessions().filter((x) => x.state !== 'ended');
  const focused = useDebugStore((s) => s.focused);
  const focus = useDebugStore((s) => s.focus);
  const session = sessions.find((s) => s.id === focused) ?? sessions[0];
  if (!session) return null;
  const stopped = session.state === 'stopped';
  const act = (action: Parameters<typeof debugAction>[1]) => debugAction(session.id, action);
  const button = (
    label: string,
    action: Parameters<typeof debugAction>[1],
    icon: React.ReactNode,
    disabled = false,
  ) => (
    <Tooltip content={label}>
      <Button
        size="icon-xs"
        variant="ghost"
        aria-label={label}
        disabled={disabled}
        onClick={() => act(action)}
      >
        {icon}
      </Button>
    </Tooltip>
  );
  return (
    <div
      role="toolbar"
      aria-label="Debug"
      className="absolute top-1 left-1/2 z-30 flex max-w-[calc(100%-4.5rem)] -translate-x-1/2 items-center gap-0.5 rounded-md border border-border-strong bg-surface-overlay px-1 py-0.5 shadow-overlay"
    >
      {sessions.length > 1 && (
        <select
          aria-label="Debug session"
          className="mr-1 h-6 max-w-40 rounded-sm border border-border bg-surface text-2xs text-fg"
          value={session.id}
          onChange={(e) => focus(e.target.value)}
        >
          {sessions.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
      )}
      {stopped
        ? button('Continue (F5)', 'continue', <Play className="text-success" />)
        : button('Pause (F6)', 'pause', <Pause />, session.noDebug || session.state === 'starting')}
      {button('Step Over (F10)', 'next', <ArrowRight />, !stopped)}
      {button('Step Into (F11)', 'stepIn', <ArrowDownToLine />, !stopped)}
      {button('Step Out (⇧F11)', 'stepOut', <ArrowUpFromLine />, !stopped)}
      {button('Restart', 'restart', <RotateCw className="text-success" />)}
      {button('Stop (⇧F5)', 'stop', <Square className="text-danger" />)}
      {!session.noDebug &&
        (session.kind ?? 'java') === 'java' &&
        button(
          'Hot Code Replace',
          'hotCodeReplace',
          <Flame className="text-warning" />,
          session.state === 'starting',
        )}
      <span
        className="ml-1 min-w-0 max-w-48 truncate pr-1 text-2xs text-fg-muted"
        title={session.description}
      >
        {session.name}
        {stopped && session.reason
          ? ` · paused on ${session.reason}`
          : session.state === 'starting'
            ? ' · starting'
            : ''}
      </span>
    </div>
  );
}
