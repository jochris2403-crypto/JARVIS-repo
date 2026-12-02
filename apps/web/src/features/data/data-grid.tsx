import type { Cell, ColumnInfo, TableInfo } from '@jarvis/shared';
import {
  getCoreRowModel,
  useReactTable,
  type ColumnDef,
  type ColumnSizingState,
  type Header,
} from '@tanstack/react-table';
import { useVirtualizer } from '@tanstack/react-virtual';
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  EyeOff,
  KeyRound,
  Link2,
  MoveLeft,
  MoveRight,
  PanelRightOpen,
  RotateCcw,
} from 'lucide-react';
import {
  memo,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from 'react';
import { Checkbox } from '@/components/ui/checkbox';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { columnKeys } from '@/features/explorer/tree-model';
import { copyText } from '@/lib/clipboard';
import { notify } from '@/lib/notify';
import { cn, formatCount } from '@/lib/utils';
import { useUiStore } from '@/stores/ui-store';
import { CellValue } from './cell';
import { cellTitle, toTsv } from './cell-format';
import { CellEditor, type CellEdit } from './editing/cell-editor';
import type { RowOverlay } from './editing/pending-store';
import { writeAsCell } from './editing/values';
import { columnCategory, type DataView } from './spec';

export const ROW_HEIGHT_REM = 1.75;
const DEFAULT_WIDTH_REM = 10;
const MIN_WIDTH_REM = 3.5;
const SELECT_WIDTH_REM = 4.5;

type Row = { index: number; id: string; cells: Cell[] };

interface Point {
  row: number;
  col: number;
}

export interface DataGridProps {
  table: TableInfo;
  /** Visible columns, in display order. */
  columns: string[];
  /** Column order of `rows`. */
  fetched: string[];
  rows: Cell[][];
  /** Row number of the first row (for the # column). */
  firstRowNumber: number;
  /** Stable row ids (primary key based where possible). */
  rowIds: string[];
  sort: DataView['sort'];
  /** Header filter text by column, as committed. */
  columnFilters: Record<string, string>;
  /** Problem with a header filter, by column. */
  filterErrors: Record<string, string>;
  widths: Record<string, number>;
  selected: ReadonlySet<string>;
  loading: boolean;
  onSort: (column: string, direction: 'asc' | 'desc' | null, multi: boolean) => void;
  onColumnFilter: (column: string, text: string) => void;
  onResize: (column: string, widthRem: number | null) => void;
  onMove: (column: string, toIndex: number) => void;
  onHide: (column: string) => void;
  onToggleRow: (index: number, extend: boolean) => void;
  onToggleAll: (select: boolean) => void;
  onOpenRecord: (index: number) => void;
  /** Present when rows can be edited: staged values, and typing into cells. */
  editing?: GridEditing;
}

export interface GridEditing {
  /** Staged values and deletions, by row id. */
  overlay: ReadonlyMap<string, RowOverlay>;
  /** Columns that can be typed into in the grid (others are edited in the form). */
  inline: ReadonlySet<string>;
  onCellEdit: (rowIndex: number, column: string, edit: CellEdit) => void;
}

/**
 * The record grid. Data arrives one page at a time from the server (sorting, filtering
 * and paging happen there); the grid renders only the rows on screen, so a 1,000-row
 * page stays smooth. TanStack Table owns column sizing; order, visibility and widths
 * are persisted per table by the caller.
 */
export function DataGrid(props: DataGridProps) {
  const { table, columns, fetched, rows, rowIds, widths, selected, loading } = props;
  const rem = 16 * useUiStore((s) => s.uiScale);
  const gridId = useId();
  const byName = useMemo(() => new Map(table.columns.map((c) => [c.name, c])), [table]);
  const keys = useMemo(() => columnKeys(table), [table]);

  const data = useMemo<Row[]>(
    () => rows.map((cells, index) => ({ index, id: rowIds[index] ?? String(index), cells })),
    [rows, rowIds],
  );
  const positions = useMemo(() => new Map(fetched.map((name, i) => [name, i])), [fetched]);

  const columnDefs = useMemo<ColumnDef<Row>[]>(
    () =>
      columns.map((name) => ({
        id: name,
        accessorFn: (row) => row.cells[positions.get(name) ?? -1] ?? null,
        size: (widths[name] ?? DEFAULT_WIDTH_REM) * rem,
        minSize: MIN_WIDTH_REM * rem,
      })),
    [columns, positions, widths, rem],
  );

  // Sizes change live while dragging; they are saved (in rem) when the drag ends.
  const [sizing, setSizing] = useState<ColumnSizingState>({});
  // TanStack Table manages its own memoisation; the React Compiler leaves this hook alone.
  // eslint-disable-next-line react-hooks/incompatible-library
  const grid = useReactTable({
    data,
    columns: columnDefs,
    getCoreRowModel: getCoreRowModel(),
    getRowId: (row) => row.id,
    manualSorting: true,
    manualFiltering: true,
    manualPagination: true,
    columnResizeMode: 'onChange',
    state: { columnSizing: sizing },
    onColumnSizingChange: setSizing,
  });
  const resizing = grid.getState().columnSizingInfo.isResizingColumn;
  const wasResizing = useRef<string | false>(false);
  useEffect(() => {
    if (wasResizing.current && !resizing) {
      const column = wasResizing.current;
      const px = sizing[column];
      if (px !== undefined) props.onResize(column, Math.round((px / rem) * 4) / 4);
      setSizing({});
    }
    wasResizing.current = resizing;
    // Only reacts to a resize ending.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resizing]);

  const headers = grid.getHeaderGroups()[0]?.headers ?? [];
  const rowHeight = ROW_HEIGHT_REM * rem;
  const totalWidth = SELECT_WIDTH_REM * rem + headers.reduce((sum, h) => sum + h.getSize(), 0);

  const scroller = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({
    count: data.length,
    getScrollElement: () => scroller.current,
    estimateSize: () => rowHeight,
    overscan: 12,
    // Used until the real size is measured (and where it cannot be, e.g. in tests).
    initialRect: { width: 1200, height: 800 },
  });

  // Only the columns in view are rendered: wide tables have dozens.
  // Widths change with the column definitions and while a column is being resized.
  const widthsPx = useMemo(
    () => headers.map((h) => h.getSize()),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [columnDefs, sizing],
  );
  const columnVirtualizer = useVirtualizer({
    horizontal: true,
    count: headers.length,
    getScrollElement: () => scroller.current,
    estimateSize: (i) => widthsPx[i] ?? DEFAULT_WIDTH_REM * rem,
    // Columns start after the sticky selection column.
    scrollMargin: SELECT_WIDTH_REM * rem,
    overscan: 3,
    initialRect: { width: 1200, height: 800 },
  });
  useEffect(() => columnVirtualizer.measure(), [widthsPx, columnVirtualizer]);
  const virtualColumns = columnVirtualizer.getVirtualItems();
  const firstColumn = virtualColumns[0]?.index ?? 0;
  const lastColumn = virtualColumns.at(-1)?.index ?? -1;
  const columnsWidth = widthsPx.reduce((a, b) => a + b, 0);
  const leftPad = virtualColumns[0] ? virtualColumns[0].start - SELECT_WIDTH_REM * rem : 0;
  const rightPad = virtualColumns.at(-1)
    ? columnsWidth - (virtualColumns.at(-1)!.end - SELECT_WIDTH_REM * rem)
    : 0;
  const numeric = useMemo(
    () =>
      columns.map((name) => {
        const info = byName.get(name);
        return info ? columnCategory(info) === 'numeric' : false;
      }),
    [columns, byName],
  );

  // ── Cell selection (click, shift-click, drag; arrows) and copying ──
  const [anchor, setAnchor] = useState<Point | null>(null);
  const [focus, setFocus] = useState<Point | null>(null);
  const dragging = useRef(false);
  useEffect(() => {
    const stop = () => (dragging.current = false);
    window.addEventListener('mouseup', stop);
    return () => window.removeEventListener('mouseup', stop);
  }, []);
  // A new page or column set invalidates cell coordinates.
  const shape = `${rows.length}:${columns.join('\u0000')}:${props.firstRowNumber}`;
  const [selectionShape, setSelectionShape] = useState(shape);
  const [editingCell, setEditingCell] = useState<Point | null>(null);
  if (selectionShape !== shape) {
    setSelectionShape(shape);
    setAnchor(null);
    setFocus(null);
    setEditingCell(null);
  }

  /** Starts typing into a cell; false when the cell cannot be edited in the grid. */
  const startEdit = (row: number, col: number): boolean => {
    const name = columns[col];
    const rowId = data[row]?.id;
    const editing = props.editing;
    if (!editing || !name || !rowId || !editing.inline.has(name)) return false;
    if (editing.overlay.get(rowId)?.deleted) return false;
    setAnchor({ row, col });
    setFocus({ row, col });
    setEditingCell({ row, col });
    return true;
  };

  const range =
    anchor && focus
      ? {
          top: Math.min(anchor.row, focus.row),
          bottom: Math.max(anchor.row, focus.row),
          left: Math.min(anchor.col, focus.col),
          right: Math.max(anchor.col, focus.col),
        }
      : null;

  const onCellMouseDown = (event: ReactMouseEvent, row: number, col: number) => {
    if (event.button !== 0) return;
    if (event.shiftKey && anchor) setFocus({ row, col });
    else {
      setAnchor({ row, col });
      setFocus({ row, col });
    }
    dragging.current = true;
    scroller.current?.focus({ preventScroll: true });
  };
  const onCellMouseEnter = (row: number, col: number) => {
    if (dragging.current) setFocus({ row, col });
  };

  const copySelection = async () => {
    let text: string;
    let what: string;
    if (range) {
      const names = columns.slice(range.left, range.right + 1);
      const picked = data
        .slice(range.top, range.bottom + 1)
        .map((r) => names.map((name) => r.cells[positions.get(name) ?? -1] ?? null));
      const cells = picked.length * names.length;
      text = toTsv(picked, cells > 1 ? names : undefined);
      what = cells === 1 ? 'cell' : `${formatCount(cells)} cells`;
    } else if (selected.size > 0) {
      const picked = data.filter((r) => selected.has(r.id));
      text = toTsv(
        picked.map((r) => columns.map((name) => r.cells[positions.get(name) ?? -1] ?? null)),
        columns,
      );
      what = `${formatCount(picked.length)} rows`;
    } else return;
    if (await copyText(text)) notify('success', `Copied ${what}`);
    else notify('error', 'Could not copy to the clipboard');
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    // Keys pressed in controls inside the grid (sort buttons, menus, checkboxes) are theirs.
    if (event.target !== event.currentTarget) return;
    const mod = event.metaKey || event.ctrlKey;
    if (mod && event.key.toLowerCase() === 'c') {
      event.preventDefault();
      void copySelection();
      return;
    }
    if (mod && event.key.toLowerCase() === 'a') {
      event.preventDefault();
      if (data.length > 0 && columns.length > 0) {
        setAnchor({ row: 0, col: 0 });
        setFocus({ row: data.length - 1, col: columns.length - 1 });
      }
      return;
    }
    if (event.altKey || mod) return;
    const current = focus ?? { row: 0, col: 0 };
    const moves: Record<string, Point> = {
      ArrowDown: { row: Math.min(current.row + 1, data.length - 1), col: current.col },
      ArrowUp: { row: Math.max(current.row - 1, 0), col: current.col },
      ArrowRight: { row: current.row, col: Math.min(current.col + 1, columns.length - 1) },
      ArrowLeft: { row: current.row, col: Math.max(current.col - 1, 0) },
      PageDown: { row: Math.min(current.row + 20, data.length - 1), col: current.col },
      PageUp: { row: Math.max(current.row - 20, 0), col: current.col },
      Home: { row: current.row, col: 0 },
      End: { row: current.row, col: columns.length - 1 },
    };
    const next = moves[event.key];
    if (next && data.length > 0) {
      event.preventDefault();
      setFocus(next);
      if (!event.shiftKey || !anchor) setAnchor(next);
      virtualizer.scrollToIndex(next.row, { align: 'auto' });
      columnVirtualizer.scrollToIndex(next.col, { align: 'auto' });
      return;
    }
    if (event.key === 'F2' && focus) {
      event.preventDefault();
      startEdit(focus.row, focus.col);
    } else if (event.key === 'Enter' && focus) {
      event.preventDefault();
      props.onOpenRecord(focus.row);
    } else if (event.key === ' ' && focus) {
      event.preventDefault();
      props.onToggleRow(focus.row, event.shiftKey);
    } else if (event.key === 'Escape' && range) {
      setAnchor(null);
      setFocus(null);
    }
  };

  // Rows get handlers that never change identity, so a memoised row re-renders only
  // when its own data does (scrolling mounts new rows; it does not repaint old ones).
  const latest = useRef({ onCellMouseDown, onCellMouseEnter, startEdit, props });
  useLayoutEffect(() => {
    latest.current = { onCellMouseDown, onCellMouseEnter, startEdit, props };
  });
  const rowHandlers = useMemo<RowHandlers>(
    () => ({
      mouseDown: (event, row, col) => latest.current.onCellMouseDown(event, row, col),
      mouseEnter: (row, col) => latest.current.onCellMouseEnter(row, col),
      toggle: (row, extend) => latest.current.props.onToggleRow(row, extend),
      open: (row) => latest.current.props.onOpenRecord(row),
      // Double-click types into the cell where that is possible, else opens the record.
      edit: (row, col) => {
        if (!latest.current.startEdit(row, col)) latest.current.props.onOpenRecord(row);
      },
    }),
    [],
  );

  // ── Column reordering by drag ──
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const dragColumn = useRef<string | null>(null);

  const pageIds = data.map((r) => r.id);
  const selectedOnPage = pageIds.filter((id) => selected.has(id)).length;
  const allSelected = pageIds.length > 0 && selectedOnPage === pageIds.length;
  const activeCellId = focus ? `${gridId}-r${focus.row}-c${focus.col}` : undefined;

  const items = virtualizer.getVirtualItems();
  const selectColumn = (
    <div
      className="sticky left-0 z-20 flex shrink-0 items-center gap-1.5 border-r border-border bg-surface px-2"
      style={{ width: SELECT_WIDTH_REM * rem }}
    />
  );

  return (
    <div
      ref={scroller}
      role="grid"
      aria-label={`Rows of ${table.name}`}
      aria-rowcount={data.length + 1}
      aria-colcount={columns.length + 1}
      aria-multiselectable
      aria-busy={loading}
      aria-activedescendant={activeCellId}
      tabIndex={0}
      onKeyDown={onKeyDown}
      className={cn(
        'relative min-h-0 flex-1 overflow-auto bg-surface text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset',
        loading && 'cursor-progress',
      )}
    >
      <div style={{ width: totalWidth, minWidth: '100%' }}>
        {/* Header and filter row stay on top while scrolling. */}
        <div role="rowgroup" className="sticky top-0 z-30 bg-surface">
          <div role="row" aria-rowindex={1} className="flex border-b border-border">
            <div
              role="columnheader"
              className="sticky left-0 z-20 flex shrink-0 items-center gap-1.5 border-r border-border bg-surface px-2"
              style={{ width: SELECT_WIDTH_REM * rem, height: 2 * rem }}
            >
              <HeaderCheckbox
                label={
                  allSelected ? 'Deselect all rows on this page' : 'Select all rows on this page'
                }
                checked={allSelected}
                indeterminate={!allSelected && selectedOnPage > 0}
                disabled={pageIds.length === 0}
                onChange={(value) => props.onToggleAll(value)}
              />
              <span className="text-2xs text-fg-subtle">#</span>
            </div>
            {leftPad > 0 && <div aria-hidden className="shrink-0" style={{ width: leftPad }} />}
            {headers.slice(firstColumn, lastColumn + 1).map((header, offset) => {
              const index = firstColumn + offset;
              return (
                <HeaderCell
                  key={header.id}
                  header={header}
                  index={index}
                  info={byName.get(header.id)}
                  markers={keys.get(header.id) ?? []}
                  sort={props.sort}
                  dropTarget={dropTarget === header.id}
                  last={index === headers.length - 1}
                  height={2 * rem}
                  onSort={props.onSort}
                  onResetWidth={() => props.onResize(header.id, null)}
                  onMove={(to) => props.onMove(header.id, to)}
                  onHide={() => props.onHide(header.id)}
                  onDragStart={() => (dragColumn.current = header.id)}
                  onDragOver={() => {
                    if (dragColumn.current && dragColumn.current !== header.id)
                      setDropTarget(header.id);
                  }}
                  onDragEnd={() => {
                    dragColumn.current = null;
                    setDropTarget(null);
                  }}
                  onDrop={() => {
                    if (dragColumn.current && dragColumn.current !== header.id) {
                      props.onMove(dragColumn.current, index);
                    }
                    dragColumn.current = null;
                    setDropTarget(null);
                  }}
                />
              );
            })}
            {rightPad > 0 && <div aria-hidden className="shrink-0" style={{ width: rightPad }} />}
          </div>
          <div role="row" aria-label="Column filters" className="flex border-b border-border">
            {selectColumn}
            {leftPad > 0 && <div aria-hidden className="shrink-0" style={{ width: leftPad }} />}
            {headers.slice(firstColumn, lastColumn + 1).map((header) => (
              <FilterCell
                key={header.id}
                column={header.id}
                info={byName.get(header.id)}
                width={header.getSize()}
                value={props.columnFilters[header.id] ?? ''}
                error={props.filterErrors[header.id]}
                onChange={(text) => props.onColumnFilter(header.id, text)}
              />
            ))}
            {rightPad > 0 && <div aria-hidden className="shrink-0" style={{ width: rightPad }} />}
          </div>
        </div>

        <div role="rowgroup" style={{ height: virtualizer.getTotalSize(), position: 'relative' }}>
          {items.map((item) => {
            const row = data[item.index]!;
            const rowInRange =
              range !== null && item.index >= range.top && item.index <= range.bottom;
            const overlay = props.editing?.overlay.get(row.id);
            const editingHere = editingCell?.row === item.index ? editingCell.col : -1;
            const editingName = editingHere >= 0 ? columns[editingHere] : undefined;
            const editingInfo = editingName ? byName.get(editingName) : undefined;
            const editor =
              editingName && editingInfo ? (
                <CellEditor
                  column={editingInfo}
                  stored={row.cells[positions.get(editingName) ?? -1] ?? null}
                  pending={overlay?.values[editingName]}
                  onDone={(edit) => {
                    setEditingCell(null);
                    props.editing?.onCellEdit(item.index, editingName, edit);
                    scroller.current?.focus({ preventScroll: true });
                  }}
                />
              ) : null;
            return (
              <GridRow
                key={row.id}
                row={row}
                index={item.index}
                start={item.start}
                height={rowHeight}
                selectWidth={SELECT_WIDTH_REM * rem}
                rowNumber={props.firstRowNumber + item.index}
                selected={selected.has(row.id)}
                columns={columns}
                positions={positions}
                widths={widthsPx}
                numeric={numeric}
                firstColumn={firstColumn}
                lastColumn={lastColumn}
                leftPad={leftPad}
                rightPad={rightPad}
                rangeLeft={rowInRange ? range.left : -1}
                rangeRight={rowInRange ? range.right : -1}
                activeColumn={focus?.row === item.index ? focus.col : -1}
                gridId={gridId}
                handlers={rowHandlers}
                overlay={overlay}
                editingColumn={editingHere}
                editor={editor}
              />
            );
          })}
        </div>
      </div>
    </div>
  );
}

interface RowHandlers {
  mouseDown: (event: ReactMouseEvent, row: number, col: number) => void;
  mouseEnter: (row: number, col: number) => void;
  toggle: (row: number, extend: boolean) => void;
  open: (row: number) => void;
  edit: (row: number, col: number) => void;
}

/** A staged (not yet saved) value. */
function PendingValue({ value }: { value: RowOverlay['values'][string] }) {
  const shown = writeAsCell(value);
  if (shown !== null && typeof shown === 'object' && 'default' in shown) {
    return <span className="text-fg-subtle italic">DEFAULT</span>;
  }
  return <CellValue value={shown} />;
}

const GridRow = memo(function GridRow({
  row,
  index,
  start,
  height,
  selectWidth,
  rowNumber,
  selected,
  columns,
  positions,
  widths,
  numeric,
  firstColumn,
  lastColumn,
  leftPad,
  rightPad,
  rangeLeft,
  rangeRight,
  activeColumn,
  gridId,
  handlers,
  overlay,
  editingColumn,
  editor,
}: {
  row: Row;
  index: number;
  start: number;
  height: number;
  selectWidth: number;
  rowNumber: number;
  selected: boolean;
  columns: string[];
  positions: Map<string, number>;
  widths: number[];
  numeric: boolean[];
  firstColumn: number;
  lastColumn: number;
  leftPad: number;
  rightPad: number;
  /** Columns of the selected cell range in this row, or -1. */
  rangeLeft: number;
  rangeRight: number;
  activeColumn: number;
  gridId: string;
  handlers: RowHandlers;
  /** Staged changes to this row. */
  overlay: RowOverlay | undefined;
  /** Column being typed into, or -1. */
  editingColumn: number;
  editor: ReactNode;
}) {
  const cells = [];
  const deleted = overlay?.deleted === true;
  for (let col = firstColumn; col <= lastColumn; col++) {
    const name = columns[col]!;
    const value = row.cells[positions.get(name) ?? -1] ?? null;
    const inRange = col >= rangeLeft && col <= rangeRight;
    const pending = overlay?.values[name];
    const staged = pending !== undefined;
    const editingThis = editingColumn === col;
    cells.push(
      <div
        key={columns[col]}
        id={`${gridId}-r${index}-c${col}`}
        role="gridcell"
        aria-colindex={col + 2}
        aria-selected={inRange}
        onMouseDown={(event) => handlers.mouseDown(event, index, col)}
        onMouseEnter={() => handlers.mouseEnter(index, col)}
        onDoubleClick={() => handlers.edit(index, col)}
        title={staged ? 'Edited, not saved yet' : cellTitle(value)}
        data-pending={staged || undefined}
        className={cn(
          'flex shrink-0 items-center truncate border-r border-border px-2 font-mono select-none',
          numeric[col] && 'justify-end tabular-nums',
          staged && 'bg-warning-muted',
          inRange && 'bg-accent/15',
          activeColumn === col && 'outline-1 -outline-offset-1 outline-accent',
          editingThis && 'px-0.5',
        )}
        style={{ width: widths[col] }}
      >
        {editingThis ? (
          editor
        ) : (
          <span className="truncate">
            {staged ? <PendingValue value={pending} /> : <CellValue value={value} />}
          </span>
        )}
      </div>,
    );
  }
  return (
    <div
      role="row"
      aria-rowindex={index + 2}
      aria-selected={selected}
      data-deleted={deleted || undefined}
      title={deleted ? 'Will be deleted when the pending changes are applied' : undefined}
      className={cn(
        'group absolute left-0 flex w-full border-b border-border',
        selected ? 'bg-accent-muted' : 'hover:bg-surface-hover',
        deleted && 'bg-danger-muted text-fg-muted line-through',
      )}
      style={{ transform: `translateY(${start}px)`, height }}
    >
      <div
        role="gridcell"
        className={cn(
          'sticky left-0 z-10 flex shrink-0 items-center gap-1.5 border-r border-border px-2',
          selected ? 'bg-accent-muted' : 'bg-surface group-hover:bg-surface-hover',
        )}
        style={{ width: selectWidth }}
      >
        <Checkbox
          aria-label={`Select row ${rowNumber}`}
          checked={selected}
          // Click (not change) carries Shift, for selecting a range.
          onClick={(event) => handlers.toggle(index, event.shiftKey)}
          onChange={() => undefined}
        />
        <button
          type="button"
          tabIndex={-1}
          title="Open record"
          aria-label={`Open row ${rowNumber}`}
          onClick={() => handlers.open(index)}
          className="flex min-w-0 flex-1 items-center justify-between font-mono text-2xs text-fg-subtle tabular-nums hover:text-accent"
        >
          {formatCount(rowNumber)}
          <PanelRightOpen className="hidden size-3 group-hover:block" />
        </button>
      </div>
      {leftPad > 0 && <div aria-hidden className="shrink-0" style={{ width: leftPad }} />}
      {cells}
      {rightPad > 0 && <div aria-hidden className="shrink-0" style={{ width: rightPad }} />}
    </div>
  );
});

function HeaderCheckbox({
  label,
  checked,
  indeterminate,
  disabled,
  onChange,
}: {
  label: string;
  checked: boolean;
  indeterminate: boolean;
  disabled: boolean;
  onChange: (checked: boolean) => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = indeterminate;
  }, [indeterminate]);
  return (
    <Checkbox
      ref={ref}
      aria-label={label}
      aria-checked={indeterminate ? 'mixed' : checked}
      checked={checked}
      disabled={disabled}
      onChange={(e) => onChange(e.target.checked)}
    />
  );
}

function HeaderCell({
  header,
  index,
  info,
  markers,
  sort,
  dropTarget,
  last,
  height,
  onSort,
  onResetWidth,
  onMove,
  onHide,
  onDragStart,
  onDragOver,
  onDragEnd,
  onDrop,
}: {
  header: Header<Row, unknown>;
  index: number;
  info: ColumnInfo | undefined;
  markers: string[];
  sort: DataView['sort'];
  dropTarget: boolean;
  last: boolean;
  height: number;
  onSort: DataGridProps['onSort'];
  onResetWidth: () => void;
  onMove: (to: number) => void;
  onHide: () => void;
  onDragStart: () => void;
  onDragOver: () => void;
  onDragEnd: () => void;
  onDrop: () => void;
}) {
  const name = header.id;
  const sortIndex = sort.findIndex((s) => s.column === name);
  const direction = sortIndex === -1 ? null : sort[sortIndex]!.direction;
  const next = direction === null ? 'asc' : direction === 'asc' ? 'desc' : null;
  const ariaSort = direction === 'asc' ? 'ascending' : direction === 'desc' ? 'descending' : 'none';

  return (
    <div
      role="columnheader"
      aria-sort={ariaSort}
      aria-colindex={index + 2}
      draggable
      onDragStart={(event) => {
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', name);
        onDragStart();
      }}
      onDragOver={(event) => {
        event.preventDefault();
        onDragOver();
      }}
      onDragEnd={onDragEnd}
      onDrop={(event) => {
        event.preventDefault();
        onDrop();
      }}
      className={cn(
        'group/h relative flex shrink-0 items-center border-r border-border bg-surface',
        dropTarget && 'shadow-[inset_2px_0_0_var(--accent)]',
      )}
      style={{ width: header.getSize(), height }}
    >
      <button
        type="button"
        onClick={(event) => onSort(name, next, event.shiftKey)}
        title={`${name}${info ? ` — ${info.columnType}${info.nullable ? '' : ' not null'}` : ''}\nClick to sort, Shift-click to add to the sort, drag to move`}
        className="flex h-full min-w-0 flex-1 items-center gap-1 pl-2 text-left focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset"
      >
        {markers.includes('PK') && (
          <KeyRound aria-label="Primary key" className="size-3 shrink-0 text-warning" />
        )}
        {markers.includes('FK') && (
          <Link2 aria-label="Foreign key" className="size-3 shrink-0 text-accent" />
        )}
        <span className="min-w-0 truncate font-mono font-medium text-fg">{name}</span>
        {direction && (
          <span className="flex shrink-0 items-center text-accent">
            {direction === 'asc' ? (
              <ArrowUp className="size-3" />
            ) : (
              <ArrowDown className="size-3" />
            )}
            {sort.length > 1 && <span className="font-mono text-[0.6rem]">{sortIndex + 1}</span>}
          </span>
        )}
        <span className="ml-auto shrink-0 truncate pl-1 font-mono text-[0.6rem] text-fg-subtle">
          {info?.dataType}
        </span>
      </button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label={`Column options for ${name}`}
            className="flex h-full w-5 shrink-0 items-center justify-center text-fg-subtle opacity-0 group-hover/h:opacity-100 hover:text-fg focus-visible:opacity-100 data-[state=open]:opacity-100"
          >
            <ChevronDown className="size-3" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-52">
          <DropdownMenuItem onSelect={() => onSort(name, 'asc', false)}>
            <ArrowUp /> Sort ascending
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => onSort(name, 'desc', false)}>
            <ArrowDown /> Sort descending
          </DropdownMenuItem>
          {direction && (
            <DropdownMenuItem onSelect={() => onSort(name, null, true)}>
              <RotateCcw /> Remove from sort
            </DropdownMenuItem>
          )}
          <DropdownMenuSeparator />
          <DropdownMenuItem disabled={index === 0} onSelect={() => onMove(index - 1)}>
            <MoveLeft /> Move left
          </DropdownMenuItem>
          <DropdownMenuItem disabled={last} onSelect={() => onMove(index + 1)}>
            <MoveRight /> Move right
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={onResetWidth}>
            <RotateCcw /> Reset width
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={onHide}>
            <EyeOff /> Hide column
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {/* Resize handle; double-click resets the width. */}
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label={`Resize ${name}`}
        onMouseDown={header.getResizeHandler()}
        onTouchStart={header.getResizeHandler()}
        onDoubleClick={onResetWidth}
        className={cn(
          'absolute top-0 right-0 z-10 h-full w-1.5 translate-x-1/2 cursor-col-resize hover:bg-accent/50',
          header.column.getIsResizing() && 'bg-accent',
        )}
      />
    </div>
  );
}

/** Header quick filter; commits 300 ms after typing stops. */
function FilterCell({
  column,
  info,
  width,
  value,
  error,
  onChange,
}: {
  column: string;
  info: ColumnInfo | undefined;
  width: number;
  value: string;
  error?: string;
  onChange: (text: string) => void;
}) {
  const [draft, setDraft] = useState(value);
  const [committed, setCommitted] = useState(value);
  // Follow outside changes (e.g. "Clear filters").
  if (value !== committed) {
    setCommitted(value);
    setDraft(value);
  }
  useEffect(() => {
    if (draft === value) return;
    const timer = setTimeout(() => onChange(draft), 300);
    return () => clearTimeout(timer);
  }, [draft, value, onChange]);

  const category = info ? columnCategory(info) : 'text';
  const filterable = category === 'text' || category === 'numeric' || category === 'temporal';
  const hint =
    category === 'numeric'
      ? 'Equals; or > 5, 1..9, NULL'
      : category === 'temporal'
        ? 'Contains; or > 2024-01-01, a..b, NULL'
        : filterable
          ? 'Contains; or = exact, NULL, !NULL'
          : 'NULL or !NULL';
  const placeholder = category === 'numeric' ? '= > 1..9' : filterable ? 'filter…' : 'NULL?';

  return (
    <div
      role="gridcell"
      className="flex shrink-0 items-center border-r border-border px-1 py-0.5"
      style={{ width }}
    >
      <input
        type="text"
        aria-label={`Filter ${column}`}
        aria-invalid={error ? true : undefined}
        title={error ?? `Filter: ${hint}`}
        placeholder={placeholder}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Enter') onChange(draft);
          if (e.key === 'Escape' && draft) setDraft('');
        }}
        className={cn(
          'h-6 w-full min-w-0 rounded-sm border border-transparent bg-transparent px-1.5 font-mono text-2xs text-fg placeholder:text-fg-subtle/60 hover:border-border focus-visible:border-accent focus-visible:bg-surface-raised focus-visible:outline-none',
          value && 'border-accent/40 bg-accent-muted',
          error && 'border-danger bg-danger-muted',
        )}
      />
    </div>
  );
}
