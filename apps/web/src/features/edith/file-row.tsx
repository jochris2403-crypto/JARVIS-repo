import type { GitStatusCode, GitStatusEntry } from '@jarvis/shared';
import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';
import { CODE_LABEL, CODE_TONE, CONFLICT_LABEL, splitPath, type ChangeTone } from './model';

const TONE_CLASS: Record<ChangeTone, string> = {
  success: 'bg-success-muted text-success',
  warning: 'bg-warning-muted text-warning',
  danger: 'bg-danger-muted text-danger',
  accent: 'bg-accent-muted text-accent',
  neutral: 'bg-surface-raised text-fg-muted',
};

/** A one-letter change badge (M, A, D, R, U, ?) with a readable label. */
export function CodeBadge({ code, className }: { code: GitStatusCode; className?: string }) {
  return (
    <span
      title={CODE_LABEL[code]}
      aria-label={CODE_LABEL[code]}
      className={cn(
        'inline-flex size-4 shrink-0 items-center justify-center rounded-sm font-mono text-[0.625rem] font-bold',
        TONE_CLASS[CODE_TONE[code]],
        className,
      )}
    >
      {code === '?' ? 'U' : code === 'U' ? '!' : code}
    </span>
  );
}

/** One file in a status list: badge, name, folder, and its actions. */
export function FileRow({
  entry,
  code,
  selected,
  onSelect,
  actions,
}: {
  entry: GitStatusEntry;
  code: GitStatusCode;
  selected: boolean;
  onSelect: () => void;
  actions: ReactNode;
}) {
  const { dir, name } = splitPath(entry.path);
  return (
    <li
      className={cn(
        'group relative flex h-7 items-center gap-2 rounded-md pr-1 pl-2 text-xs',
        selected ? 'bg-surface-active' : 'hover:bg-surface-hover',
      )}
    >
      <button
        type="button"
        onClick={onSelect}
        aria-current={selected ? 'true' : undefined}
        title={entry.origPath ? `${entry.origPath} → ${entry.path}` : entry.path}
        className="flex min-w-0 flex-1 items-center gap-2 text-left focus-visible:outline-none"
      >
        <CodeBadge code={code} />
        {/* The name keeps its width; the folder gives way first. */}
        <span className="max-w-full shrink-0 truncate font-medium text-fg">{name}</span>
        <span className="min-w-0 flex-1 truncate font-mono text-2xs text-fg-subtle" dir="rtl">
          {/* rtl keeps the end of a long folder path visible (…/deep/folder/) */}
          <bdi>
            {entry.origPath ? `${splitPath(entry.origPath).name} → ` : ''}
            {dir}
          </bdi>
        </span>
        {entry.conflict && (
          <span className="ml-auto shrink-0 text-2xs text-danger">
            {CONFLICT_LABEL[entry.conflict] ?? entry.conflict}
          </span>
        )}
      </button>
      {/* Floats over the end of the row on hover/focus, so it never takes width from the name. */}
      <span
        className={cn(
          'absolute inset-y-0 right-0 flex items-center gap-0.5 rounded-r-md pr-1 pl-3 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100',
          selected
            ? 'bg-[linear-gradient(to_right,transparent,var(--surface-active)_12px)]'
            : 'bg-[linear-gradient(to_right,transparent,var(--surface-hover)_12px)]',
        )}
      >
        {actions}
      </span>
    </li>
  );
}
