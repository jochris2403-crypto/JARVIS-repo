import { forwardRef, type TextareaHTMLAttributes } from 'react';
import { cn } from '@/lib/utils';

export const Textarea = forwardRef<
  HTMLTextAreaElement,
  TextareaHTMLAttributes<HTMLTextAreaElement>
>(({ className, ...props }, ref) => (
  <textarea
    ref={ref}
    className={cn(
      'flex min-h-16 w-full rounded-md border border-border-strong bg-surface-sunken px-2.5 py-1.5 text-sm text-fg transition-[border-color,box-shadow,background-color] duration-150 placeholder:text-fg-subtle hover:border-fg-subtle/45',
      'focus-visible:border-accent focus-visible:bg-surface-raised focus-visible:ring-3 focus-visible:ring-accent-soft focus-visible:outline-none',
      'disabled:cursor-not-allowed disabled:opacity-50 aria-[invalid=true]:border-danger',
      className,
    )}
    {...props}
  />
));
Textarea.displayName = 'Textarea';
