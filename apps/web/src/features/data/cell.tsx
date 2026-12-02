import type { Cell } from '@jarvis/shared';
import { cn } from '@/lib/utils';

/** One value, styled so NULL, empty text and binary are unmistakable. */
export function CellValue({ value, className }: { value: Cell; className?: string }) {
  if (value === null) return <span className={cn('text-fg-subtle italic', className)}>NULL</span>;
  if (typeof value === 'object') {
    const truncated = value.bytes * 2 > value.binary.length;
    return (
      <span
        className={cn('text-fg-muted', className)}
        title={`${value.bytes} bytes of binary data${truncated ? ' (first bytes shown)' : ''}`}
      >
        0x{value.binary}
        {truncated ? '…' : ''}
      </span>
    );
  }
  if (typeof value === 'boolean')
    return <span className={className}>{value ? 'true' : 'false'}</span>;
  if (value === '') return <span className={cn('text-fg-subtle italic', className)}>empty</span>;
  return <span className={className}>{String(value)}</span>;
}
