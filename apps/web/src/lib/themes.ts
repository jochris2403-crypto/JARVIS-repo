/**
 * Theme registry. Every theme's colours live in `styles/index.css` under
 * `[data-theme='<id>']`; this list drives the pickers and tells the rest of
 * the app whether a theme is dark or light (`mode`).
 */
export type ColorMode = 'dark' | 'light';

/** Colour palettes, in picker order. Each has one or more variants (dark, light…). */
export const THEME_FAMILIES = [
  { id: 'arctic', label: 'Arctic' },
  { id: 'ember', label: 'Ember' },
  { id: 'amber', label: 'Amber' },
  { id: 'orchid', label: 'Orchid' },
  { id: 'cobalt', label: 'Cobalt' },
  { id: 'carbon', label: 'Carbon' },
  { id: 'circuit', label: 'Circuit' },
  { id: 'sandstone', label: 'Sandstone' },
] as const;
export type ThemeFamilyId = (typeof THEME_FAMILIES)[number]['id'];

export interface ThemeDefinition {
  id: string;
  label: string;
  description: string;
  /** `system` follows the OS; every other theme has a fixed mode. */
  mode: ColorMode | 'system';
  group: 'standard' | 'palette';
  /** The palette a theme belongs to; standard themes have none. */
  family?: ThemeFamilyId;
  /** Name of this variant within its family, e.g. `Light`. */
  variant?: string;
  /** Background and accent, for the picker swatch. */
  swatch: readonly [background: string, accent: string];
}

export const THEMES = [
  {
    id: 'dark',
    label: 'Dark',
    description: 'The default STARK look.',
    mode: 'dark',
    group: 'standard',
    swatch: ['#0e1115', '#3ab8f0'],
  },
  {
    id: 'light',
    label: 'Light',
    description: 'Bright surfaces for well-lit rooms.',
    mode: 'light',
    group: 'standard',
    swatch: ['#fbfbfc', '#0a86c4'],
  },
  {
    id: 'system',
    label: 'System',
    description: 'Follows your OS light/dark setting.',
    mode: 'system',
    group: 'standard',
    swatch: ['#0e1115', '#fbfbfc'],
  },
  {
    id: 'arctic',
    family: 'arctic',
    variant: 'Dark',
    label: 'Arctic',
    description: 'Cyan glow on deep navy.',
    mode: 'dark',
    group: 'palette',
    swatch: ['#06111c', '#36d6ff'],
  },
  {
    id: 'ember',
    family: 'ember',
    variant: 'Dark',
    label: 'Ember',
    description: 'Warm red-orange on charcoal.',
    mode: 'dark',
    group: 'palette',
    swatch: ['#141011', '#ff6a3d'],
  },
  {
    id: 'amber',
    family: 'amber',
    variant: 'Dark',
    label: 'Amber',
    description: 'Amber on near-black.',
    mode: 'dark',
    group: 'palette',
    swatch: ['#0d0c0a', '#ffb020'],
  },
  {
    id: 'orchid',
    family: 'orchid',
    variant: 'Dark',
    label: 'Orchid',
    description: 'Crimson-plum with emerald.',
    mode: 'dark',
    group: 'palette',
    swatch: ['#170c14', '#2fd59a'],
  },
  {
    id: 'cobalt',
    family: 'cobalt',
    variant: 'Classic',
    label: 'Cobalt',
    description: 'Bright red on deep blue.',
    mode: 'dark',
    group: 'palette',
    swatch: ['#0a1022', '#ff4655'],
  },
  {
    id: 'carbon',
    family: 'carbon',
    variant: 'Dark',
    label: 'Carbon',
    description: 'Red glow on gunmetal.',
    mode: 'dark',
    group: 'palette',
    swatch: ['#0b0b0d', '#ff2e3b'],
  },
  {
    id: 'circuit',
    family: 'circuit',
    variant: 'Dark',
    label: 'Circuit',
    description: 'Graphite with lime.',
    mode: 'dark',
    group: 'palette',
    swatch: ['#121411', '#a8e22f'],
  },
  {
    id: 'sandstone',
    family: 'sandstone',
    variant: 'Light',
    label: 'Sandstone',
    description: 'Warm light grey with safety orange.',
    mode: 'light',
    group: 'palette',
    swatch: ['#f4f2ee', '#e2570f'],
  },
  {
    id: 'arctic-light',
    family: 'arctic',
    variant: 'Light',
    label: 'Arctic Light',
    description: 'Cool white with ocean blue.',
    mode: 'light',
    group: 'palette',
    swatch: ['#eef4f8', '#0b8fc0'],
  },
  {
    id: 'arctic-hot-rod',
    family: 'arctic',
    variant: 'Hot Rod',
    label: 'Arctic Hot Rod',
    description: 'Hot-rod red with gold.',
    mode: 'dark',
    group: 'palette',
    swatch: ['#0f0707', '#f2b632'],
  },
  {
    id: 'ember-light',
    family: 'ember',
    variant: 'Light',
    label: 'Ember Light',
    description: 'Daylight with red-orange.',
    mode: 'light',
    group: 'palette',
    swatch: ['#f8f1ee', '#d9481c'],
  },
  {
    id: 'ember-midnight',
    family: 'ember',
    variant: 'Midnight',
    label: 'Ember Midnight',
    description: 'True-black OLED with hot orange.',
    mode: 'dark',
    group: 'palette',
    swatch: ['#000000', '#ff7a4d'],
  },
  {
    id: 'amber-light',
    family: 'amber',
    variant: 'Light',
    label: 'Amber Light',
    description: 'Sunlit amber on parchment.',
    mode: 'light',
    group: 'palette',
    swatch: ['#f7f3ea', '#b87400'],
  },
  {
    id: 'amber-field',
    family: 'amber',
    variant: 'Field',
    label: 'Amber Field',
    description: 'Field olive with amber.',
    mode: 'dark',
    group: 'palette',
    swatch: ['#0b0d08', '#ffb020'],
  },
  {
    id: 'orchid-light',
    family: 'orchid',
    variant: 'Light',
    label: 'Orchid Light',
    description: 'Soft rose with emerald.',
    mode: 'light',
    group: 'palette',
    swatch: ['#f6eff3', '#0f9e6c'],
  },
  {
    id: 'orchid-gold',
    family: 'orchid',
    variant: 'Gold',
    label: 'Orchid Gold',
    description: 'Crimson with gold.',
    mode: 'dark',
    group: 'palette',
    swatch: ['#14070a', '#ffd23f'],
  },
  {
    id: 'carbon-light',
    family: 'carbon',
    variant: 'Light',
    label: 'Carbon Light',
    description: 'Clinical steel with red.',
    mode: 'light',
    group: 'palette',
    swatch: ['#f1f1f3', '#d91c2a'],
  },
  {
    id: 'carbon-violet',
    family: 'carbon',
    variant: 'Violet',
    label: 'Carbon Violet',
    description: 'Cold steel with violet glow.',
    mode: 'dark',
    group: 'palette',
    swatch: ['#07070c', '#9b7bff'],
  },
  {
    id: 'circuit-light',
    family: 'circuit',
    variant: 'Light',
    label: 'Circuit Light',
    description: 'Bright grey with lime.',
    mode: 'light',
    group: 'palette',
    swatch: ['#f2f4ee', '#5e8a00'],
  },
  {
    id: 'circuit-blueprint',
    family: 'circuit',
    variant: 'Blueprint',
    label: 'Circuit Blueprint',
    description: 'Blueprint blue with lime markings.',
    mode: 'dark',
    group: 'palette',
    swatch: ['#071427', '#c6f432'],
  },
  {
    id: 'cobalt-light',
    family: 'cobalt',
    variant: 'Light',
    label: 'Cobalt Light',
    description: 'Red on pale blue.',
    mode: 'light',
    group: 'palette',
    swatch: ['#eef1f9', '#d61f33'],
  },
  {
    id: 'cobalt-crimson',
    family: 'cobalt',
    variant: 'Crimson',
    label: 'Cobalt Crimson',
    description: 'Crimson with gold.',
    mode: 'dark',
    group: 'palette',
    swatch: ['#120608', '#f5c542'],
  },
  {
    id: 'sandstone-dark',
    family: 'sandstone',
    variant: 'Dark',
    label: 'Sandstone Dark',
    description: 'Warm dark with safety orange.',
    mode: 'dark',
    group: 'palette',
    swatch: ['#0e0c0a', '#ff6a1f'],
  },
  {
    id: 'sandstone-midnight',
    family: 'sandstone',
    variant: 'Midnight',
    label: 'Sandstone Midnight',
    description: 'True black with safety orange.',
    mode: 'dark',
    group: 'palette',
    swatch: ['#000000', '#ff6a1f'],
  },
] as const satisfies readonly ThemeDefinition[];

export type ThemeId = (typeof THEMES)[number]['id'];

export const DEFAULT_THEME: ThemeId = 'dark';

/** Theme ids before the palettes were renamed (2026-12-04), so saved choices carry over. */
const RENAMED_THEMES: Record<string, ThemeId> = {
  jarvis: 'arctic',
  'jarvis-light': 'arctic-light',
  'jarvis-mk3': 'arctic-hot-rod',
  friday: 'ember',
  'friday-light': 'ember-light',
  'friday-midnight': 'ember-midnight',
  edith: 'amber',
  'edith-light': 'amber-light',
  'edith-tactical': 'amber-field',
  vision: 'orchid',
  'vision-light': 'orchid-light',
  'vision-mind-stone': 'orchid-gold',
  karen: 'cobalt',
  'karen-light': 'cobalt-light',
  'karen-iron-spider': 'cobalt-crimson',
  ultron: 'carbon',
  'ultron-light': 'carbon-light',
  'ultron-vibranium': 'carbon-violet',
  'dum-e': 'circuit',
  'dum-e-light': 'circuit-light',
  'dum-e-blueprint': 'circuit-blueprint',
  u: 'sandstone',
  'u-dark': 'sandstone-dark',
  'u-midnight': 'sandstone-midnight',
};

/** A saved theme id, translated from its old name if it has one. */
export function migrateThemeId(value: unknown): unknown {
  return typeof value === 'string' && value in RENAMED_THEMES ? RENAMED_THEMES[value] : value;
}

export function isThemeId(value: unknown): value is ThemeId {
  return THEMES.some((t) => t.id === value);
}

export function getTheme(id: ThemeId): ThemeDefinition {
  return THEMES.find((t) => t.id === id) ?? THEMES[0];
}

/** A family's variants, base theme first. */
export function themesInFamily(family: ThemeFamilyId): ThemeDefinition[] {
  return THEMES.filter((t: ThemeDefinition) => t.family === family);
}
