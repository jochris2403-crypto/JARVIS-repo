import { MODULES, type ModuleId } from '@jarvis/shared';
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';

import { DEFAULT_THEME, isThemeId, migrateThemeId, type ThemeId } from '@/lib/themes';

export type ThemePreference = ThemeId;
/** Interface scale options. 1 is the original design size; the default is a little denser. */
export const UI_SCALES = [0.5, 0.6, 0.7, 0.75, 0.85, 1, 1.1, 1.25, 1.5] as const;
export type UiScale = (typeof UI_SCALES)[number];
export const DEFAULT_UI_SCALE: UiScale = 0.85;
/** The default before v5: still on it means never chosen, so it moves to the new one. */
const OLD_DEFAULT_UI_SCALE = 0.7;

/** Snaps any saved value to the nearest supported scale. */
export function normalizeUiScale(value: unknown): UiScale {
  if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_UI_SCALE;
  return UI_SCALES.reduce((best, scale) =>
    Math.abs(scale - value) < Math.abs(best - value) ? scale : best,
  );
}

export type SidebarSectionId =
  'connections' | 'explorer' | 'saved' | 'recent' | 'repositories' | 'redis' | 'collections';

interface UiState {
  theme: ThemePreference;
  reducedMotion: boolean;
  /** Multiplier applied to every size in the interface. */
  uiScale: UiScale;
  /** Stark names (F.R.I.D.A.Y., Schematics, Suit-Up…) or plain ones (Code, Schema, Changes…). */
  starkTheme: boolean;
  sidebarCollapsed: boolean;
  /** Expanded state of each collapsible sidebar section. */
  sidebarSections: Record<SidebarSectionId, boolean>;
  /** The module last shown; suite pages (settings) keep its sidebar and tabs. */
  lastModule: ModuleId;
  /** Transient — not persisted. */
  commandPaletteOpen: boolean;
  /** The Settings dialog (not remembered). */
  settingsOpen: boolean;
  /** A theme to show in the Settings preview when it opens (not applied until Save). */
  settingsThemeDraft: ThemePreference | null;

  setTheme: (theme: ThemePreference) => void;
  setReducedMotion: (value: boolean) => void;
  setUiScale: (scale: UiScale) => void;
  setStarkTheme: (value: boolean) => void;
  toggleSidebar: () => void;
  setSidebarCollapsed: (value: boolean) => void;
  toggleSidebarSection: (id: SidebarSectionId) => void;
  setCommandPaletteOpen: (open: boolean) => void;
  setSettingsOpen: (open: boolean, themeDraft?: ThemePreference) => void;
  setLastModule: (id: ModuleId) => void;
}

export const DEFAULT_SIDEBAR_SECTIONS: Record<SidebarSectionId, boolean> = {
  connections: true,
  explorer: true,
  saved: false,
  recent: false,
  repositories: true,
  redis: true,
  collections: true,
};

export const useUiStore = create<UiState>()(
  persist(
    (set) => ({
      theme: DEFAULT_THEME,
      reducedMotion: false,
      uiScale: DEFAULT_UI_SCALE,
      starkTheme: true,
      sidebarCollapsed: false,
      sidebarSections: DEFAULT_SIDEBAR_SECTIONS,
      lastModule: 'friday',
      commandPaletteOpen: false,
      settingsOpen: false,
      settingsThemeDraft: null,

      setTheme: (theme) => set({ theme }),
      setReducedMotion: (reducedMotion) => set({ reducedMotion }),
      setUiScale: (uiScale) => set({ uiScale }),
      setStarkTheme: (starkTheme) => set({ starkTheme }),
      toggleSidebar: () => set((s) => ({ sidebarCollapsed: !s.sidebarCollapsed })),
      setSidebarCollapsed: (sidebarCollapsed) => set({ sidebarCollapsed }),
      toggleSidebarSection: (id) =>
        set((s) => ({ sidebarSections: { ...s.sidebarSections, [id]: !s.sidebarSections[id] } })),
      setCommandPaletteOpen: (commandPaletteOpen) => set({ commandPaletteOpen }),
      setSettingsOpen: (settingsOpen, themeDraft) =>
        set({ settingsOpen, settingsThemeDraft: settingsOpen ? (themeDraft ?? null) : null }),
      setLastModule: (lastModule) => set({ lastModule }),
    }),
    {
      name: 'jarvis.ui',
      version: 5,
      // v2 made the interface denser: saved scales from v1 are replaced by the new default.
      // v3 widened the scale range and added themes: unknown saved values are snapped/reset.
      // v4 renamed the palette themes: old ids are translated.
      // v5 made text larger by default: the old default (70%) moves to the new one.
      migrate: (persisted, version) => {
        const state = (persisted ?? {}) as Partial<UiState>;
        const theme = migrateThemeId(state.theme);
        return {
          ...state,
          uiScale:
            version < 2 || (version < 5 && state.uiScale === OLD_DEFAULT_UI_SCALE)
              ? DEFAULT_UI_SCALE
              : normalizeUiScale(state.uiScale),
          theme: isThemeId(theme) ? theme : DEFAULT_THEME,
        };
      },
      // Sections added later (e.g. Repositories) take their default instead of being undefined.
      merge: (persisted, current) => {
        const saved = (persisted ?? {}) as Partial<UiState>;
        return {
          ...current,
          ...saved,
          sidebarSections: { ...DEFAULT_SIDEBAR_SECTIONS, ...saved.sidebarSections },
          lastModule: MODULES.some((m) => m.id === saved.lastModule)
            ? (saved.lastModule as ModuleId)
            : 'friday',
        };
      },
      storage: createJSONStorage(() => localStorage),
      partialize: ({
        theme,
        reducedMotion,
        uiScale,
        starkTheme,
        sidebarCollapsed,
        sidebarSections,
        lastModule,
      }) => ({
        theme,
        reducedMotion,
        uiScale,
        starkTheme,
        sidebarCollapsed,
        sidebarSections,
        lastModule,
      }),
    },
  ),
);
