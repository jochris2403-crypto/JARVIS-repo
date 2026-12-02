import { create } from 'zustand';
import { persist } from 'zustand/middleware';

/** Where a F.R.I.D.A.Y. panel can be docked. (Never above the editor.) */
export type DockZone = 'left' | 'right' | 'bottom';
export const DOCK_ZONES: readonly DockZone[] = ['left', 'right', 'bottom'];

/** The movable panels: the side panel (explorer / search / extensions), the Claude chat and the terminal. */
export type DockPanelId = 'side' | 'chat' | 'terminal';
/** Order of panels that share a zone. */
export const PANEL_ORDER: readonly DockPanelId[] = ['side', 'chat', 'terminal'];

/** Default and limits, in pixels: widths for left / right, the height for bottom. */
export const ZONE_SIZE: Record<DockZone, { initial: number; min: number; max: number }> = {
  left: { initial: 320, min: 200, max: 900 },
  right: { initial: 360, min: 200, max: 900 },
  bottom: { initial: 280, min: 110, max: 900 },
};

interface DockState {
  zones: Record<DockPanelId, DockZone>;
  terminalOpen: boolean;
  chatOpen: boolean;
  size: Record<DockZone, number>;
  /** Share of the zone given to the first panel when two panels share it. */
  split: Record<DockZone, number>;
  /** A panel being dragged to a new place (not persisted). */
  dragging: DockPanelId | null;
  move: (panel: DockPanelId, zone: DockZone) => void;
  setSize: (zone: DockZone, px: number) => void;
  resetSize: (zone: DockZone) => void;
  setSplit: (zone: DockZone, fraction: number) => void;
  setTerminalOpen: (open: boolean) => void;
  setChatOpen: (open: boolean) => void;
  setDragging: (panel: DockPanelId | null) => void;
  resetLayout: () => void;
}

const clampSize = (zone: DockZone, px: number) =>
  Math.round(Math.min(ZONE_SIZE[zone].max, Math.max(ZONE_SIZE[zone].min, px)));

const DEFAULTS = {
  zones: { side: 'left', chat: 'right', terminal: 'bottom' } as Record<DockPanelId, DockZone>,
  size: { left: 320, right: 360, bottom: 280 } as Record<DockZone, number>,
  split: { left: 0.55, right: 0.55, bottom: 0.4 } as Record<DockZone, number>,
};

export const useDockStore = create<DockState>()(
  persist(
    (set) => ({
      ...DEFAULTS,
      terminalOpen: false,
      chatOpen: false,
      dragging: null,
      move: (panel, zone) =>
        set((s) => ({
          zones: { ...s.zones, [panel]: zone },
          // Moving a panel somewhere shows it.
          terminalOpen: panel === 'terminal' ? true : s.terminalOpen,
          chatOpen: panel === 'chat' ? true : s.chatOpen,
        })),
      setSize: (zone, px) => set((s) => ({ size: { ...s.size, [zone]: clampSize(zone, px) } })),
      resetSize: (zone) => set((s) => ({ size: { ...s.size, [zone]: ZONE_SIZE[zone].initial } })),
      setSplit: (zone, fraction) =>
        set((s) => ({
          split: { ...s.split, [zone]: Math.min(0.85, Math.max(0.15, fraction)) },
        })),
      setTerminalOpen: (terminalOpen) => set({ terminalOpen }),
      setChatOpen: (chatOpen) => set({ chatOpen }),
      setDragging: (dragging) => set({ dragging }),
      resetLayout: () => set({ ...DEFAULTS }),
    }),
    {
      name: 'stark.friday.layout',
      version: 2,
      // Version 1 had no chat panel; merge fills it in.
      migrate: (persisted) => persisted as DockState,
      partialize: (s) => ({
        zones: s.zones,
        terminalOpen: s.terminalOpen,
        chatOpen: s.chatOpen,
        size: s.size,
        split: s.split,
      }),
      merge: (persisted, current) => {
        const p = (persisted ?? {}) as Partial<DockState>;
        const zone = (z: unknown, fallback: DockZone): DockZone =>
          DOCK_ZONES.includes(z as DockZone) ? (z as DockZone) : fallback;
        return {
          ...current,
          zones: {
            side: zone(p.zones?.side, DEFAULTS.zones.side),
            chat: zone(p.zones?.chat, DEFAULTS.zones.chat),
            terminal: zone(p.zones?.terminal, DEFAULTS.zones.terminal),
          },
          terminalOpen: Boolean(p.terminalOpen),
          chatOpen: Boolean(p.chatOpen),
          size: { ...DEFAULTS.size, ...p.size },
          split: { ...DEFAULTS.split, ...p.split },
        };
      },
    },
  ),
);

/** Shows the terminal, or hides it when it is already open. */
export function toggleTerminal(): boolean {
  const { terminalOpen, setTerminalOpen } = useDockStore.getState();
  setTerminalOpen(!terminalOpen);
  return !terminalOpen;
}

/** Shows the Claude chat, or hides it when it is already open. */
export function toggleChat(): boolean {
  const { chatOpen, setChatOpen } = useDockStore.getState();
  setChatOpen(!chatOpen);
  return !chatOpen;
}
