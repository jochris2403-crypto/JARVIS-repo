import { ChevronRight, GripVertical, type LucideIcon, Move, X } from 'lucide-react';
import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { ResizeHandle } from '@/components/ui/resize-handle';
import { Tooltip } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import {
  DOCK_ZONES,
  PANEL_MIN,
  PANEL_ORDER,
  ZONE_SIZE,
  useDockStore,
  type DockPanelId,
  type DockZone,
} from './dock-store';
import { ZONE_ICON, ZONE_LABEL } from './zones';

const DRAG_TYPE = 'application/x-stark-panel';

export interface DockPanel {
  title: string;
  icon: LucideIcon;
  /** Buttons shown in the panel's header, before the move menu. */
  actions?: ReactNode;
  /** Hides the panel (terminal, chat); panels without it are always shown. */
  onClose?: () => void;
  content: ReactNode;
}

/**
 * The editor in the middle, with panels docked on its left, its right or below it.
 * Panels move by dragging their header onto an edge, or with their Move menu;
 * two panels on the same edge share it, split by a draggable divider.
 */
export function DockLayout({
  panels,
  children,
}: {
  panels: Partial<Record<DockPanelId, DockPanel>>;
  children: ReactNode;
}) {
  const zones = useDockStore((s) => s.zones);
  const size = useDockStore((s) => s.size);
  const setSize = useDockStore((s) => s.setSize);
  const resetSize = useDockStore((s) => s.resetSize);
  const dragging = useDockStore((s) => s.dragging);

  const inZone = (zone: DockZone) => PANEL_ORDER.filter((id) => panels[id] && zones[id] === zone);
  const left = inZone('left');
  const right = inZone('right');
  const bottom = inZone('bottom');
  const handle = (zone: DockZone, edge: 'right' | 'left' | 'top') => (
    <ResizeHandle
      edge={edge}
      label={`Resize the ${zone} panel area`}
      width={size[zone]}
      min={ZONE_SIZE[zone].min}
      max={ZONE_SIZE[zone].max}
      onResize={(px) => setSize(zone, px)}
      onReset={() => resetSize(zone)}
    />
  );

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-0 flex-1">
        {left.length > 0 && (
          <>
            <Zone zone="left" ids={left} panels={panels} style={{ width: size.left }} />
            {handle('left', 'right')}
          </>
        )}
        <div className="flex min-w-[240px] flex-1 flex-col">{children}</div>
        {right.length > 0 && (
          <>
            {handle('right', 'left')}
            <Zone zone="right" ids={right} panels={panels} style={{ width: size.right }} />
          </>
        )}
      </div>
      {bottom.length > 0 && (
        <>
          {handle('bottom', 'top')}
          <Zone
            zone="bottom"
            ids={bottom}
            panels={panels}
            style={{ height: size.bottom, maxHeight: 'calc(100% - 120px)' }}
          />
        </>
      )}
      {dragging && <DropTargets panel={dragging} />}
    </div>
  );
}

function Zone({
  zone,
  ids,
  panels,
  style,
}: {
  zone: DockZone;
  ids: DockPanelId[];
  panels: Partial<Record<DockPanelId, DockPanel>>;
  style: React.CSSProperties;
}) {
  const split = useDockStore((s) => s.split[zone]);
  const setSplit = useDockStore((s) => s.setSplit);
  const collapsed = useDockStore((s) => s.collapsed);
  const ref = useRef<HTMLDivElement>(null);
  // Side by side below the editor; stacked on the left and right.
  const row = zone === 'bottom';
  const open = ids.filter((id) => !collapsed.includes(id));
  // Two open panels share the zone by a divider; three or more share it equally, each
  // at least PANEL_MIN, and the zone scrolls when they do not fit.
  const crowded = open.length >= 3;
  const min = row ? { minWidth: PANEL_MIN.bottom } : { minHeight: PANEL_MIN[zone] };
  return (
    <div
      ref={ref}
      data-dock-zone={zone}
      className={cn(
        // Beside the editor a zone gives way in a narrow window, down to its minimum;
        // the editor keeps its own 240px.
        'flex min-h-0 bg-surface',
        row ? 'min-w-0 shrink-0 flex-row border-t border-border' : 'shrink flex-col',
        crowded &&
          (row ? 'overflow-x-auto overflow-y-hidden' : 'overflow-x-hidden overflow-y-auto'),
        zone === 'left' && 'max-w-[calc(100%-260px)] border-r border-border',
        zone === 'right' && 'max-w-[calc(100%-260px)] border-l border-border',
      )}
      style={row ? style : { ...style, minWidth: ZONE_SIZE[zone].min }}
    >
      {ids.map((id, i) => {
        const folded = collapsed.includes(id);
        const divided = open.length === 2 && id === open[0];
        return (
          <Fragment key={id}>
            {i > 0 && !(open.length === 2 && id === open[1] && ids[i - 1] === open[0]) && (
              <div aria-hidden className={cn('shrink-0 bg-border', row ? 'w-px' : 'h-px')} />
            )}
            <PanelFrame
              id={id}
              zone={zone}
              panel={panels[id]!}
              folded={folded}
              style={
                folded
                  ? undefined
                  : divided
                    ? { flexBasis: `${split * 100}%`, flexGrow: 0, ...min }
                    : min
              }
            />
            {divided && (
              <SplitHandle
                row={row}
                fraction={split}
                container={ref}
                onChange={(f) => setSplit(zone, f)}
                onReset={() => setSplit(zone, 0.5)}
              />
            )}
          </Fragment>
        );
      })}
    </div>
  );
}

/** The divider between two panels that share a zone. */
function SplitHandle({
  row,
  fraction,
  container,
  onChange,
  onReset,
}: {
  row: boolean;
  fraction: number;
  container: React.RefObject<HTMLDivElement | null>;
  onChange: (fraction: number) => void;
  onReset: () => void;
}) {
  const dragging = useRef(false);
  const at = (e: React.PointerEvent) => {
    const rect = container.current?.getBoundingClientRect();
    if (!rect) return;
    onChange(row ? (e.clientX - rect.left) / rect.width : (e.clientY - rect.top) / rect.height);
  };
  return (
    <div
      role="separator"
      aria-orientation={row ? 'vertical' : 'horizontal'}
      aria-label="Divide the space between the two panels"
      aria-valuenow={Math.round(fraction * 100)}
      aria-valuemin={15}
      aria-valuemax={85}
      tabIndex={0}
      title="Drag to divide · double-click to share equally"
      onPointerDown={(e) => {
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        dragging.current = true;
      }}
      onPointerMove={(e) => dragging.current && at(e)}
      onPointerUp={() => {
        dragging.current = false;
      }}
      onDoubleClick={onReset}
      onKeyDown={(e) => {
        const less = row ? 'ArrowLeft' : 'ArrowUp';
        const more = row ? 'ArrowRight' : 'ArrowDown';
        if (e.key === less) onChange(fraction - 0.05);
        else if (e.key === more) onChange(fraction + 0.05);
        else return;
        e.preventDefault();
      }}
      className={cn(
        // Its own gutter (it never covers the panels next to it), a hairline in the middle.
        'group/divider relative shrink-0 touch-none bg-bg select-none after:absolute after:bg-border after:transition-[background-color,box-shadow] after:duration-150',
        row
          ? 'w-[5px] cursor-col-resize after:inset-y-0 after:left-[2px] after:w-px'
          : 'h-[5px] cursor-row-resize after:inset-x-0 after:top-[2px] after:h-px',
        'hover:after:bg-accent hover:after:shadow-[0_0_0_1px_var(--accent-glow)] focus-visible:outline-none focus-visible:after:bg-accent',
      )}
    />
  );
}

function PanelFrame({
  id,
  zone,
  panel,
  folded,
  style,
}: {
  id: DockPanelId;
  zone: DockZone;
  panel: DockPanel;
  folded: boolean;
  style?: React.CSSProperties;
}) {
  const setDragging = useDockStore((s) => s.setDragging);
  const toggleCollapsed = useDockStore((s) => s.toggleCollapsed);
  const showTargets = useRef(0);
  const Icon = panel.icon;
  const fold = (
    <Tooltip content={folded ? `Unfold ${panel.title}` : `Fold ${panel.title}`}>
      <Button
        size="icon-xs"
        variant="ghost"
        aria-label={folded ? `Unfold ${panel.title}` : `Fold ${panel.title}`}
        aria-expanded={!folded}
        onClick={() => toggleCollapsed(id)}
      >
        <ChevronRight className={cn('transition-transform', !folded && 'rotate-90')} />
      </Button>
    </Tooltip>
  );
  if (folded && zone === 'bottom') {
    // Below the editor a folded panel is a narrow strip with its name running down it.
    return (
      <section
        aria-label={panel.title}
        data-dock-panel={id}
        data-folded
        className="flex w-7 shrink-0 flex-col items-center gap-1 bg-surface py-1"
      >
        {fold}
        <button
          type="button"
          onClick={() => toggleCollapsed(id)}
          className="flex min-h-0 flex-1 items-center gap-1.5 overflow-hidden text-[0.6875rem] font-semibold tracking-wide whitespace-nowrap text-fg-muted uppercase [writing-mode:vertical-rl] hover:text-fg"
        >
          <Icon className="size-3.5 shrink-0 rotate-90" />
          {panel.title}
        </button>
      </section>
    );
  }
  return (
    <section
      aria-label={panel.title}
      data-dock-panel={id}
      data-folded={folded || undefined}
      className={cn('flex min-h-0 min-w-0 flex-col', folded ? 'shrink-0' : 'flex-1')}
      style={style}
    >
      <header
        draggable
        onDragStart={(e) => {
          e.dataTransfer.setData(DRAG_TYPE, id);
          e.dataTransfer.effectAllowed = 'move';
          // Let the browser take its drag image before the drop targets cover the page.
          cancelAnimationFrame(showTargets.current);
          showTargets.current = requestAnimationFrame(() => setDragging(id));
        }}
        onDragEnd={() => {
          // A drag over within a frame (a wobble while clicking a header button) must not
          // show the drop targets afterwards: they would cover every panel.
          cancelAnimationFrame(showTargets.current);
          setDragging(null);
        }}
        title="Drag to move this panel to the left, right or bottom"
        className={cn(
          'group/dock flex h-7 shrink-0 cursor-grab items-center gap-1.5 bg-surface pr-1 pl-1.5 active:cursor-grabbing',
          !folded && 'border-b border-border',
        )}
      >
        <GripVertical className="size-3 shrink-0 text-fg-subtle opacity-60 group-hover/dock:opacity-100" />
        {fold}
        <Icon className="size-3.5 shrink-0 text-fg-muted" />
        <h2 className="max-w-[55%] min-w-0 shrink-0 truncate text-[0.6875rem] font-semibold tracking-wide text-fg-muted uppercase">
          {panel.title}
        </h2>
        <div className="ml-auto flex min-w-0 items-center gap-0.5">
          {/* When the panel is narrow its own controls scroll; move and hide always show. */}
          {!folded && panel.actions && (
            <div className="flex min-w-0 items-center gap-0.5 overflow-x-auto [scrollbar-width:none] [&>*]:shrink-0">
              {panel.actions}
            </div>
          )}
          <div className="flex shrink-0 items-center gap-0.5">
            <MoveMenu id={id} zone={zone} title={panel.title} />
            {panel.onClose && (
              <Tooltip content={`Hide the ${panel.title.toLowerCase()}`}>
                <Button
                  size="icon-xs"
                  variant="ghost"
                  aria-label={`Hide the ${panel.title.toLowerCase()}`}
                  onClick={panel.onClose}
                >
                  <X />
                </Button>
              </Tooltip>
            )}
          </div>
        </div>
      </header>
      {/* Folded panels keep their state (a terminal keeps running). */}
      <div className={cn('relative min-h-0 flex-1 overflow-hidden', folded && 'hidden')}>
        {panel.content}
      </div>
    </section>
  );
}

function MoveMenu({ id, zone, title }: { id: DockPanelId; zone: DockZone; title: string }) {
  const move = useDockStore((s) => s.move);
  const resetLayout = useDockStore((s) => s.resetLayout);
  return (
    <DropdownMenu>
      <Tooltip content="Move panel">
        <DropdownMenuTrigger asChild>
          <Button size="icon-xs" variant="ghost" aria-label={`Move the ${title.toLowerCase()}`}>
            <Move />
          </Button>
        </DropdownMenuTrigger>
      </Tooltip>
      <DropdownMenuContent align="end" className="w-48">
        <DropdownMenuLabel>Move {title.toLowerCase()} to</DropdownMenuLabel>
        {DOCK_ZONES.map((z) => {
          const ZoneIcon = ZONE_ICON[z];
          return (
            <DropdownMenuItem key={z} disabled={z === zone} onSelect={() => move(id, z)}>
              <ZoneIcon /> {ZONE_LABEL[z]}
              {z === zone && <span className="ml-auto text-2xs text-fg-subtle">current</span>}
            </DropdownMenuItem>
          );
        })}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={resetLayout}>Reset panel layout</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Drop zones shown while a panel header is dragged. */
function DropTargets({ panel }: { panel: DockPanelId }) {
  const move = useDockStore((s) => s.move);
  const setDragging = useDockStore((s) => s.setDragging);
  const current = useDockStore((s) => s.zones[panel]);
  const [over, setOver] = useState<DockZone | null>(null);
  useEffect(() => {
    // Never left on screen: a drag that ends anywhere, or any click or key after it
    // (none of which happen while a drag is still going on), hides the targets.
    const hide = () => setDragging(null);
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && hide();
    // The window losing focus (another app), not a field inside the page.
    const onBlur = (e: FocusEvent) => e.target === window && hide();
    const events = ['dragend', 'drop', 'pointerdown', 'mouseup'] as const;
    for (const type of events) window.addEventListener(type, hide, true);
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('blur', onBlur);
    return () => {
      for (const type of events) window.removeEventListener(type, hide, true);
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('blur', onBlur);
    };
  }, [setDragging]);
  const place: Record<DockZone, string> = {
    left: 'inset-y-2 left-2 w-[28%]',
    right: 'inset-y-2 right-2 w-[28%]',
    bottom: 'right-[calc(28%+1rem)] bottom-2 left-[calc(28%+1rem)] h-[38%]',
  };
  return (
    <div className="absolute inset-0 z-40" aria-hidden onDragLeave={() => setOver(null)}>
      {DOCK_ZONES.map((zone) => {
        const Icon = ZONE_ICON[zone];
        return (
          <div
            key={zone}
            data-drop-zone={zone}
            onDragOver={(e) => {
              if (!e.dataTransfer.types.includes(DRAG_TYPE)) return;
              e.preventDefault();
              e.dataTransfer.dropEffect = 'move';
              setOver(zone);
            }}
            onDrop={(e) => {
              e.preventDefault();
              move(panel, zone);
              setDragging(null);
            }}
            className={cn(
              'absolute flex flex-col items-center justify-center gap-1 rounded-lg border-2 border-dashed text-xs font-medium backdrop-blur-[1px] transition-colors',
              place[zone],
              over === zone
                ? 'border-accent bg-accent/25 text-accent'
                : 'border-accent/40 bg-accent/5 text-fg-muted',
            )}
          >
            <Icon className="size-5" />
            {ZONE_LABEL[zone]}
            {zone === current && <span className="text-2xs opacity-70">(here now)</span>}
          </div>
        );
      })}
    </div>
  );
}
