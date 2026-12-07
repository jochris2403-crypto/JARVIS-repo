import { getEngine } from '@jarvis/shared';
import { useActiveEngine } from '@/hooks/use-module-nav';
import type { DatabaseSchema } from '@jarvis/shared';
import {
  ArrowDownLeft,
  ArrowUpRight,
  Braces,
  ChevronRight,
  Columns3,
  Database,
  Eye,
  KeyRound,
  Link2,
  ListOrdered,
  Plus,
  ShieldCheck,
  SquareFunction,
  Table2,
  Variable,
  Workflow,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import {
  createElement,
  memo,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from 'react';
import { useNavigate } from 'react-router';
import { cn } from '@/lib/utils';
import { useConnectionStore } from '@/stores/connection-store';
import { DEFAULT_OPEN, useExplorerStore, type TreeId } from './explorer-store';
import { RowActionsButton, TreeContextMenu, type MenuTarget } from './object-actions';
import { objectActions } from './use-object-actions';
import {
  buildTree,
  kindLabelsFor,
  ROUTINE_KINDS,
  flattenVisible,
  isExpandable,
  OBJECT_KINDS,
  ROOT_ID,
  type KeyBadge,
  type ObjectKind,
  type ObjectRef,
  type SectionId,
  type TreeNode,
} from './tree-model';

const OBJECT_ICONS: Record<ObjectKind, LucideIcon> = {
  table: Table2,
  view: Eye,
  procedure: Workflow,
  function: SquareFunction,
  trigger: Zap,
};

const SECTION_ICONS: Record<SectionId, LucideIcon> = {
  columns: Columns3,
  indexes: ListOrdered,
  constraints: ShieldCheck,
  relationships: Link2,
  triggers: Zap,
  parameters: Braces,
};

const BADGE_STYLES: Record<KeyBadge, string> = {
  PK: 'text-warning',
  FK: 'text-accent',
  UQ: 'text-success',
  IDX: 'text-fg-subtle',
};

function iconFor(node: TreeNode): LucideIcon {
  switch (node.kind) {
    case 'database':
      return Database;
    case 'group':
      return OBJECT_ICONS[node.groupKind ?? 'table'];
    case 'section':
      return SECTION_ICONS[node.section ?? 'columns'];
    case 'column':
      return node.badges?.includes('PK') ? KeyRound : Columns3;
    case 'index':
      return ListOrdered;
    case 'constraint':
      return ShieldCheck;
    case 'relationship':
      return node.detail?.startsWith('←') ? ArrowDownLeft : ArrowUpRight;
    case 'parameter':
      return Variable;
    default:
      return OBJECT_ICONS[node.kind];
  }
}

const isObjectNode = (node: TreeNode) =>
  (OBJECT_KINDS as readonly string[]).includes(node.kind) && node.object !== undefined;

/** Wraps the first case-insensitive occurrence of `query` in a highlight. */
function Highlighted({ text, query }: { text: string; query: string }) {
  if (!query) return <>{text}</>;
  const index = text.toLowerCase().indexOf(query.toLowerCase());
  if (index === -1) return <>{text}</>;
  return (
    <>
      {text.slice(0, index)}
      <mark className="rounded-[2px] bg-accent-muted text-accent">
        {text.slice(index, index + query.length)}
      </mark>
      {text.slice(index + query.length)}
    </>
  );
}

export interface SchemaTreeProps {
  schema: DatabaseSchema;
  tree: TreeId;
  /** Accessible name of the tree. */
  label: string;
  /** The object shown elsewhere (e.g. the details panel); marked as selected. */
  selected?: ObjectRef | null;
  /**
   * Called for rows that open something: objects, their columns/indexes/… (with the
   * section), and relationship targets.
   */
  onOpen: (object: ObjectRef, section?: SectionId) => void;
  /** Sidebar: per-row "Add to query" buttons on tables and views. */
  queryButtons?: boolean;
  className?: string;
}

/** Handlers rows call with their own node id. Stable for the tree's lifetime. */
interface RowHandlers {
  register: (id: string, el: HTMLDivElement | null) => void;
  focus: (id: string) => void;
  toggle: (id: string) => void;
  activate: (id: string) => void;
  setMenu: (id: string | null) => void;
  /** Puts keyboard focus back on a row (e.g. after its menu closes). */
  refocus: (id: string) => void;
  addToQuery: (object: ObjectRef) => void;
}

/**
 * The hierarchical database explorer (PROMPT.md §6), following the WAI-ARIA tree
 * pattern: one tab stop, arrow keys to move and expand, Enter to open, Shift+F10 or
 * the Menu key for the row's actions.
 *
 * Rows are memoised and receive stable handlers, so a change re-renders only the rows
 * it affects; menus are shared (right-click) or mounted on demand ("⋯").
 */
export function SchemaTree({
  schema,
  tree,
  label,
  selected = null,
  onOpen,
  queryButtons = false,
  className,
}: SchemaTreeProps) {
  const navigate = useNavigate();
  const activeId = useConnectionStore((s) => s.activeId);
  const contextKey = `${activeId}:${schema.database}`;
  const treeKey = `${tree}|${contextKey}`;
  const filter = useExplorerStore((s) => s.filters[tree]);
  const explicit = useExplorerStore((s) => s.open[treeKey]);
  const setOpenStored = useExplorerStore((s) => s.setOpen);

  const kinds = useMemo(() => new Set(filter.kinds), [filter.kinds]);
  const engine = getEngine(useActiveEngine());
  const { root, revealed } = useMemo(
    () =>
      buildTree(schema, {
        query: filter.query,
        kinds,
        searchColumns: filter.searchColumns,
        labels: kindLabelsFor(engine),
        hideEmpty: engine.routines ? undefined : ROUTINE_KINDS,
      }),
    [schema, filter.query, filter.searchColumns, kinds, engine],
  );
  const query = filter.query.trim();
  const searching = query !== '';

  // While searching, expansion starts from "reveal the results" and the user's changes
  // last until the search changes; the normal expansion state is left untouched.
  // Keyed by the search itself, so a new search starts fresh without an effect.
  const searchKey = `${query}|${filter.searchColumns}|${filter.kinds.join(',')}|${treeKey}`;
  const [searchState, setSearchState] = useState<{ key: string; open: Record<string, boolean> }>({
    key: '',
    open: {},
  });
  const searchOpen = searchState.key === searchKey ? searchState.open : null;

  const isOpen = useCallback(
    (id: string) =>
      searching
        ? (searchOpen?.[id] ?? (id === ROOT_ID || revealed.has(id)))
        : (explicit?.[id] ?? DEFAULT_OPEN.has(id)),
    [searching, searchOpen, revealed, explicit],
  );
  const setOpen = (id: string, value: boolean) => {
    if (searching) {
      setSearchState((s) => ({
        key: searchKey,
        open: { ...(s.key === searchKey ? s.open : {}), [id]: value },
      }));
    } else setOpenStored(treeKey, id, value);
  };

  const rows = useMemo(() => flattenVisible([root], isOpen), [root, isOpen]);
  const byId = useMemo(() => new Map(rows.map((r) => [r.node.id, r])), [rows]);
  const [focusedId, setFocusedId] = useState<string>(ROOT_ID);
  const focusIndex = Math.max(
    0,
    rows.findIndex((r) => r.node.id === focusedId),
  );
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const [contextTarget, setContextTarget] = useState<MenuTarget>('schema');
  const rowRefs = useRef(new Map<string, HTMLDivElement>());

  const focusRow = (index: number) => {
    const row = rows[Math.min(Math.max(index, 0), rows.length - 1)];
    if (!row) return;
    setFocusedId(row.node.id);
    rowRefs.current.get(row.node.id)?.focus();
  };

  const activate = (node: TreeNode) => {
    if (node.kind === 'relationship') {
      if (node.target) onOpen(node.target, 'relationships');
      return;
    }
    if (node.object && node.kind !== 'database' && node.kind !== 'group') {
      onOpen(node.object, isObjectNode(node) ? undefined : node.section);
      return;
    }
    if (isExpandable(node)) setOpen(node.id, !isOpen(node.id));
  };

  // Rows get handlers that never change identity; they call the latest logic.
  const latest = useRef({ byId, activate, setOpen, isOpen, navigate });
  useLayoutEffect(() => {
    latest.current = { byId, activate, setOpen, isOpen, navigate };
  });
  const handlers = useMemo<RowHandlers>(
    () => ({
      register: (id, el) => {
        if (el) rowRefs.current.set(id, el);
        else rowRefs.current.delete(id);
      },
      focus: (id) => setFocusedId(id),
      toggle: (id) => latest.current.setOpen(id, !latest.current.isOpen(id)),
      activate: (id) => {
        const row = latest.current.byId.get(id);
        if (row) latest.current.activate(row.node);
      },
      setMenu: (id) => setMenuFor(id),
      refocus: (id) => rowRefs.current.get(id)?.focus(),
      addToQuery: (object) =>
        objectActions(object, latest.current.navigate)
          .find((a) => a.id === 'query')
          ?.run(),
    }),
    [],
  );

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    // Leave modifier combinations (⌘K, Alt+digit, ⌘B…) to the global shortcuts.
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const row = rows[focusIndex];
    if (!row) return;
    const { node } = row;
    const expandable = isExpandable(node);
    const open = expandable && isOpen(node.id);

    switch (event.key) {
      case 'ArrowDown':
        focusRow(focusIndex + 1);
        break;
      case 'ArrowUp':
        focusRow(focusIndex - 1);
        break;
      case 'Home':
        focusRow(0);
        break;
      case 'End':
        focusRow(rows.length - 1);
        break;
      case 'ArrowRight':
        if (expandable && !open) setOpen(node.id, true);
        else if (open) focusRow(focusIndex + 1);
        break;
      case 'ArrowLeft':
        if (open) setOpen(node.id, false);
        else if (row.parentId) focusRow(rows.findIndex((r) => r.node.id === row.parentId));
        break;
      case 'Enter':
      case ' ':
        activate(node);
        break;
      case 'F10':
        if (!event.shiftKey) return;
        if (isObjectNode(node)) setMenuFor(node.id);
        break;
      case 'ContextMenu':
        if (isObjectNode(node)) setMenuFor(node.id);
        break;
      default:
        return;
    }
    event.preventDefault();
  };

  /** Tells the shared right-click menu which row it is about. */
  const onContextMenu = (event: MouseEvent<HTMLDivElement>) => {
    const id = (event.target as HTMLElement).closest<HTMLElement>('[data-node-id]')?.dataset.nodeId;
    const node = id ? byId.get(id)?.node : undefined;
    setContextTarget(node && isObjectNode(node) && node.object ? node.object : 'schema');
    if (id) setFocusedId(id);
  };

  const selectedKey = selected ? `${selected.kind}:${selected.name}` : null;

  return (
    <TreeContextMenu target={contextTarget}>
      <div
        role="tree"
        aria-label={label}
        onKeyDown={onKeyDown}
        onContextMenu={onContextMenu}
        className={cn('flex flex-col py-0.5 outline-none', className)}
      >
        {rows.map((row, index) => (
          <Row
            key={row.node.id}
            node={row.node}
            level={row.level}
            posInSet={row.posInSet}
            setSize={row.setSize}
            open={isExpandable(row.node) && isOpen(row.node.id)}
            focused={index === focusIndex}
            selected={selectedKey !== null && isObjectNode(row.node) && row.node.id === selectedKey}
            menuOpen={menuFor === row.node.id}
            query={row.node.match ? query : ''}
            queryButton={queryButtons}
            handlers={handlers}
          />
        ))}
      </div>
    </TreeContextMenu>
  );
}

interface RowProps {
  node: TreeNode;
  level: number;
  posInSet: number;
  setSize: number;
  open: boolean;
  focused: boolean;
  selected: boolean;
  menuOpen: boolean;
  /** The search text to highlight, or '' when this row's label did not match. */
  query: string;
  queryButton: boolean;
  handlers: RowHandlers;
}

const Row = memo(function Row({
  node,
  level,
  posInSet,
  setSize,
  open,
  focused,
  selected,
  menuOpen,
  query,
  queryButton,
  handlers,
}: RowProps) {
  const expandable = isExpandable(node);
  const object = isObjectNode(node) ? node.object : undefined;
  const mono = node.kind !== 'group' && node.kind !== 'section';
  const id = node.id;

  return (
    <div
      ref={(el) => handlers.register(id, el)}
      role="treeitem"
      data-node-id={id}
      aria-label={node.label}
      aria-level={level}
      aria-posinset={posInSet}
      aria-setsize={setSize}
      aria-expanded={expandable ? open : undefined}
      aria-selected={object ? selected : undefined}
      tabIndex={focused ? 0 : -1}
      onFocus={() => handlers.focus(id)}
      onClick={() => handlers.activate(id)}
      title={node.detail ? `${node.label} — ${node.detail}` : node.label}
      style={{ paddingLeft: `${(level - 1) * 0.75 + 0.25}rem` }}
      className={cn(
        'group/row relative flex h-6 shrink-0 cursor-pointer items-center gap-1 pr-1 text-xs outline-none select-none',
        'hover:bg-surface-hover focus-visible:bg-surface-hover focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset',
        selected && 'bg-accent-muted hover:bg-accent-muted',
        node.kind === 'group' && 'text-2xs font-medium tracking-wide text-fg-muted uppercase',
        node.kind === 'section' && 'text-fg-muted',
      )}
    >
      {expandable ? (
        <span
          aria-hidden
          onClick={(event) => {
            event.stopPropagation();
            handlers.toggle(id);
          }}
          className="flex size-4 shrink-0 items-center justify-center rounded-sm text-fg-subtle hover:text-fg"
        >
          <ChevronRight className={cn('size-3 transition-transform', open && 'rotate-90')} />
        </span>
      ) : (
        <span aria-hidden className="size-4 shrink-0" />
      )}
      {createElement(iconFor(node), {
        'aria-hidden': true,
        className: cn(
          'size-3.5 shrink-0',
          node.kind === 'database' || object ? 'text-accent' : 'text-fg-subtle',
          node.badges?.includes('PK') && 'text-warning',
        ),
      })}
      <span
        className={cn(
          'min-w-[2.5rem] truncate',
          mono && 'font-mono',
          node.kind === 'database' && 'font-semibold',
          selected ? 'text-accent' : node.kind === 'group' ? '' : 'text-fg',
        )}
      >
        <Highlighted text={node.label} query={query} />
      </span>
      {node.badges?.map((badge) => (
        <span
          key={badge}
          className={cn('shrink-0 font-mono text-[0.6rem] font-semibold', BADGE_STYLES[badge])}
        >
          {badge}
        </span>
      ))}
      {node.detail && (
        <span
          className={cn(
            // Shrinks well before the name does, so names stay readable.
            'ml-auto min-w-0 shrink-[4] truncate pl-2 font-mono text-2xs text-fg-subtle tabular-nums',
            object && !menuOpen && 'group-hover/row:hidden group-focus-within/row:hidden',
            menuOpen && 'hidden',
          )}
        >
          {node.detail}
        </span>
      )}
      {object && (
        <span
          className={cn(
            'ml-auto shrink-0 items-center',
            menuOpen ? 'flex' : 'hidden group-hover/row:flex group-focus-within/row:flex',
          )}
        >
          {queryButton && (object.kind === 'table' || object.kind === 'view') && (
            <button
              type="button"
              tabIndex={-1}
              aria-label={`Add ${object.name} to query`}
              title="Add to query"
              onClick={(event) => {
                event.stopPropagation();
                handlers.addToQuery(object);
              }}
              className="flex size-6 items-center justify-center rounded-sm text-fg-muted hover:bg-accent-muted hover:text-accent"
            >
              <Plus className="size-3.5" />
            </button>
          )}
          <RowActionsButton
            object={object}
            open={menuOpen}
            onOpenChange={(value) => handlers.setMenu(value ? id : null)}
            onClosed={() => handlers.refocus(id)}
          />
        </span>
      )}
    </div>
  );
});

export function TreeMessage({ children }: { children: ReactNode }) {
  return <p className="px-3 py-3 text-xs text-fg-subtle">{children}</p>;
}
