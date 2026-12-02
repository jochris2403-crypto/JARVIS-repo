import { useRef } from 'react';
import { cn } from '@/lib/utils';

/** Which edge of the resized panel the handle sits on. */
export type ResizeEdge = 'right' | 'left' | 'top' | 'bottom';

/**
 * A splitter on one edge of a panel. Drag to resize, arrow keys for keyboard
 * users, double-click to restore the default size. `width` is the panel's size
 * along the dragged axis (its height for `top` / `bottom`).
 */
export function ResizeHandle({
  width,
  min,
  max,
  onResize,
  onReset,
  label,
  edge = 'right',
  className,
}: {
  width: number;
  min: number;
  max: number;
  onResize: (width: number) => void;
  onReset: () => void;
  label: string;
  edge?: ResizeEdge;
  className?: string;
}) {
  const start = useRef<{ pos: number; width: number } | null>(null);
  const horizontal = edge === 'top' || edge === 'bottom';
  // Dragging away from the panel grows it.
  const sign = edge === 'right' || edge === 'bottom' ? 1 : -1;
  const grow = horizontal
    ? {
        more: edge === 'top' ? 'ArrowUp' : 'ArrowDown',
        less: edge === 'top' ? 'ArrowDown' : 'ArrowUp',
      }
    : {
        more: edge === 'right' ? 'ArrowRight' : 'ArrowLeft',
        less: edge === 'right' ? 'ArrowLeft' : 'ArrowRight',
      };
  return (
    <div
      role="separator"
      // A vertical bar resizes widths; a horizontal one resizes heights.
      aria-orientation={horizontal ? 'horizontal' : 'vertical'}
      aria-label={label}
      aria-valuenow={Math.round(width)}
      aria-valuemin={min}
      aria-valuemax={max}
      tabIndex={0}
      title="Drag to resize · double-click to reset"
      onPointerDown={(e) => {
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        start.current = { pos: horizontal ? e.clientY : e.clientX, width };
      }}
      onPointerMove={(e) => {
        if (!start.current) return;
        const pos = horizontal ? e.clientY : e.clientX;
        onResize(start.current.width + sign * (pos - start.current.pos));
      }}
      onPointerUp={() => {
        start.current = null;
      }}
      onDoubleClick={onReset}
      onKeyDown={(e) => {
        if (e.key === grow.more) onResize(width + 16);
        else if (e.key === grow.less) onResize(width - 16);
        else return;
        e.preventDefault();
      }}
      className={cn(
        'relative z-10 shrink-0 touch-none select-none after:absolute after:transition-colors',
        horizontal
          ? '-my-[3px] h-[6px] cursor-row-resize after:inset-x-0 after:top-[2px] after:h-[2px]'
          : '-mx-[3px] w-[6px] cursor-col-resize after:inset-y-0 after:left-[2px] after:w-[2px]',
        'hover:after:bg-accent focus-visible:outline-none focus-visible:after:bg-accent active:after:bg-accent',
        className,
      )}
    />
  );
}
