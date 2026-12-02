import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

/** A titled card used by the list views (branches, remotes, worktrees, stash). */
export function Section({
  title,
  icon: Icon,
  count,
  actions,
  children,
  className,
}: {
  title: string;
  icon: LucideIcon;
  count?: number;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section
      aria-label={title}
      className={cn('overflow-hidden rounded-lg border border-border bg-surface', className)}
    >
      <header className="flex items-center gap-2 border-b border-border px-3 py-2">
        <Icon className="size-3.5 text-accent" />
        <h2 className="text-xs font-semibold text-fg">{title}</h2>
        {count !== undefined && <span className="font-mono text-2xs text-fg-subtle">{count}</span>}
        <div className="ml-auto flex items-center gap-1">{actions}</div>
      </header>
      {children}
    </section>
  );
}

/** A row in a Section list, with actions revealed on hover. */
export function ItemRow({
  children,
  actions,
  highlight,
}: {
  children: ReactNode;
  actions?: ReactNode;
  highlight?: boolean;
}) {
  return (
    <li
      className={cn(
        'group flex min-h-9 items-center gap-2 border-b border-border px-3 py-1 text-xs last:border-b-0',
        highlight ? 'bg-accent-muted' : 'hover:bg-surface-hover',
      )}
    >
      <div className="flex min-w-0 flex-1 items-center gap-2">{children}</div>
      {actions && <div className="flex shrink-0 items-center gap-0.5">{actions}</div>}
    </li>
  );
}
