import { cn } from '@/lib/utils';

/** Diagonal split of a theme's background and accent colours. */
export function ThemeSwatch({
  colors: [background, accent],
  className,
}: {
  colors: readonly [string, string];
  className?: string;
}) {
  return (
    <span
      aria-hidden
      className={cn('size-4 shrink-0 rounded-sm border border-border-strong', className)}
      style={{ background: `linear-gradient(135deg, ${background} 55%, ${accent} 55%)` }}
    />
  );
}
