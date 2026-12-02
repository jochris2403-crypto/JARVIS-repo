import type { Cell } from '@jarvis/shared';

/** How a value is written when copied: tab-separated text, NULL as an empty field. */
export function cellText(value: Cell): string {
  if (value === null) return '';
  if (typeof value === 'object')
    return `0x${value.binary}${value.bytes * 2 > value.binary.length ? '…' : ''}`;
  return String(value);
}

/** Tab-separated rows, safe to paste into a spreadsheet: tabs and newlines in values become spaces. */
export function toTsv(rows: Cell[][], header?: string[]): string {
  const line = (cells: string[]) => cells.map((c) => c.replace(/[\t\r\n]+/g, ' ')).join('\t');
  return [...(header ? [line(header)] : []), ...rows.map((r) => line(r.map(cellText)))].join('\n');
}

/** Longest text put in a tooltip; values can be megabytes. */
const TITLE_LIMIT = 500;

export function cellTitle(value: Cell): string | undefined {
  if (value === null || typeof value === 'object' || typeof value === 'boolean') return undefined;
  const text = String(value);
  return text.length > TITLE_LIMIT ? `${text.slice(0, TITLE_LIMIT)}…` : text;
}
