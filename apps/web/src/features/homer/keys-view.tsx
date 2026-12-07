import type { RedisKeySummary } from '@jarvis/shared';
import {
  ChevronRight,
  Folder,
  FolderOpen,
  KeyRound,
  List,
  ListTree,
  Plus,
  RefreshCw,
  Search,
  Trash2,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { editRedis, scanRedisKeys } from '@/api/homer';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { ResizeHandle } from '@/components/ui/resize-handle';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { Select } from '@/components/ui/select';
import { Spinner } from '@/components/ui/spinner';
import { Tooltip } from '@/components/ui/tooltip';
import { usePanelWidth } from '@/hooks/use-panel-width';
import { errorMessage } from '@/lib/errors';
import { notify } from '@/lib/notify';
import { cn } from '@/lib/utils';
import { contextOf, selectActiveConnection, selectDb, useHomerStore } from './homer-store';
import { KeyDetail, TypeBadge } from './key-detail';
import { NewKeyDialog } from './new-key-dialog';
import { buildKeyTree, formatTtl, toPattern, type KeyNode } from './model';

/** The types the key list can be filtered by (`SCAN … TYPE`); RedisJSON reports its own name. */
const TYPES = [
  ['string', 'string'],
  ['hash', 'hash'],
  ['list', 'list'],
  ['set', 'set'],
  ['zset', 'zset'],
  ['stream', 'stream'],
  ['ReJSON-RL', 'json'],
] as const;

interface ScanState {
  for: string;
  /** The page request (query + cursor) this state answers. */
  page: string;
  keys: RedisKeySummary[];
  cursor: string;
  total: number;
  status: 'ready' | 'error';
  error?: string;
}

export function KeysView() {
  const active = useHomerStore(selectActiveConnection)!;
  const db = useHomerStore(selectDb);
  const version = useHomerStore((s) => s.version);
  const selected = useHomerStore((s) => {
    const ctx = contextOf(s);
    return ctx ? (s.selectedKey[ctx] ?? null) : null;
  });
  const selectKey = useHomerStore((s) => s.selectKey);
  const bump = useHomerStore((s) => s.bump);

  const [search, setSearch] = useState('');
  const [pattern, setPattern] = useState('*');
  const [type, setType] = useState('');
  const [mode, setMode] = useState<'tree' | 'list'>('tree');
  const panel = usePanelWidth('homer.keys', 340, 240, 640);
  const [creating, setCreating] = useState(false);
  const [bulkDelete, setBulkDelete] = useState(false);
  const [scan, setScan] = useState<ScanState | null>(null);
  const [more, setMore] = useState<string | null>(null);
  const query = `${active.id}:${db}:${pattern}:${type}:${version}`;
  const abort = useRef<AbortController | null>(null);

  // Debounced search.
  useEffect(() => {
    const t = window.setTimeout(() => setPattern(toPattern(search)), 250);
    return () => window.clearTimeout(t);
  }, [search]);

  useEffect(() => {
    abort.current?.abort();
    const controller = new AbortController();
    abort.current = controller;
    const cursor = more ?? '0';
    const page = `${query}:${cursor}`;
    scanRedisKeys(
      active.id,
      { db, pattern, cursor, count: 500, ...(type ? { type } : {}) },
      controller.signal,
    ).then(
      (r) =>
        setScan((s) => {
          const prev = s && s.for === query && cursor !== '0' ? s.keys : [];
          const seen = new Set(prev.map((k) => k.key));
          return {
            for: query,
            page,
            keys: [...prev, ...r.keys.filter((k) => !seen.has(k.key))],
            cursor: r.cursor,
            total: r.total,
            status: 'ready',
          };
        }),
      (err: unknown) => {
        if (controller.signal.aborted) return;
        setScan((s) => ({
          for: query,
          page,
          keys: s?.for === query ? s.keys : [],
          cursor: '0',
          total: 0,
          status: 'error',
          error: errorMessage(err),
        }));
      },
    );
    return () => controller.abort();
  }, [active.id, db, pattern, type, query, more]);
  const page = `${query}:${more ?? '0'}`;

  // A new query starts from the first page.
  const [lastQuery, setLastQuery] = useState(query);
  if (lastQuery !== query) {
    setLastQuery(query);
    setMore(null);
  }

  const keys = useMemo(() => (scan?.for === query ? scan.keys : []), [scan, query]);
  const loading = scan?.page !== page;
  const done = scan?.for === query && scan.status === 'ready' && scan.cursor === '0';
  const tree = useMemo(() => buildKeyTree(keys), [keys]);
  const ro = active.readOnly;

  const newKey = () => setCreating(true);

  return (
    <div className="flex h-full min-h-0">
      <aside
        style={{ width: panel.width }}
        className="flex shrink-0 flex-col border-r border-border bg-surface"
        aria-label="Keys"
      >
        <div className="flex flex-col gap-2 border-b border-border p-2">
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-fg-subtle" />
            <Input
              aria-label="Search keys"
              placeholder="Search keys or glob (user:*)"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="h-7 pl-7 font-mono text-xs"
              spellCheck={false}
            />
          </div>
          <div className="flex items-center gap-1.5">
            <Select
              value={type}
              onChange={(e) => setType(e.target.value)}
              aria-label="Filter by type"
              className="h-7 w-28 text-xs"
            >
              <option value="">All types</option>
              {TYPES.map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </Select>
            <SegmentedControl
              value={mode}
              onChange={setMode}
              aria-label="Key layout"
              options={[
                { value: 'tree', label: 'Tree', icon: ListTree },
                { value: 'list', label: 'List', icon: List },
              ]}
            />
            <div className="flex-1" />
            <Tooltip content="Rescan">
              <Button variant="ghost" size="icon-xs" aria-label="Rescan keys" onClick={bump}>
                <RefreshCw
                  className={cn(loading && 'animate-[jarvis-spin_0.8s_linear_infinite]')}
                />
              </Button>
            </Tooltip>
            {!ro && (
              <Tooltip content="New key">
                <Button variant="ghost" size="icon-xs" aria-label="New key" onClick={newKey}>
                  <Plus />
                </Button>
              </Tooltip>
            )}
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-auto py-1" role="tree" aria-label="Key list">
          {scan?.status === 'error' && scan.for === query ? (
            <div className="flex flex-col items-start gap-2 p-3">
              <p className="text-xs text-danger">{scan.error}</p>
              <Button size="xs" onClick={bump}>
                <RefreshCw /> Retry
              </Button>
            </div>
          ) : keys.length === 0 && loading ? (
            <div className="flex items-center gap-2 p-3 text-xs text-fg-muted">
              <Spinner className="size-3.5" /> Scanning…
            </div>
          ) : keys.length === 0 ? (
            <p className="p-4 text-center text-xs text-fg-muted">
              {pattern === '*' && !type ? 'This database is empty.' : 'No keys match.'}
            </p>
          ) : mode === 'tree' ? (
            <Tree nodes={tree} depth={0} selected={selected} onSelect={selectKey} />
          ) : (
            keys.map((k) => (
              <KeyRow
                key={k.key}
                k={k}
                label={k.key}
                depth={0}
                selected={selected === k.key}
                onSelect={selectKey}
              />
            ))
          )}
        </div>

        <footer className="flex items-center gap-2 border-t border-border px-2 py-1.5 text-2xs text-fg-muted">
          <span className="min-w-0 flex-1 truncate">
            {keys.length.toLocaleString()} {done ? '' : 'scanned so far '}of{' '}
            {(scan?.total ?? 0).toLocaleString()} keys
          </span>
          {!done && scan?.status === 'ready' && (
            <Button size="xs" variant="ghost" onClick={() => setMore(scan.cursor)}>
              Load more
            </Button>
          )}
          {loading && keys.length > 0 && <Spinner className="size-3" />}
          {!ro && pattern !== '*' && keys.length > 0 && (
            <Tooltip content="Delete every key shown">
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label="Delete matching keys"
                className="hover:text-danger"
                onClick={() => setBulkDelete(true)}
              >
                <Trash2 />
              </Button>
            </Tooltip>
          )}
        </footer>
      </aside>
      <ResizeHandle
        width={panel.width}
        min={panel.min}
        max={panel.max}
        onResize={panel.setWidth}
        onReset={panel.reset}
        label="Resize key list"
      />

      <section className="min-w-0 flex-1 bg-bg">
        {selected ? (
          <KeyDetail
            key={`${active.id}:${db}:${selected}`}
            connectionId={active.id}
            db={db}
            keyName={selected}
            readOnly={ro}
          />
        ) : (
          <EmptyState
            icon={KeyRound}
            title="Pick a key"
            description="Choose a key on the left to see and edit its value."
            actions={
              !ro && (
                <Button size="sm" variant="primary" onClick={newKey}>
                  <Plus /> New key
                </Button>
              )
            }
          />
        )}
      </section>

      <NewKeyDialog
        open={creating}
        connectionId={active.id}
        db={db}
        onClose={() => setCreating(false)}
        onCreated={(key) => {
          bump();
          selectKey(key);
        }}
      />
      <ConfirmDialog
        open={bulkDelete}
        onOpenChange={setBulkDelete}
        title={`Delete ${keys.length.toLocaleString()} keys?`}
        description={
          <>
            Every key matching <code className="font-mono text-fg">{pattern}</code> that has been
            scanned so far is deleted from db{db}. This cannot be undone.
          </>
        }
        confirmLabel="Delete keys"
        destructive
        onConfirm={async () => {
          try {
            const names = keys.map((k) => k.key);
            let affected = 0;
            for (let i = 0; i < names.length; i += 1000) {
              affected += (
                await editRedis(active.id, { op: 'delete', db, keys: names.slice(i, i + 1000) })
              ).affected;
            }
            notify('success', `Deleted ${affected.toLocaleString()} keys`);
            selectKey(null);
            bump();
          } catch (err) {
            notify('error', 'Could not delete', { description: errorMessage(err) });
          }
        }}
      />
    </div>
  );
}

function Tree({
  nodes,
  depth,
  selected,
  onSelect,
}: {
  nodes: KeyNode[];
  depth: number;
  selected: string | null;
  onSelect: (key: string) => void;
}) {
  return (
    <>
      {nodes.map((node) =>
        node.kind === 'key' ? (
          <KeyRow
            key={node.key.key}
            k={node.key}
            label={node.name}
            depth={depth}
            selected={selected === node.key.key}
            onSelect={onSelect}
          />
        ) : (
          <FolderRow
            key={node.prefix}
            node={node}
            depth={depth}
            selected={selected}
            onSelect={onSelect}
          />
        ),
      )}
    </>
  );
}

function FolderRow({
  node,
  depth,
  selected,
  onSelect,
}: {
  node: Extract<KeyNode, { kind: 'folder' }>;
  depth: number;
  selected: string | null;
  onSelect: (key: string) => void;
}) {
  const [open, setOpen] = useState(() => selected?.startsWith(node.prefix) ?? false);
  const Icon = open ? FolderOpen : Folder;
  return (
    <div role="treeitem" aria-expanded={open} aria-selected={false}>
      <button
        type="button"
        onClick={() => setOpen(!open)}
        style={{ paddingLeft: 8 + depth * 14 }}
        className="flex h-6 w-full items-center gap-1.5 pr-2 text-left text-xs text-fg-muted hover:bg-surface-hover hover:text-fg"
      >
        <ChevronRight className={cn('size-3 shrink-0 transition-transform', open && 'rotate-90')} />
        <Icon className="size-3.5 shrink-0 text-accent" />
        <span className="min-w-0 flex-1 truncate font-mono">{node.name}</span>
        <span className="text-2xs text-fg-subtle">{node.count.toLocaleString()}</span>
      </button>
      {open && (
        <div role="group">
          <Tree nodes={node.children} depth={depth + 1} selected={selected} onSelect={onSelect} />
        </div>
      )}
    </div>
  );
}

function KeyRow({
  k,
  label,
  depth,
  selected,
  onSelect,
}: {
  k: RedisKeySummary;
  label: string;
  depth: number;
  selected: boolean;
  onSelect: (key: string) => void;
}) {
  return (
    <button
      type="button"
      role="treeitem"
      aria-selected={selected}
      title={k.key}
      onClick={() => onSelect(k.key)}
      style={{ paddingLeft: 8 + depth * 14 + 18 }}
      className={cn(
        'flex h-6 w-full items-center gap-2 pr-2 text-left text-xs',
        selected
          ? 'bg-surface-active text-fg'
          : 'text-fg-muted hover:bg-surface-hover hover:text-fg',
      )}
    >
      <TypeBadge type={k.type} className="h-4 w-12 justify-center px-0 text-[9px]" />
      <span className="min-w-0 flex-1 truncate font-mono">{label}</span>
      {k.ttl >= 0 && <span className="shrink-0 text-2xs text-warning">{formatTtl(k.ttl)}</span>}
    </button>
  );
}
