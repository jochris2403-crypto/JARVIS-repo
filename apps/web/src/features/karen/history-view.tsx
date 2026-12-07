import type { KarenHistorySummary } from '@jarvis/shared';
import { History, RefreshCw, Search, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router';
import { clearKarenHistory, deleteKarenHistoryEntry, fetchKarenHistoryEntry } from '@/api/karen';
import { karenViewPath } from '@/app/modules';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { Tooltip } from '@/components/ui/tooltip';
import { errorMessage } from '@/lib/errors';
import { notify } from '@/lib/notify';
import { cn } from '@/lib/utils';
import { useKarenStore } from './karen-store';
import { formatMs, formatSize, statusTone, METHOD_CLASS } from './model';

const TONE = {
  success: 'text-success',
  warning: 'text-warning',
  danger: 'text-danger',
  neutral: 'text-fg-muted',
};

function dayLabel(iso: string): string {
  const d = new Date(iso);
  const today = new Date();
  const yesterday = new Date(Date.now() - 86_400_000);
  if (d.toDateString() === today.toDateString()) return 'Today';
  if (d.toDateString() === yesterday.toDateString()) return 'Yesterday';
  return d.toLocaleDateString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

export function HistoryView() {
  const history = useKarenStore((s) => s.history);
  const loadHistory = useKarenStore((s) => s.loadHistory);
  const openHistory = useKarenStore((s) => s.openHistory);
  const navigate = useNavigate();
  const [filter, setFilter] = useState('');
  const [clearing, setClearing] = useState(false);
  const [opening, setOpening] = useState<string | null>(null);

  const groups = useMemo(() => {
    const q = filter.trim().toLowerCase();
    const shown = (history ?? []).filter(
      (h) =>
        !q ||
        h.url.toLowerCase().includes(q) ||
        h.name.toLowerCase().includes(q) ||
        h.method.toLowerCase() === q ||
        String(h.status ?? '').startsWith(q),
    );
    const out: { day: string; items: KarenHistorySummary[] }[] = [];
    for (const h of shown) {
      const day = dayLabel(h.sentAt);
      const last = out.at(-1);
      if (last?.day === day) last.items.push(h);
      else out.push({ day, items: [h] });
    }
    return out;
  }, [history, filter]);

  const open = async (h: KarenHistorySummary) => {
    setOpening(h.id);
    try {
      openHistory(await fetchKarenHistoryEntry(h.id));
      void navigate(karenViewPath('requests'));
    } catch (error) {
      notify('error', 'Could not open', { description: errorMessage(error) });
    } finally {
      setOpening(null);
    }
  };

  if (!history) {
    return (
      <div className="flex h-full items-center justify-center gap-2 text-xs text-fg-muted">
        <Spinner /> Loading history…
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-bg">
      <header className="flex items-center gap-2 border-b border-border px-4 py-2">
        <div className="relative w-full max-w-sm">
          <Search className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-fg-subtle" />
          <Input
            aria-label="Filter history"
            placeholder="Filter by URL, name, method or status…"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            className="h-7 pl-7 text-xs"
          />
        </div>
        <span className="text-2xs text-fg-subtle">{history.length} of at most 200 kept</span>
        <div className="flex-1" />
        <Button size="sm" variant="ghost" onClick={() => void loadHistory()}>
          <RefreshCw /> Refresh
        </Button>
        <Button
          size="sm"
          variant="ghost"
          className="hover:text-danger"
          disabled={history.length === 0}
          onClick={() => setClearing(true)}
        >
          <Trash2 /> Clear history
        </Button>
      </header>
      <div className="min-h-0 flex-1 overflow-auto">
        {history.length === 0 ? (
          <EmptyState
            icon={History}
            title="No requests sent yet"
            description="Every request you send is recorded here, with its response."
          />
        ) : groups.length === 0 ? (
          <p className="p-6 text-center text-xs text-fg-muted">Nothing matches.</p>
        ) : (
          groups.map((g) => (
            <section key={g.day}>
              <h3 className="sticky top-0 border-b border-border bg-surface px-4 py-1 text-2xs font-semibold tracking-wide text-fg-subtle uppercase">
                {g.day}
              </h3>
              <ul>
                {g.items.map((h) => (
                  <li
                    key={h.id}
                    className="group flex items-center border-b border-border hover:bg-surface-hover"
                  >
                    <button
                      type="button"
                      onClick={() => void open(h)}
                      className="flex min-w-0 flex-1 items-center gap-3 px-4 py-1.5 text-left text-xs"
                      title="Open in a new tab"
                    >
                      <span
                        className={cn(
                          'w-14 shrink-0 font-mono text-[10px] font-semibold',
                          METHOD_CLASS[h.method],
                        )}
                      >
                        {h.method}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-mono text-fg">{h.url}</span>
                        <span className="block truncate text-2xs text-fg-subtle">{h.name}</span>
                      </span>
                      {opening === h.id && <Spinner className="size-3" />}
                      <span
                        className={cn(
                          'w-12 shrink-0 text-right font-mono',
                          h.status === null ? 'text-danger' : TONE[statusTone(h.status)],
                        )}
                      >
                        {h.status ?? 'ERR'}
                      </span>
                      <span className="w-16 shrink-0 text-right font-mono text-2xs text-fg-muted">
                        {h.durationMs === null ? '—' : formatMs(h.durationMs)}
                      </span>
                      <span className="w-16 shrink-0 text-right font-mono text-2xs text-fg-muted">
                        {h.size === null ? '—' : formatSize(h.size)}
                      </span>
                      <span className="w-16 shrink-0 text-right text-2xs text-fg-subtle">
                        {new Date(h.sentAt).toLocaleTimeString(undefined, {
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </span>
                    </button>
                    <Tooltip content="Delete from history">
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        aria-label="Delete from history"
                        className="mr-2 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 hover:text-danger"
                        onClick={() =>
                          void deleteKarenHistoryEntry(h.id).then(
                            () => loadHistory(),
                            (err: unknown) =>
                              notify('error', 'Could not delete', {
                                description: errorMessage(err),
                              }),
                          )
                        }
                      >
                        <Trash2 />
                      </Button>
                    </Tooltip>
                  </li>
                ))}
              </ul>
            </section>
          ))
        )}
      </div>
      <ConfirmDialog
        open={clearing}
        onOpenChange={setClearing}
        title="Clear the whole history?"
        description="Every recorded request and response is deleted. Saved requests are not affected."
        confirmLabel="Clear history"
        destructive
        onConfirm={async () => {
          try {
            await clearKarenHistory();
            await loadHistory();
          } catch (err) {
            notify('error', 'Could not clear', { description: errorMessage(err) });
          }
        }}
      />
    </div>
  );
}
