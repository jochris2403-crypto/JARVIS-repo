import { ContextMenu as Menu } from 'radix-ui';
import type { ComponentProps } from 'react';
import { cn } from '@/lib/utils';
import { menuContentClass, menuItemClass } from './dropdown-menu';

/** Right-click menu, styled like `DropdownMenu`. */
export const ContextMenu = Menu.Root;
export const ContextMenuTrigger = Menu.Trigger;

export function ContextMenuContent({
  className,
  onKeyDown,
  onClick,
  ...props
}: ComponentProps<typeof Menu.Content>) {
  return (
    <Menu.Portal>
      <Menu.Content
        className={cn(menuContentClass, className)}
        // Portalled content still bubbles React events to the trigger's ancestors (e.g. a
        // tree's key handler); a menu's keys and clicks belong to the menu alone.
        onKeyDown={(event) => {
          onKeyDown?.(event);
          event.stopPropagation();
        }}
        onClick={(event) => {
          onClick?.(event);
          event.stopPropagation();
        }}
        {...props}
      />
    </Menu.Portal>
  );
}

export function ContextMenuItem({ className, ...props }: ComponentProps<typeof Menu.Item>) {
  return <Menu.Item className={cn(menuItemClass, className)} {...props} />;
}

export function ContextMenuLabel({ className, ...props }: ComponentProps<typeof Menu.Label>) {
  return (
    <Menu.Label
      className={cn(
        'max-w-64 truncate px-2 pt-1.5 pb-1 text-2xs font-medium tracking-wide text-fg-subtle',
        className,
      )}
      {...props}
    />
  );
}

export function ContextMenuSeparator({
  className,
  ...props
}: ComponentProps<typeof Menu.Separator>) {
  return <Menu.Separator className={cn('-mx-1 my-1 h-px bg-border', className)} {...props} />;
}
