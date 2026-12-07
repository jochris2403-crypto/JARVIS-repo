import { useMemo } from 'react';
import { cn } from '@/lib/utils';

const VAR_RE = /(\{\{\s*[^{}\s]+\s*\}\})/;

/**
 * A single-line input that colours `{{variables}}`: known ones in the accent
 * colour, undefined ones in red. A transparent input sits over a mirror that
 * draws the colours, so typing, selection and IME behave like a normal input.
 */
export function VariableText({
  value,
  onChange,
  placeholder,
  ariaLabel,
  variables,
  className,
  onKeyDown,
  autoFocus,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  ariaLabel: string;
  variables: Set<string>;
  className?: string;
  onKeyDown?: (e: React.KeyboardEvent<HTMLInputElement>) => void;
  autoFocus?: boolean;
}) {
  const parts = useMemo(() => value.split(VAR_RE), [value]);
  const hasVars = parts.length > 1;
  return (
    <div className={cn('relative h-7 font-mono text-xs', className)}>
      {hasVars && (
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 overflow-hidden px-2 leading-7 whitespace-pre text-fg"
        >
          {parts.map((part, i) => {
            if (i % 2 === 0) return <span key={i}>{part}</span>;
            const name = part.slice(2, -2).trim();
            const known = variables.has(name) || name.startsWith('$');
            return (
              <span
                key={i}
                className={cn(
                  'rounded-sm',
                  known ? 'bg-accent-muted text-accent' : 'bg-danger-muted text-danger',
                )}
              >
                {part}
              </span>
            );
          })}
        </div>
      )}
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={onKeyDown}
        placeholder={placeholder}
        aria-label={ariaLabel}
        autoFocus={autoFocus}
        spellCheck={false}
        autoComplete="off"
        className={cn(
          'absolute inset-0 w-full bg-transparent px-2 leading-7 outline-none placeholder:text-fg-subtle focus:bg-surface-hover/40',
          hasVars
            ? 'text-transparent caret-fg selection:bg-accent/30 selection:text-transparent'
            : 'text-fg',
        )}
        onScroll={(e) => {
          const mirror = e.currentTarget.previousElementSibling as HTMLElement | null;
          if (mirror) mirror.scrollLeft = e.currentTarget.scrollLeft;
        }}
      />
    </div>
  );
}
