import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { getActiveView } from '../friday/friday-store';
import { cn } from '@/lib/utils';
import { useJavaPopupStore } from './java-edit';

/** Rename's inline field and Quick Fix's list, at the cursor (like Eclipse's). */
export function JavaPopup() {
  const popup = useJavaPopupStore((s) => s.popup);
  if (!popup) return null;
  return createPortal(
    <div
      className="fixed z-50 min-w-64 max-w-[32rem] rounded-md border border-border bg-surface-raised shadow-lg"
      style={{
        left: Math.min(popup.x, window.innerWidth - 300),
        top: Math.min(popup.y + 4, window.innerHeight - 260),
      }}
    >
      {popup.kind === 'rename' ? (
        <RenameField key={popup.initial} initial={popup.initial} submit={popup.submit} />
      ) : (
        <ActionList
          key={popup.items.map((i) => i.title).join('\n')}
          title={popup.title}
          items={popup.items}
        />
      )}
    </div>,
    document.body,
  );
}

function close() {
  useJavaPopupStore.getState().show(null);
  getActiveView()?.focus();
}

function RenameField({ initial, submit }: { initial: string; submit: (name: string) => void }) {
  const [value, setValue] = useState(initial);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);
  const valid = /^[A-Za-z_$][\w$]*$/.test(value);
  return (
    <form
      className="flex flex-col gap-1 p-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (!valid) return;
        close();
        submit(value);
      }}
    >
      <label className="text-2xs text-fg-muted" htmlFor="java-rename">
        Rename (Enter to apply, Esc to cancel)
      </label>
      <input
        id="java-rename"
        ref={ref}
        value={value}
        spellCheck={false}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            close();
          }
        }}
        onBlur={close}
        className={cn(
          'h-7 rounded border bg-bg px-2 font-mono text-xs text-fg outline-none',
          valid ? 'border-accent' : 'border-danger',
        )}
      />
      {!valid && <p className="text-2xs text-danger">Not a valid Java name</p>}
    </form>
  );
}

function ActionList({
  title,
  items,
}: {
  title: string;
  items: { title: string; detail?: string; run: () => void }[];
}) {
  const [index, setIndex] = useState(0);
  const ref = useRef<HTMLUListElement>(null);
  useEffect(() => ref.current?.focus(), []);
  const pick = (i: number) => {
    close();
    items[i]?.run();
  };
  return (
    <div className="flex flex-col py-1">
      <p className="px-2 pb-1 text-2xs font-medium text-fg-muted">{title}</p>
      <ul
        ref={ref}
        role="listbox"
        aria-label={title}
        tabIndex={0}
        aria-activedescendant={`java-action-${index}`}
        className="max-h-64 overflow-auto outline-none"
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) close();
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') setIndex((i) => Math.min(items.length - 1, i + 1));
          else if (e.key === 'ArrowUp') setIndex((i) => Math.max(0, i - 1));
          else if (e.key === 'Enter') pick(index);
          else if (e.key === 'Escape') close();
          else return;
          e.preventDefault();
        }}
      >
        {items.map((item, i) => (
          <li
            key={`${item.title}:${i}`}
            id={`java-action-${i}`}
            role="option"
            aria-selected={i === index}
            onMouseEnter={() => setIndex(i)}
            onMouseDown={(e) => {
              e.preventDefault();
              pick(i);
            }}
            className={cn(
              'flex h-6 cursor-pointer items-center gap-2 px-2 text-xs text-fg',
              i === index && 'bg-surface-active',
            )}
          >
            <span className="truncate">{item.title}</span>
            {item.detail && (
              <span className="ml-auto shrink-0 text-2xs text-fg-subtle">{item.detail}</span>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
