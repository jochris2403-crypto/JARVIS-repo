import type { HistoryEntry } from '@jarvis/shared';
import { CircleAlert, CircleCheck, CircleSlash } from 'lucide-react';
import { useEffect, useState } from 'react';
import { formatCount } from '@/lib/utils';

export const STATUS_ICON = {
  success: CircleCheck,
  error: CircleAlert,
  cancelled: CircleSlash,
} as const;

export const STATUS_CLASS = {
  success: 'text-success',
  error: 'text-danger',
  cancelled: 'text-fg-subtle',
} as const;

export const STATUS_LABEL = {
  success: 'Succeeded',
  error: 'Failed',
  cancelled: 'Cancelled',
} as const;

export function formatMs(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(ms < 10_000 ? 2 : 1)} s`;
  return `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s`;
}

/** "42 rows", "3 rows affected", or the error. */
export function outcomeText(entry: HistoryEntry): string {
  if (entry.status === 'error') return entry.errorMessage ?? 'Failed';
  if (entry.status === 'cancelled') return 'Cancelled';
  if (entry.affectedRows !== null) {
    return `${formatCount(entry.affectedRows)} row${entry.affectedRows === 1 ? '' : 's'} affected`;
  }
  if (entry.rowCount !== null) {
    return `${formatCount(entry.rowCount)} row${entry.rowCount === 1 ? '' : 's'}`;
  }
  return 'Done';
}

/** One line of SQL for lists. */
export function sqlSummary(entry: { sql: string }): string {
  const flat = entry.sql.replace(/\s+/g, ' ').trim();
  return flat || '(SQL not generated)';
}

/** The current time, refreshed every `intervalMs` (for "5m ago" labels). */
export function useNow(intervalMs = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);
  return now;
}
