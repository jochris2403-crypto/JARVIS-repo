import { ChevronRight } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { cn } from '@/lib/utils';

/** A small titled group inside a module panel, folded with its heading. */
export function MiniSection({
  title,
  count,
  actions,
  defaultOpen = true,
  children,
}: {
  title: string;
  count?: number;
  actions?: ReactNode;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <section aria-label={title} className="border-b border-border/60 last:border-b-0">
      <div className="flex h-6 items-center gap-1 pr-1 pl-0.5">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="flex min-w-0 flex-1 items-center gap-1 text-left text-2xs font-semibold tracking-wide text-fg-muted uppercase hover:text-fg"
        >
          <ChevronRight
            className={cn('size-3 shrink-0 transition-transform', open && 'rotate-90')}
          />
          <span className="truncate">{title}</span>
          {count !== undefined && (
            <span className="font-normal text-fg-subtle tabular-nums">{count}</span>
          )}
        </button>
        {actions}
      </div>
      {open && children}
    </section>
  );
}

/** A quiet line of text: nothing to show, or what to do first. */
export function MiniNote({ children, tone }: { children: ReactNode; tone?: 'danger' }) {
  return (
    <p className={cn('px-3 py-1.5 text-2xs', tone === 'danger' ? 'text-danger' : 'text-fg-subtle')}>
      {children}
    </p>
  );
}

/** The whole panel: a toolbar row on top, the rest scrolls. */
export function MiniFrame({ bar, children }: { bar?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex h-full min-h-0 flex-col text-xs">
      {bar && (
        <div className="flex shrink-0 flex-wrap items-center gap-1 border-b border-border/60 px-2 py-1">
          {bar}
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-auto">{children}</div>
    </div>
  );
}
