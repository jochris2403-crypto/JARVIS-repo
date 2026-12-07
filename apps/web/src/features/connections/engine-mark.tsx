import { ENGINES, type DatabaseEngine } from '@jarvis/shared';
import { cn } from '@/lib/utils';

/** Short label and hue per engine: a small, theme-independent mark (not a logo). */
const MARKS: Record<DatabaseEngine, { text: string; hue: number }> = {
  mysql: { text: 'My', hue: 190 },
  postgres: { text: 'Pg', hue: 220 },
  cassandra: { text: 'C*', hue: 275 },
  clickhouse: { text: 'Ch', hue: 55 },
  elasticsearch: { text: 'Es', hue: 160 },
};

const SIZES = { sm: 'size-4 text-[8px]', md: 'size-5 text-[9px]', lg: 'size-8 text-xs' } as const;

/** A square mark telling the engines apart in lists, the switcher and dialogs. */
export function EngineMark({
  engine = 'mysql',
  size = 'sm',
  className,
}: {
  engine?: DatabaseEngine;
  size?: keyof typeof SIZES;
  className?: string;
}) {
  const mark = MARKS[engine];
  return (
    <span
      role="img"
      aria-label={ENGINES[engine].label}
      title={ENGINES[engine].label}
      className={cn(
        'inline-flex shrink-0 items-center justify-center rounded-[25%] font-mono leading-none font-bold',
        SIZES[size],
        className,
      )}
      style={{
        backgroundColor: `hsl(${mark.hue} 70% 50% / 0.16)`,
        color: `hsl(${mark.hue} 75% 62%)`,
        boxShadow: `inset 0 0 0 1px hsl(${mark.hue} 70% 55% / 0.35)`,
      }}
    >
      <span aria-hidden>{mark.text}</span>
    </span>
  );
}
