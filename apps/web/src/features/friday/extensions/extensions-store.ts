import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import { EXTENSIONS, extensionById, type SettingValue } from './registry';

interface ExtensionsState {
  /** Ids of enabled extensions. Empty at first: nothing is on until the user turns it on. */
  enabled: string[];
  /** Settings changed from their defaults, per extension. */
  settings: Record<string, Record<string, SettingValue>>;
  setEnabled: (id: string, on: boolean) => void;
  setSetting: (id: string, key: string, value: SettingValue) => void;
  resetSettings: (id: string) => void;
}

export const useExtensionsStore = create<ExtensionsState>()(
  persist(
    (set) => ({
      enabled: [],
      settings: {},
      setEnabled: (id, on) =>
        set((s) => ({
          enabled: on
            ? s.enabled.includes(id)
              ? s.enabled
              : [...s.enabled, id]
            : s.enabled.filter((e) => e !== id),
        })),
      setSetting: (id, key, value) =>
        set((s) => ({ settings: { ...s.settings, [id]: { ...s.settings[id], [key]: value } } })),
      resetSettings: (id) =>
        set((s) => {
          const { [id]: _gone, ...settings } = s.settings;
          return { settings };
        }),
    }),
    {
      name: 'stark.extensions',
      version: 1,
      storage: createJSONStorage(() => localStorage),
      // Unknown ids (an extension removed in a later version) are dropped.
      merge: (persisted, current) => {
        const p = (persisted ?? {}) as Partial<ExtensionsState>;
        const known = new Set(EXTENSIONS.map((e) => e.id));
        return {
          ...current,
          enabled: (p.enabled ?? []).filter((id) => known.has(id)),
          settings: p.settings ?? {},
        };
      },
    },
  ),
);

export function isEnabled(id: string): boolean {
  return useExtensionsStore.getState().enabled.includes(id);
}

/** An extension's settings: the user's values over the defaults. */
export function settingsOf(
  id: string,
  stored = useExtensionsStore.getState().settings,
): Record<string, SettingValue> {
  const def = extensionById(id);
  const values: Record<string, SettingValue> = {};
  for (const s of def?.settings ?? []) values[s.key] = s.default;
  return { ...values, ...stored[id] };
}
