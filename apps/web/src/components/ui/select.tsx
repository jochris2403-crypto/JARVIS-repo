import { ChevronDown } from 'lucide-react';
import { Popover as PopoverPrimitive } from 'radix-ui';
import {
  Children,
  Fragment,
  isValidElement,
  useMemo,
  useState,
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
} from 'react';
import { ComboboxList, type ComboboxItem } from '@/components/ui/combobox-list';
import { cn } from '@/lib/utils';
import { floatingMotion, floatingSurface } from './surfaces';

/** Mirrors the bit of a native change event that callers read. */
export interface SelectChangeEvent {
  target: { value: string };
}

export interface SelectProps {
  value: string;
  onChange?: (event: SelectChangeEvent) => void;
  /** `<option>` and `<optgroup>` elements, as for a native `<select>`. */
  children?: ReactNode;
  id?: string;
  className?: string;
  disabled?: boolean;
  'aria-label'?: string;
  'aria-labelledby'?: string;
  'aria-invalid'?: boolean | 'true' | 'false';
}

interface ParsedOptions {
  items: ComboboxItem[];
  /** Text of the `value=""` option, shown when nothing is chosen. */
  placeholder?: string;
}

function textOf(node: ReactNode): string {
  let text = '';
  Children.forEach(node, (child) => {
    if (typeof child === 'string' || typeof child === 'number') text += String(child);
    else if (isValidElement<{ children?: ReactNode }>(child)) text += textOf(child.props.children);
  });
  return text;
}

function parseOptions(children: ReactNode): ParsedOptions {
  const result: ParsedOptions = { items: [] };
  const visit = (node: ReactNode, group?: string) => {
    Children.forEach(node, (child) => {
      if (!isValidElement(child)) return;
      const element = child as ReactElement<{
        children?: ReactNode;
        value?: string | number;
        label?: string;
        disabled?: boolean;
      }>;
      if (element.type === Fragment) return visit(element.props.children, group);
      if (element.type === 'optgroup') return visit(element.props.children, element.props.label);
      if (element.type !== 'option') return;
      const label = textOf(element.props.children);
      const value = String(element.props.value ?? label);
      if (value === '') {
        result.placeholder ??= label;
        return;
      }
      result.items.push({ value, label, group, disabled: element.props.disabled });
    });
  };
  visit(children);
  return result;
}

/**
 * Searchable dropdown with the same markup contract as a native `<select>`:
 * pass `<option>`/`<optgroup>` children and read `e.target.value` in
 * `onChange`. Click (or ↓/Enter/Space) to browse the list, or just start
 * typing on the focused control to search it.
 */
export function Select({
  value,
  onChange,
  children,
  id,
  className,
  disabled,
  ...aria
}: SelectProps) {
  const { items, placeholder } = useMemo(() => parseOptions(children), [children]);
  const [open, setOpen] = useState(false);
  const [initialQuery, setInitialQuery] = useState('');

  const selected = items.find((i) => i.value === value);
  const display = selected?.label ?? (value === '' ? placeholder : value) ?? '';

  // A placeholder option stays choosable (to clear the value) when something is set.
  const listItems = useMemo<ComboboxItem[]>(
    () =>
      placeholder !== undefined && value !== ''
        ? [{ value: '', label: placeholder, className: 'text-fg-subtle' }, ...items]
        : items,
    [items, placeholder, value],
  );

  const openWith = (query: string) => {
    setInitialQuery(query);
    setOpen(true);
  };

  const onTriggerKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    if (e.key.length === 1 && e.key !== ' ' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      openWith(e.key);
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      openWith('');
    }
  };

  return (
    <PopoverPrimitive.Root
      open={open}
      onOpenChange={(next) => (next ? openWith('') : setOpen(false))}
    >
      <span className={cn('relative inline-flex min-w-0', className)}>
        <PopoverPrimitive.Trigger asChild>
          <button
            type="button"
            id={id}
            role="combobox"
            aria-haspopup="listbox"
            aria-expanded={open}
            disabled={disabled}
            onKeyDown={onTriggerKeyDown}
            data-empty={value === '' || undefined}
            className={cn(
              'flex h-7 w-full min-w-0 cursor-pointer items-center rounded-md border border-border-strong bg-surface-raised py-0 pr-7 pl-2 text-left text-xs text-fg shadow-[inset_0_1px_0_var(--hairline-top),var(--elev-raised)] transition-[border-color,box-shadow,background-color] duration-150 hover:border-fg-subtle/45 hover:bg-surface-hover',
              'focus-visible:border-accent focus-visible:ring-3 focus-visible:ring-accent-soft focus-visible:outline-none',
              'disabled:cursor-not-allowed disabled:opacity-50 aria-[invalid=true]:border-danger',
              'data-[empty=true]:text-fg-subtle data-[state=open]:border-accent',
            )}
            {...aria}
          >
            <span className="truncate">{display}</span>
          </button>
        </PopoverPrimitive.Trigger>
        <ChevronDown
          aria-hidden
          className="pointer-events-none absolute top-1/2 right-2 size-3 -translate-y-1/2 text-fg-subtle"
        />
      </span>
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          align="start"
          sideOffset={4}
          collisionPadding={8}
          className={cn(
            'z-50 w-[max(var(--radix-popover-trigger-width),14rem)] max-w-[min(32rem,calc(100vw-1rem))] overflow-hidden rounded-lg outline-none',
            floatingSurface,
            floatingMotion,
            'data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-[0.97]',
          )}
        >
          <ComboboxList
            items={listItems}
            value={value}
            initialQuery={initialQuery}
            label={aria['aria-label']}
            onSelect={(next) => {
              setOpen(false);
              if (next !== value) onChange?.({ target: { value: next } });
            }}
          />
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}
