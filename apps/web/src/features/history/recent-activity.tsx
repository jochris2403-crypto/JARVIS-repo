import { Blocks, History, SquareTerminal } from 'lucide-react';
import { useEffect } from 'react';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Spinner } from '@/components/ui/spinner';
import { useOpenQuery } from '@/features/saved/use-open-query';
import { cn, formatRelativeTime } from '@/lib/utils';
import { useConnectionStore } from '@/stores/connection-store';
import {
  formatMs,
  outcomeText,
  sqlSummary,
  STATUS_CLASS,
  STATUS_ICON,
  STATUS_LABEL,
  useNow,
} from './history-format';
import { useHistoryStore } from './history-store';

/** Sidebar: the latest runs, newest first. Click one to open it in the Query Builder. */
export function RecentActivity() {
  const recent = useHistoryStore((s) => s.recent);
  const status = useHistoryStore((s) => s.recentStatus);
  const error = useHistoryStore((s) => s.recentError);
  const loadRecent = useHistoryStore((s) => s.loadRecent);
  const setDialogOpen = useHistoryStore((s) => s.setDialogOpen);
  const profiles = useConnectionStore((s) => s.profiles);
  const openQuery = useOpenQuery();
  const now = useNow();

  useEffect(() => {
    void loadRecent();
  }, [loadRecent]);

  if (status === 'idle' || (status === 'loading' && recent.length === 0)) {
    return (
      <div className="flex items-center gap-2 px-3 py-3 text-xs text-fg-subtle">
        <Spinner className="size-3.5" label="Loading history" /> Loading history…
      </div>
    );
  }
  if (status === 'error' && recent.length === 0) {
    return <p className="px-3 py-2 text-xs text-danger">Could not load history. {error}</p>;
  }
  if (recent.length === 0) {
    return (
      <EmptyState
        size="sm"
        icon={History}
        title="No activity yet"
        description="Queries you run appear here with their status and duration."
      />
    );
  }

  return (
    <div className="flex flex-col gap-1 px-0.5 pb-1">
      <ul aria-label="Recent queries" className="flex flex-col gap-px">
        {recent.map((entry) => {
          const StatusIcon = STATUS_ICON[entry.status];
          const ModeIcon = entry.mode === 'visual' ? Blocks : SquareTerminal;
          const connection = profiles.find((p) => p.id === entry.connectionId)?.name;
          return (
            <li key={entry.id}>
              <button
                type="button"
                onClick={() => void openQuery(entry)}
                title={`${STATUS_LABEL[entry.status]} · ${outcomeText(entry)}\n${entry.sql}`}
                className="flex w-full min-w-0 items-start gap-2 rounded-md py-1 pr-1.5 pl-2 text-left hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              >
                <StatusIcon
                  aria-label={STATUS_LABEL[entry.status]}
                  className={cn('mt-0.5 size-3 shrink-0', STATUS_CLASS[entry.status])}
                />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate font-mono text-2xs text-fg">{sqlSummary(entry)}</span>
                  <span className="flex items-center gap-1 truncate text-2xs text-fg-subtle">
                    <ModeIcon className="size-2.5 shrink-0" />
                    <span className="truncate">
                      {connection ?? 'deleted connection'} / {entry.database}
                    </span>
                    <span className="ml-auto shrink-0 tabular-nums">
                      {formatMs(entry.durationMs)} ·{' '}
                      {formatRelativeTime(Date.parse(entry.startedAt), now)}
                    </span>
                  </span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      <Button
        size="xs"
        variant="ghost"
        className="mx-1 self-start"
        onClick={() => setDialogOpen(true)}
      >
        <History /> View all history
      </Button>
    </div>
  );
}
