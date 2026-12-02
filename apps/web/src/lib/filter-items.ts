import type { ReactNode } from 'react';

export interface ComboboxItem {
  value: string;
  /** Plain text used for searching and, unless `render` is given, display. */
  label: string;
  group?: string;
  disabled?: boolean;
  /** Extra words that should match the search (e.g. a host name). */
  keywords?: string;
  /** Custom row content. */
  render?: ReactNode;
  className?: string;
}

/** Splits the query into words; an item matches when every word appears in it. */
export function filterItems(items: readonly ComboboxItem[], query: string): ComboboxItem[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [...items];
  const matches = items.filter((item) => {
    const haystack = `${item.label} ${item.value} ${item.keywords ?? ''}`.toLowerCase();
    return words.every((w) => haystack.includes(w));
  });
  // Labels that start with the query rank first, keeping the original order otherwise.
  const first = words[0]!;
  const starts = (item: ComboboxItem) => item.label.toLowerCase().startsWith(first);
  return [...matches.filter(starts), ...matches.filter((item) => !starts(item))];
}
