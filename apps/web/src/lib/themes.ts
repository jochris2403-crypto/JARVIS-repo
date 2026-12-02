/**
 * Theme registry. Every theme's colours live in `styles/index.css` under
 * `[data-theme='<id>']`; this list drives the pickers and tells the rest of
 * the app whether a theme is dark or light (`mode`).
 */
export type ColorMode = 'dark' | 'light';

/** The Marvel AIs, in picker order. Each has one or more theme variants. */
export const THEME_FAMILIES = [
  { id: 'jarvis', label: 'J.A.R.V.I.S.' },
  { id: 'friday', label: 'F.R.I.D.A.Y.' },
  { id: 'edith', label: 'E.D.I.T.H.' },
  { id: 'vision', label: 'Vision' },
  { id: 'karen', label: 'Karen' },
  { id: 'ultron', label: 'Ultron' },
  { id: 'dum-e', label: 'DUM-E' },
  { id: 'u', label: 'U' },
] as const;
export type ThemeFamilyId = (typeof THEME_FAMILIES)[number]['id'];

export interface ThemeDefinition {
  id: string;
  label: string;
  description: string;
  /** `system` follows the OS; every other theme has a fixed mode. */
  mode: ColorMode | 'system';
  group: 'standard' | 'marvel';
  /** The AI a Marvel theme belongs to; standard themes have none. */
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
    description: 'The default JARVIS look.',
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
    id: 'jarvis',
    family: 'jarvis',
    variant: 'Dark',
    label: 'J.A.R.V.I.S.',
    description: 'Arc-reactor cyan on deep navy.',
    mode: 'dark',
    group: 'marvel',
    swatch: ['#06111c', '#36d6ff'],
  },
  {
    id: 'friday',
    family: 'friday',
    variant: 'Dark',
    label: 'F.R.I.D.A.Y.',
    description: 'Warm red-orange HUD on charcoal.',
    mode: 'dark',
    group: 'marvel',
    swatch: ['#141011', '#ff6a3d'],
  },
  {
    id: 'edith',
    family: 'edith',
    variant: 'Dark',
    label: 'E.D.I.T.H.',
    description: 'Tactical amber on near-black.',
    mode: 'dark',
    group: 'marvel',
    swatch: ['#0d0c0a', '#ffb020'],
  },
  {
    id: 'vision',
    family: 'vision',
    variant: 'Dark',
    label: 'Vision',
    description: 'Synthezoid crimson-plum with emerald.',
    mode: 'dark',
    group: 'marvel',
    swatch: ['#170c14', '#2fd59a'],
  },
  {
    id: 'karen',
    family: 'karen',
    variant: 'Classic',
    label: 'Karen',
    description: 'Suit-lady red on hero blue.',
    mode: 'dark',
    group: 'marvel',
    swatch: ['#0a1022', '#ff4655'],
  },
  {
    id: 'ultron',
    family: 'ultron',
    variant: 'Dark',
    label: 'Ultron',
    description: 'Red glow on gunmetal.',
    mode: 'dark',
    group: 'marvel',
    swatch: ['#0b0b0d', '#ff2e3b'],
  },
  {
    id: 'dum-e',
    family: 'dum-e',
    variant: 'Dark',
    label: 'DUM-E',
    description: 'Workshop graphite with lime.',
    mode: 'dark',
    group: 'marvel',
    swatch: ['#121411', '#a8e22f'],
  },
  {
    id: 'u',
    family: 'u',
    variant: 'Light',
    label: 'U',
    description: 'Light workshop with safety orange.',
    mode: 'light',
    group: 'marvel',
    swatch: ['#f4f2ee', '#e2570f'],
  },
  {
    id: 'jarvis-light',
    family: 'jarvis',
    variant: 'Light',
    label: 'J.A.R.V.I.S. Light',
    description: 'Stark-lab white with reactor blue.',
    mode: 'light',
    group: 'marvel',
    swatch: ['#eef4f8', '#0b8fc0'],
  },
  {
    id: 'jarvis-mk3',
    family: 'jarvis',
    variant: 'Mark III',
    label: 'J.A.R.V.I.S. Mark III',
    description: 'Hot-rod red armour with gold.',
    mode: 'dark',
    group: 'marvel',
    swatch: ['#0f0707', '#f2b632'],
  },
  {
    id: 'friday-light',
    family: 'friday',
    variant: 'Light',
    label: 'F.R.I.D.A.Y. Light',
    description: 'Daylight HUD in red-orange.',
    mode: 'light',
    group: 'marvel',
    swatch: ['#f8f1ee', '#d9481c'],
  },
  {
    id: 'friday-midnight',
    family: 'friday',
    variant: 'Midnight',
    label: 'F.R.I.D.A.Y. Midnight',
    description: 'True-black OLED with a hot orange HUD.',
    mode: 'dark',
    group: 'marvel',
    swatch: ['#000000', '#ff7a4d'],
  },
  {
    id: 'edith-light',
    family: 'edith',
    variant: 'Light',
    label: 'E.D.I.T.H. Light',
    description: 'Sunlit amber on parchment.',
    mode: 'light',
    group: 'marvel',
    swatch: ['#f7f3ea', '#b87400'],
  },
  {
    id: 'edith-tactical',
    family: 'edith',
    variant: 'Tactical',
    label: 'E.D.I.T.H. Tactical',
    description: 'Field olive with amber targeting.',
    mode: 'dark',
    group: 'marvel',
    swatch: ['#0b0d08', '#ffb020'],
  },
  {
    id: 'vision-light',
    family: 'vision',
    variant: 'Light',
    label: 'Vision Light',
    description: 'Soft rose with emerald.',
    mode: 'light',
    group: 'marvel',
    swatch: ['#f6eff3', '#0f9e6c'],
  },
  {
    id: 'vision-mind-stone',
    family: 'vision',
    variant: 'Mind Stone',
    label: 'Vision Mind Stone',
    description: 'Crimson with the Mind Stone’s gold.',
    mode: 'dark',
    group: 'marvel',
    swatch: ['#14070a', '#ffd23f'],
  },
  {
    id: 'ultron-light',
    family: 'ultron',
    variant: 'Light',
    label: 'Ultron Light',
    description: 'Clinical steel with red.',
    mode: 'light',
    group: 'marvel',
    swatch: ['#f1f1f3', '#d91c2a'],
  },
  {
    id: 'ultron-vibranium',
    family: 'ultron',
    variant: 'Vibranium',
    label: 'Ultron Vibranium',
    description: 'Cold vibranium with violet glow.',
    mode: 'dark',
    group: 'marvel',
    swatch: ['#07070c', '#9b7bff'],
  },
  {
    id: 'dum-e-light',
    family: 'dum-e',
    variant: 'Light',
    label: 'DUM-E Light',
    description: 'Bright workshop with lime.',
    mode: 'light',
    group: 'marvel',
    swatch: ['#f2f4ee', '#5e8a00'],
  },
  {
    id: 'dum-e-blueprint',
    family: 'dum-e',
    variant: 'Blueprint',
    label: 'DUM-E Blueprint',
    description: 'Blueprint blue with lime markings.',
    mode: 'dark',
    group: 'marvel',
    swatch: ['#071427', '#c6f432'],
  },
  {
    id: 'u-dark',
    family: 'u',
    variant: 'Dark',
    label: 'U Dark',
    description: 'Night workshop with safety orange.',
    mode: 'dark',
    group: 'marvel',
    swatch: ['#0e0c0a', '#ff6a1f'],
  },
  {
    id: 'u-midnight',
    family: 'u',
    variant: 'Midnight',
    label: 'U Midnight',
    description: 'True black with safety orange.',
    mode: 'dark',
    group: 'marvel',
    swatch: ['#000000', '#ff6a1f'],
  },
] as const satisfies readonly ThemeDefinition[];

export type ThemeId = (typeof THEMES)[number]['id'];

export const DEFAULT_THEME: ThemeId = 'dark';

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
