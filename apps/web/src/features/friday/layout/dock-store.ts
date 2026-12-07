import { create } from 'zustand';
import { persist } from 'zustand/middleware';

/** Where a F.R.I.D.A.Y. panel can be docked. (Never above the editor.) */
export type DockZone = 'left' | 'right' | 'bottom';
export const DOCK_ZONES: readonly DockZone[] = ['left', 'right', 'bottom'];

/**
 * The other STARK modules, as small panels inside F.R.I.D.A.Y. (none shown until added):
 * E.D.I.T.H. (Git), V.E.R.O.N.I.C.A. (databases; module id `jarvis`), H.O.M.E.R. (Redis)
 * and K.A.R.E.N. (API requests).
 */
export type ModulePanelId = 'edith' | 'jarvis' | 'homer' | 'karen';
export const MODULE_PANELS: readonly ModulePanelId[] = ['edith', 'jarvis', 'homer', 'karen'];

/**
 * The movable panels: the side panel (explorer / search / extensions), the Claude chat,
 * the terminal, the output (output channels, debug console, problems) and the module
 * panels.
 */
export type DockPanelId = 'side' | 'chat' | 'terminal' | 'output' | ModulePanelId;
/** Order of panels that share a zone. */
export const PANEL_ORDER: readonly DockPanelId[] = [
  'side',
  'edith',
  'chat',
  'homer',
  'karen',
  'terminal',
  'output',
  'jarvis',
];
const PANEL_IDS = new Set<string>(PANEL_ORDER);

/**
 * Smallest size of a panel when three or more share a zone (height on the left and
 * right, width below the editor); past that the zone scrolls instead of squashing them.
 */
export const PANEL_MIN: Record<DockZone, number> = { left: 150, right: 150, bottom: 260 };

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
  outputOpen: boolean;
  /** Module panels added to F.R.I.D.A.Y. */
  modules: Record<ModulePanelId, boolean>;
  /** Panels folded to their header (or to a strip, below the editor). */
  collapsed: DockPanelId[];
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
  setOutputOpen: (open: boolean) => void;
  setModuleOpen: (module: ModulePanelId, open: boolean) => void;
  setAllModules: (open: boolean) => void;
  toggleCollapsed: (panel: DockPanelId) => void;
  setDragging: (panel: DockPanelId | null) => void;
  resetLayout: () => void;
}

const clampSize = (zone: DockZone, px: number) =>
  Math.round(Math.min(ZONE_SIZE[zone].max, Math.max(ZONE_SIZE[zone].min, px)));

const DEFAULTS = {
  // Spread so that every panel at once is still balanced: Git under the files, the
  // database grid below the editor where it is wide, Redis and API beside the chat.
  zones: {
    side: 'left',
    chat: 'right',
    terminal: 'bottom',
    output: 'bottom',
    edith: 'left',
    jarvis: 'bottom',
    homer: 'right',
    karen: 'right',
  } as Record<DockPanelId, DockZone>,
  collapsed: [] as DockPanelId[],
  size: { left: 320, right: 360, bottom: 280 } as Record<DockZone, number>,
  split: { left: 0.55, right: 0.55, bottom: 0.4 } as Record<DockZone, number>,
};

export const useDockStore = create<DockState>()(
  persist(
    (set) => ({
      ...DEFAULTS,
      terminalOpen: false,
      chatOpen: false,
      outputOpen: false,
      modules: { edith: false, jarvis: false, homer: false, karen: false },
      dragging: null,
      move: (panel, zone) =>
        set((s) => ({
          zones: { ...s.zones, [panel]: zone },
          // Moving a panel somewhere shows it.
          terminalOpen: panel === 'terminal' ? true : s.terminalOpen,
          chatOpen: panel === 'chat' ? true : s.chatOpen,
          outputOpen: panel === 'output' ? true : s.outputOpen,
          modules: (MODULE_PANELS as readonly string[]).includes(panel)
            ? { ...s.modules, [panel]: true }
            : s.modules,
        })),
      setSize: (zone, px) => set((s) => ({ size: { ...s.size, [zone]: clampSize(zone, px) } })),
      resetSize: (zone) => set((s) => ({ size: { ...s.size, [zone]: ZONE_SIZE[zone].initial } })),
      setSplit: (zone, fraction) =>
        set((s) => ({
          split: { ...s.split, [zone]: Math.min(0.85, Math.max(0.15, fraction)) },
        })),
      setTerminalOpen: (terminalOpen) => set({ terminalOpen }),
      setChatOpen: (chatOpen) => set({ chatOpen }),
      setOutputOpen: (outputOpen) => set({ outputOpen }),
      setModuleOpen: (module, open) =>
        set((s) => ({
          modules: { ...s.modules, [module]: open },
          // Added again: shown unfolded.
          collapsed: open ? s.collapsed.filter((p) => p !== module) : s.collapsed,
        })),
      setAllModules: (open) =>
        set((s) => ({
          modules: { edith: open, jarvis: open, homer: open, karen: open },
          collapsed: open
            ? s.collapsed.filter((p) => !(MODULE_PANELS as readonly string[]).includes(p))
            : s.collapsed,
        })),
      toggleCollapsed: (panel) =>
        set((s) => ({
          collapsed: s.collapsed.includes(panel)
            ? s.collapsed.filter((p) => p !== panel)
            : [...s.collapsed, panel],
        })),
      setDragging: (dragging) => set({ dragging }),
      // Places, sizes and folds go back; which panels are shown stays.
      resetLayout: () => set({ ...DEFAULTS }),
    }),
    {
      name: 'stark.friday.layout',
      version: 3,
      // Version 1 had no chat panel, version 2 no module panels; merge fills them in.
      migrate: (persisted) => persisted as DockState,
      partialize: (s) => ({
        zones: s.zones,
        terminalOpen: s.terminalOpen,
        chatOpen: s.chatOpen,
        outputOpen: s.outputOpen,
        modules: s.modules,
        collapsed: s.collapsed,
        size: s.size,
        split: s.split,
      }),
      merge: (persisted, current) => {
        const p = (persisted ?? {}) as Partial<DockState>;
        const zone = (z: unknown, fallback: DockZone): DockZone =>
          DOCK_ZONES.includes(z as DockZone) ? (z as DockZone) : fallback;
        return {
          ...current,
          zones: Object.fromEntries(
            PANEL_ORDER.map((id) => [id, zone(p.zones?.[id], DEFAULTS.zones[id])]),
          ) as Record<DockPanelId, DockZone>,
          terminalOpen: Boolean(p.terminalOpen),
          chatOpen: Boolean(p.chatOpen),
          outputOpen: Boolean(p.outputOpen),
          modules: {
            edith: Boolean(p.modules?.edith),
            jarvis: Boolean(p.modules?.jarvis),
            homer: Boolean(p.modules?.homer),
            karen: Boolean(p.modules?.karen),
          },
          collapsed: Array.isArray(p.collapsed)
            ? p.collapsed.filter((id): id is DockPanelId => PANEL_IDS.has(id))
            : [],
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
