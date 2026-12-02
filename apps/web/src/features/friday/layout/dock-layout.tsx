import { GripVertical, type LucideIcon, Move, X } from 'lucide-react';
import { useRef, useState, type ReactNode } from 'react';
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
  const ref = useRef<HTMLDivElement>(null);
  // Side by side below the editor; stacked on the left and right.
  const row = zone === 'bottom';
  const [first, ...rest] = ids;
  return (
    <div
      ref={ref}
      data-dock-zone={zone}
      className={cn(
        'flex min-h-0 min-w-0 shrink-0 bg-surface',
        row ? 'flex-row border-t border-border' : 'flex-col',
        zone === 'left' && 'max-w-[calc(100%-260px)] border-r border-border',
        zone === 'right' && 'max-w-[calc(100%-260px)] border-l border-border',
      )}
      style={style}
    >
      {first && (
        <PanelFrame
          id={first}
          zone={zone}
          panel={panels[first]!}
          style={rest.length ? { flexBasis: `${split * 100}%`, flexGrow: 0 } : undefined}
        />
      )}
      {rest.length > 0 && (
        <>
          <SplitHandle
            row={row}
            fraction={split}
            container={ref}
            onChange={(f) => setSplit(zone, f)}
            onReset={() => setSplit(zone, 0.5)}
          />
          {/* Panels after the first share the rest of the zone equally. */}
          <div
            className={cn(
              'flex min-h-0 min-w-0 flex-1',
              row ? 'flex-row divide-x divide-border' : 'flex-col divide-y divide-border',
            )}
          >
            {rest.map((id) => (
              <PanelFrame key={id} id={id} zone={zone} panel={panels[id]!} />
            ))}
          </div>
        </>
      )}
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
        'relative z-10 shrink-0 touch-none bg-border select-none after:absolute after:transition-colors',
        row
          ? 'w-px cursor-col-resize after:inset-y-0 after:-left-[2px] after:w-[5px]'
          : 'h-px cursor-row-resize after:inset-x-0 after:-top-[2px] after:h-[5px]',
        'hover:after:bg-accent focus-visible:outline-none focus-visible:after:bg-accent',
      )}
    />
  );
}

function PanelFrame({
  id,
  zone,
  panel,
  style,
}: {
  id: DockPanelId;
  zone: DockZone;
  panel: DockPanel;
  style?: React.CSSProperties;
}) {
  const setDragging = useDockStore((s) => s.setDragging);
  const Icon = panel.icon;
  return (
    <section
      aria-label={panel.title}
      data-dock-panel={id}
      className="flex min-h-0 min-w-0 flex-1 flex-col"
      style={style}
    >
      <header
        draggable
        onDragStart={(e) => {
          e.dataTransfer.setData(DRAG_TYPE, id);
          e.dataTransfer.effectAllowed = 'move';
          // Let the browser take its drag image before the drop targets cover the page.
          requestAnimationFrame(() => setDragging(id));
        }}
        onDragEnd={() => setDragging(null)}
        title="Drag to move this panel to the left, right or bottom"
        className="group/dock flex h-7 shrink-0 cursor-grab items-center gap-1.5 border-b border-border bg-surface pr-1 pl-1.5 active:cursor-grabbing"
      >
        <GripVertical className="size-3 shrink-0 text-fg-subtle opacity-60 group-hover/dock:opacity-100" />
        <Icon className="size-3.5 shrink-0 text-fg-muted" />
        <h2 className="min-w-0 truncate text-[0.6875rem] font-semibold tracking-wide text-fg-muted uppercase">
          {panel.title}
        </h2>
        <div className="ml-auto flex min-w-0 items-center gap-0.5">
          {panel.actions}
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
      </header>
      <div className="relative min-h-0 flex-1">{panel.content}</div>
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
