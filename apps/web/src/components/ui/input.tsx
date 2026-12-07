import { forwardRef, type InputHTMLAttributes } from 'react';
import { cn } from '@/lib/utils';

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(
  ({ className, type = 'text', ...props }, ref) => (
    <input
      ref={ref}
      type={type}
      className={cn(
        'flex h-8 w-full min-w-0 rounded-md border border-border-strong bg-surface-sunken px-2.5 text-sm text-fg transition-[border-color,box-shadow,background-color] duration-150 placeholder:text-fg-subtle hover:border-fg-subtle/45',
        'focus-visible:border-accent focus-visible:bg-surface-raised focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-accent-soft',
        'disabled:cursor-not-allowed disabled:opacity-50 aria-[invalid=true]:border-danger',
        className,
      )}
      {...props}
    />
  ),
);
Input.displayName = 'Input';
