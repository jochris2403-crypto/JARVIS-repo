import { MoreHorizontal, RefreshCw } from 'lucide-react';
import { useEffect, useRef, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { Button } from '@/components/ui/button';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from '@/components/ui/context-menu';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useConnectionStore } from '@/stores/connection-store';
import { KIND_LABELS, type ObjectRef } from './tree-model';
import { objectActions, useObjectActions, type ObjectAction } from './use-object-actions';

function menuTitle(ref: ObjectRef) {
  return `${KIND_LABELS[ref.kind].one} ${ref.name}`;
}

function DropdownItems({ object, actions }: { object: ObjectRef; actions: ObjectAction[] }) {
  return (
    <>
      <DropdownMenuLabel className="font-mono tracking-normal normal-case">
        {menuTitle(object)}
      </DropdownMenuLabel>
      {actions.map((action) => (
        <MenuEntry key={action.id} separated={action.separated}>
          <DropdownMenuItem onSelect={action.run}>
            <action.icon /> {action.label}
          </DropdownMenuItem>
        </MenuEntry>
      ))}
    </>
  );
}

/** An object's actions behind a "⋯" button (details panel header). */
export function ObjectActionsButton({
  object,
  className,
}: {
  object: ObjectRef;
  className?: string;
}) {
  const actions = useObjectActions(object);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={`Actions for ${object.name}`}
          className={className}
        >
          <MoreHorizontal />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-60">
        <DropdownItems object={object} actions={actions} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * The "⋯" button on a tree row. A tree can show hundreds of rows, so the menu itself is
 * only mounted while it is open: the closed state is a plain button.
 */
export function RowActionsButton({
  object,
  open,
  onOpenChange,
  onClosed,
}: {
  object: ObjectRef;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Return focus to the row; the button itself is replaced when the menu closes. */
  onClosed: () => void;
}) {
  const button = (
    <Button
      variant="ghost"
      size="icon-xs"
      tabIndex={-1}
      aria-label={`Actions for ${object.name}`}
      aria-haspopup="menu"
      aria-expanded={open}
      onClick={(event) => {
        // Keep the row from treating this as a click on itself.
        event.stopPropagation();
        onOpenChange(true);
      }}
    >
      <MoreHorizontal />
    </Button>
  );
  if (!open) return button;
  return (
    <OpenRowMenu object={object} onOpenChange={onOpenChange} onClosed={onClosed}>
      {button}
    </OpenRowMenu>
  );
}

function OpenRowMenu({
  object,
  onOpenChange,
  onClosed,
  children,
}: {
  object: ObjectRef;
  onOpenChange: (open: boolean) => void;
  onClosed: () => void;
  children: ReactNode;
}) {
  const actions = useObjectActions(object);
  const content = useRef<HTMLDivElement>(null);
  // Opened from the row (click, Shift+F10, Menu key): start on the first action, as a
  // keyboard-opened menu does. (Opened programmatically, Radix focuses the menu itself.)
  useEffect(() => {
    const frame = requestAnimationFrame(() =>
      content.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus(),
    );
    return () => cancelAnimationFrame(frame);
  }, []);
  return (
    <DropdownMenu open onOpenChange={onOpenChange}>
      <DropdownMenuTrigger asChild>{children}</DropdownMenuTrigger>
      <DropdownMenuContent
        ref={content}
        align="start"
        className="w-60"
        // Portalled, but React events still bubble to the row and the tree's key handler.
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => event.stopPropagation()}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          onClosed();
        }}
      >
        <DropdownItems object={object} actions={actions} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function MenuEntry({
  separated,
  context = false,
  children,
}: {
  separated?: boolean;
  context?: boolean;
  children: ReactNode;
}) {
  return (
    <>
      {separated && (context ? <ContextMenuSeparator /> : <DropdownMenuSeparator />)}
      {children}
    </>
  );
}

/** What a right-click in a tree refers to: an object, or the schema as a whole. */
export type MenuTarget = ObjectRef | 'schema';

/**
 * One right-click menu for a whole tree (rather than one per row). The tree tells it
 * which row was right-clicked, just before it opens.
 */
export function TreeContextMenu({ target, children }: { target: MenuTarget; children: ReactNode }) {
  const navigate = useNavigate();
  const refresh = () => void useConnectionStore.getState().refreshSchema();
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
      <ContextMenuContent className="w-60">
        {target === 'schema' ? (
          <ContextMenuItem onSelect={refresh}>
            <RefreshCw /> Refresh schema
          </ContextMenuItem>
        ) : (
          <>
            <ContextMenuLabel className="font-mono">{menuTitle(target)}</ContextMenuLabel>
            {objectActions(target, navigate).map((action) => (
              <MenuEntry key={action.id} separated={action.separated} context>
                <ContextMenuItem onSelect={action.run}>
                  <action.icon /> {action.label}
                </ContextMenuItem>
              </MenuEntry>
            ))}
          </>
        )}
      </ContextMenuContent>
    </ContextMenu>
  );
}
