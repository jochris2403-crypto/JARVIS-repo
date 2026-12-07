import { Check, Search } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { filterItems, type ComboboxItem } from '@/lib/filter-items';
import { cn } from '@/lib/utils';

export type { ComboboxItem };

interface ComboboxListProps {
  items: readonly ComboboxItem[];
  value?: string;
  onSelect: (value: string) => void;
  /** Starting search text (e.g. the key that opened the list). */
  initialQuery?: string;
  searchPlaceholder?: string;
  emptyText?: string;
  /** Accessible name for the list. */
  label?: string;
  className?: string;
}

/**
 * A search box over a fixed-height, scrollable list of options. Typing filters
 * immediately, arrow keys move, Enter picks the highlighted (by default the
 * top) match. Used by `Select` and by the top-bar pickers.
 */
export function ComboboxList({
  items,
  value,
  onSelect,
  initialQuery = '',
  searchPlaceholder = 'Search…',
  emptyText = 'No matches',
  label,
  className,
}: ComboboxListProps) {
  const listId = useId();
  const [query, setQuery] = useState(initialQuery);
  const filtered = useMemo(() => filterItems(items, query), [items, query]);
  const enabled = useMemo(() => filtered.filter((i) => !i.disabled), [filtered]);

  // Highlight the selected option on open; the first match while searching.
  const [active, setActive] = useState<string | undefined>(() =>
    initialQuery ? undefined : value,
  );
  const activeValue =
    active !== undefined && enabled.some((i) => i.value === active) ? active : enabled[0]?.value;

  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (activeValue === undefined) return;
    const el = listRef.current?.querySelector<HTMLElement>(
      `[data-value="${CSS.escape(activeValue)}"]`,
    );
    el?.scrollIntoView({ block: 'nearest' });
  }, [activeValue]);

  const move = (delta: number) => {
    if (enabled.length === 0) return;
    const index = enabled.findIndex((i) => i.value === activeValue);
    const next =
      index === -1
        ? delta > 0
          ? 0
          : enabled.length - 1
        : (index + delta + enabled.length) % enabled.length;
    setActive(enabled[next]!.value);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault();
        move(1);
        break;
      case 'ArrowUp':
        e.preventDefault();
        move(-1);
        break;
      case 'PageDown':
        e.preventDefault();
        move(8);
        break;
      case 'PageUp':
        e.preventDefault();
        move(-8);
        break;
      case 'Home':
        if (!query) {
          e.preventDefault();
          setActive(enabled[0]?.value);
        }
        break;
      case 'End':
        if (!query) {
          e.preventDefault();
          setActive(enabled.at(-1)?.value);
        }
        break;
      case 'Enter':
        e.preventDefault();
        if (activeValue !== undefined) onSelect(activeValue);
        break;
    }
  };

  // Group headings appear before the first item of each group.
  let lastGroup: string | undefined;

  return (
    <div className={cn('flex flex-col', className)}>
      <div className="flex items-center gap-2 border-b border-border px-2.5">
        <Search aria-hidden className="size-3.5 shrink-0 text-fg-subtle" />
        <input
          autoFocus
          role="combobox"
          aria-expanded
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={
            activeValue !== undefined ? `${listId}-${optionKey(activeValue)}` : undefined
          }
          aria-label="Type to filter"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setActive(undefined);
          }}
          onKeyDown={onKeyDown}
          placeholder={searchPlaceholder}
          spellCheck={false}
          autoComplete="off"
          className="h-8 w-full min-w-0 bg-transparent text-xs text-fg outline-none placeholder:text-fg-subtle"
        />
      </div>
      <div
        ref={listRef}
        id={listId}
        role="listbox"
        aria-label={label}
        // Fixed maximum height; long lists scroll.
        className="max-h-64 overflow-y-auto overscroll-contain p-1"
      >
        {filtered.length === 0 ? (
          <p className="px-2 py-4 text-center text-xs text-fg-muted">{emptyText}</p>
        ) : (
          filtered.map((item) => {
            const heading =
              item.group !== undefined && item.group !== lastGroup ? item.group : undefined;
            lastGroup = item.group;
            const selected = item.value === value;
            return (
              <div key={`${item.group ?? ''}\u0000${item.value}`} role="presentation">
                {heading !== undefined && (
                  <div
                    role="presentation"
                    className="px-2 pt-2 pb-1 text-2xs font-medium tracking-wide text-fg-subtle uppercase"
                  >
                    {heading}
                  </div>
                )}
                <div
                  id={`${listId}-${optionKey(item.value)}`}
                  role="option"
                  data-value={item.value}
                  aria-selected={selected}
                  aria-disabled={item.disabled || undefined}
                  data-active={item.value === activeValue || undefined}
                  onMouseMove={() => !item.disabled && setActive(item.value)}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => !item.disabled && onSelect(item.value)}
                  className={cn(
                    'relative flex min-h-7 cursor-pointer items-center gap-2 rounded-md py-1 pr-7 pl-2 text-xs select-none',
                    'transition-colors duration-75 data-[active]:bg-surface-hover aria-disabled:pointer-events-none aria-disabled:opacity-45',
                    selected && 'font-medium text-accent',
                    item.className,
                  )}
                >
                  {item.render ?? <span className="truncate">{item.label}</span>}
                  {selected && (
                    <Check aria-hidden className="absolute right-2 size-3.5 text-accent" />
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}

function optionKey(value: string): string {
  return Array.from(value, (c) => c.charCodeAt(0).toString(36)).join('-') || 'empty';
}
