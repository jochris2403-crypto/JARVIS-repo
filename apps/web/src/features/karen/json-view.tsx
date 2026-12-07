import { ChevronRight } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { cn } from '@/lib/utils';

/** Large values start collapsed below this depth, to keep huge responses fast. */
const OPEN_DEPTH = 2;
const MAX_CHILDREN = 500;

/** A collapsible, syntax-coloured JSON tree. */
export function JsonView({ value }: { value: unknown }) {
  return (
    <div className="p-3 font-mono text-xs leading-5" role="tree" aria-label="JSON response">
      <Node value={value} depth={0} last />
    </div>
  );
}

function Node({
  name,
  value,
  depth,
  last,
}: {
  name?: string;
  value: unknown;
  depth: number;
  last: boolean;
}) {
  const comma = last ? '' : ',';
  const label = name !== undefined && <span className="text-accent">{JSON.stringify(name)}: </span>;
  if (value === null || typeof value !== 'object') {
    return (
      <div role="treeitem" aria-selected={false} style={{ paddingLeft: depth ? 16 : 0 }}>
        {label}
        <Scalar value={value} />
        {comma}
      </div>
    );
  }
  return <Branch name={name} value={value} depth={depth} comma={comma} label={label} />;
}

function Branch({
  value,
  depth,
  comma,
  label,
}: {
  name?: string;
  value: object;
  depth: number;
  comma: string;
  label: ReactNode;
}) {
  const array = Array.isArray(value);
  const entries = array
    ? (value as unknown[]).map((v, i) => [String(i), v] as const)
    : Object.entries(value);
  const [open, setOpen] = useState(depth < OPEN_DEPTH || entries.length <= 5);
  const [limit, setLimit] = useState(MAX_CHILDREN);
  const [o, c] = array ? ['[', ']'] : ['{', '}'];
  if (entries.length === 0) {
    return (
      <div role="treeitem" aria-selected={false} style={{ paddingLeft: depth ? 16 : 0 }}>
        {label}
        {o}
        {c}
        {comma}
      </div>
    );
  }
  return (
    <div
      role="treeitem"
      aria-selected={false}
      aria-expanded={open}
      style={{ paddingLeft: depth ? 16 : 0 }}
    >
      <button
        type="button"
        onClick={() => setOpen(!open)}
        className="-ml-4 inline-flex items-center text-left hover:text-fg"
      >
        <ChevronRight
          className={cn('size-3.5 text-fg-subtle transition-transform', open && 'rotate-90')}
        />
        <span>
          {label}
          {o}
        </span>
        {!open && (
          <span className="text-fg-subtle">
            {' '}
            {entries.length}{' '}
            {array
              ? entries.length === 1
                ? 'item'
                : 'items'
              : entries.length === 1
                ? 'key'
                : 'keys'}{' '}
            {c}
            {comma}
          </span>
        )}
      </button>
      {open && (
        <>
          <div role="group">
            {entries.slice(0, limit).map(([k, v], i) => (
              <Node
                key={k}
                name={array ? undefined : k}
                value={v}
                depth={depth + 1}
                last={i === entries.length - 1}
              />
            ))}
            {entries.length > limit && (
              <button
                type="button"
                onClick={() => setLimit(limit + MAX_CHILDREN)}
                className="pl-4 text-2xs text-accent hover:underline"
              >
                Show {Math.min(MAX_CHILDREN, entries.length - limit)} more of{' '}
                {entries.length - limit}
              </button>
            )}
          </div>
          <div>
            {c}
            {comma}
          </div>
        </>
      )}
    </div>
  );
}

function Scalar({ value }: { value: unknown }) {
  if (typeof value === 'string')
    return <span className="break-all text-success">{JSON.stringify(value)}</span>;
  if (typeof value === 'number') return <span className="text-warning">{String(value)}</span>;
  if (typeof value === 'boolean') return <span className="text-danger">{String(value)}</span>;
  return <span className="text-fg-subtle">null</span>;
}
