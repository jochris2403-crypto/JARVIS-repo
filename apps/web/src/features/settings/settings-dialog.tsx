import { MODULES, SUITE_NAME, SUITE_TAGLINE } from '@jarvis/shared';
import { useState, type ReactNode } from 'react';
import { moduleNav } from '@/app/modules';
import { LogoMark } from '@/components/brand/logo';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Kbd } from '@/components/ui/kbd';
import { Select } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { ThemeSwatch } from '@/components/ui/theme-swatch';
import {
  combosFor,
  comboKeys,
  FRIDAY_SHORTCUTS,
  SHORTCUT_GROUPS,
} from '@/features/friday/shortcuts';
import { SystemStatusPanel } from '@/features/system/system-status-panel';
import { useSystemPrefersDark } from '@/hooks/use-theme';
import {
  getTheme,
  THEME_FAMILIES,
  THEMES,
  themesInFamily,
  type ThemeDefinition,
  type ThemeId,
} from '@/lib/themes';
import { useNames, type Names } from '@/lib/names';
import { notify } from '@/lib/notify';
import { altKeyLabel, cn, isMac, modKeyLabel } from '@/lib/utils';
import { normalizeUiScale, UI_SCALES, useUiStore, type ThemePreference } from '@/stores/ui-store';

type UiState = ReturnType<typeof useUiStore.getState>;
import { ThemePreview } from './theme-preview';

function shortcutsFor(n: Names): readonly { label: string; keys: string[] }[] {
  return [
    { label: 'Open command palette', keys: [modKeyLabel, 'K'] },
    { label: 'Toggle sidebar', keys: [modKeyLabel, 'B'] },
    { label: 'Open settings', keys: [modKeyLabel, ','] },
    ...MODULES.flatMap((m) =>
      moduleNav(m.id, undefined, n.stark).map((w) => ({
        label: `${n.short(m.id)}: go to ${w.label}`,
        keys: [altKeyLabel, w.shortcut],
      })),
    ),
  ];
}

const SECTIONS = [
  { id: 'appearance', label: 'Appearance' },
  { id: 'system', label: 'System' },
  { id: 'shortcuts', label: 'Shortcuts' },
  { id: 'editor', label: 'Editor shortcuts' },
  { id: 'about', label: 'About' },
] as const;
type SectionId = (typeof SECTIONS)[number]['id'];

/** Settings, in a dialog over whatever is open (⌘, / Ctrl+,, the sidebar or the palette). */
export function SettingsDialog() {
  const open = useUiStore((s) => s.settingsOpen);
  const setOpen = useUiStore((s) => s.setSettingsOpen);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="top-[4%] flex max-h-[92vh] w-[min(64rem,calc(100vw-2rem))] max-w-none flex-col">
        {open && <SettingsBody onClose={() => setOpen(false)} />}
      </DialogContent>
    </Dialog>
  );
}

/** Everything Settings changes: nothing applies until Save. */
interface Prefs {
  theme: ThemePreference;
  uiScale: UiState['uiScale'];
  starkTheme: boolean;
  reducedMotion: boolean;
}

const PREF_KEYS = ['theme', 'uiScale', 'starkTheme', 'reducedMotion'] as const;

function SettingsBody({ onClose }: { onClose: () => void }) {
  const theme = useUiStore((s) => s.theme);
  const uiScale = useUiStore((s) => s.uiScale);
  const starkTheme = useUiStore((s) => s.starkTheme);
  const reducedMotion = useUiStore((s) => s.reducedMotion);
  const saved: Prefs = { theme, uiScale, starkTheme, reducedMotion };
  const [section, setSection] = useState<SectionId>('appearance');
  // Changes are only tried out (the theme in the preview) until Save.
  const [prefs, setPrefs] = useState<Prefs>(() => ({
    ...saved,
    theme: useUiStore.getState().settingsThemeDraft ?? theme,
  }));
  const draft = prefs.theme;
  const setDraft = (value: ThemePreference) => setPrefs((p) => ({ ...p, theme: value }));
  const prefersDark = useSystemPrefersDark();
  const previewed: ThemeId = draft === 'system' ? (prefersDark ? 'dark' : 'light') : draft;
  const changed = PREF_KEYS.filter((k) => prefs[k] !== saved[k]);
  const unsaved = changed.length > 0;

  const save = () => {
    const ui = useUiStore.getState();
    if (prefs.theme !== theme) ui.setTheme(prefs.theme);
    if (prefs.uiScale !== uiScale) ui.setUiScale(prefs.uiScale);
    if (prefs.starkTheme !== starkTheme) ui.setStarkTheme(prefs.starkTheme);
    if (prefs.reducedMotion !== reducedMotion) ui.setReducedMotion(prefs.reducedMotion);
    notify('success', 'Settings saved');
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>Settings</DialogTitle>
        <DialogDescription>Preferences are stored in this browser.</DialogDescription>
      </DialogHeader>
      <div className="flex min-h-0 flex-1">
        <nav aria-label="Settings sections" className="w-44 shrink-0 border-r border-border p-2">
          {SECTIONS.map((s) => (
            <button
              key={s.id}
              type="button"
              aria-current={s.id === section ? 'true' : undefined}
              onClick={() => setSection(s.id)}
              className={cn(
                'flex h-8 w-full items-center rounded-md px-2 text-left text-sm transition-colors',
                s.id === section
                  ? 'bg-surface-active text-fg'
                  : 'text-fg-muted hover:bg-surface-hover hover:text-fg',
              )}
            >
              {s.label}
            </button>
          ))}
        </nav>
        <div className="min-w-0 flex-1 overflow-y-auto px-5 py-4">
          {section === 'appearance' && (
            <AppearanceSection
              draft={draft}
              onDraft={setDraft}
              previewed={previewed}
              saved={theme}
              prefs={prefs}
              savedPrefs={saved}
              onPrefs={(change) => setPrefs((p) => ({ ...p, ...change }))}
            />
          )}
          {section === 'system' && <SystemStatusPanel />}
          {section === 'shortcuts' && <ShortcutsSection />}
          {section === 'editor' && <EditorShortcutsSection />}
          {section === 'about' && <AboutSection />}
        </div>
      </div>
      <DialogFooter className="items-center">
        {unsaved && (
          <p className="mr-auto text-xs text-fg-muted" role="status">
            {changed.length === 1 && changed[0] === 'theme' ? (
              <>
                Previewing <span className="font-medium text-fg">{getTheme(draft).label}</span>; the
                app keeps {getTheme(theme).label} until you save.
              </>
            ) : (
              <>
                {changed.length} unsaved change{changed.length === 1 ? '' : 's'}; nothing applies
                until you save.
              </>
            )}
          </p>
        )}
        {unsaved && (
          <Button variant="ghost" onClick={() => setPrefs(saved)}>
            Discard
          </Button>
        )}
        <Button variant="ghost" onClick={onClose}>
          {unsaved ? 'Close without saving' : 'Done'}
        </Button>
        <Button variant="primary" disabled={!unsaved} onClick={save}>
          Save
        </Button>
      </DialogFooter>
    </>
  );
}

function AppearanceSection({
  draft,
  onDraft,
  previewed,
  saved,
  prefs,
  savedPrefs,
  onPrefs,
}: {
  draft: ThemePreference;
  onDraft: (theme: ThemePreference) => void;
  previewed: ThemeId;
  saved: ThemePreference;
  prefs: Prefs;
  savedPrefs: Prefs;
  onPrefs: (change: Partial<Prefs>) => void;
}) {
  const { reducedMotion, uiScale, starkTheme } = prefs;
  const setReducedMotion = (reducedMotion: boolean) => onPrefs({ reducedMotion });
  const setUiScale = (uiScale: Prefs['uiScale']) => onPrefs({ uiScale });
  const setStarkTheme = (starkTheme: boolean) => onPrefs({ starkTheme });
  const pending = (key: keyof Prefs) => prefs[key] !== savedPrefs[key];
  return (
    <div className="flex flex-col gap-5">
      <section
        aria-label="Theme"
        className="grid gap-5 lg:grid-cols-[minmax(0,27rem)_minmax(0,1fr)]"
      >
        <div>
          <p className="text-sm font-medium text-fg">Theme</p>
          <p className="text-xs text-fg-muted">
            Pick one to try it in the preview; Save applies it to the app.
          </p>
          <ThemePicker value={draft} saved={saved} onChange={onDraft} />
        </div>
        <div className="flex min-w-0 flex-col gap-1.5 lg:sticky lg:top-0 lg:self-start">
          <p className="text-2xs font-medium tracking-wide text-fg-subtle uppercase">
            Preview — {getTheme(draft).label}
          </p>
          <ThemePreview theme={previewed} />
          <p className="text-2xs text-fg-subtle">
            Click the modules on the left of the preview and its tabs to look around.
          </p>
        </div>
      </section>
      <div className="divide-y divide-border rounded-lg border border-border bg-surface px-4">
        <SettingRow
          label="Interface scale"
          description={`Size of text, controls and spacing across the whole app.${pending('uiScale') ? ' Unsaved.' : ''}`}
          htmlFor="ui-scale"
        >
          <Select
            id="ui-scale"
            className="w-28"
            value={String(uiScale)}
            onChange={(e) => setUiScale(normalizeUiScale(Number(e.target.value)))}
          >
            {UI_SCALES.map((scale) => (
              <option key={scale} value={scale}>
                {Math.round(scale * 100)}%
              </option>
            ))}
          </Select>
        </SettingRow>
        <SettingRow
          label="Stark theme"
          description={`Marvel names for modules and tabs (F.R.I.D.A.Y., E.D.I.T.H., Schematics, Suit-Up…). Turn off for plain names (Code, Git, Schema, Changes…).${pending('starkTheme') ? ' Unsaved.' : ''}`}
          htmlFor="stark-theme"
        >
          <Switch id="stark-theme" checked={starkTheme} onCheckedChange={setStarkTheme} />
        </SettingRow>
        <SettingRow
          label="Reduce motion"
          description={`Disable interface animations and transitions.${pending('reducedMotion') ? ' Unsaved.' : ''}`}
          htmlFor="reduce-motion"
        >
          <Switch id="reduce-motion" checked={reducedMotion} onCheckedChange={setReducedMotion} />
        </SettingRow>
      </div>
    </div>
  );
}

function ShortcutsSection() {
  const shortcuts = shortcutsFor(useNames());
  return (
    <div className="flex flex-col gap-4">
      <SettingsGroup title="Keyboard shortcuts">
        <ul className="grid gap-x-8 sm:grid-cols-2">
          {shortcuts.map(({ label, keys }) => (
            <li key={label} className="flex h-8 items-center justify-between text-xs text-fg-muted">
              {label}
              <span className="flex gap-0.5">
                {keys.map((key) => (
                  <Kbd key={key}>{key}</Kbd>
                ))}
              </span>
            </li>
          ))}
        </ul>
      </SettingsGroup>
    </div>
  );
}

function EditorShortcutsSection() {
  const n = useNames();
  return (
    <div className="flex flex-col gap-4">
      <SettingsGroup title={`${n.module('friday')} editor shortcuts`}>
        <p className="pt-2 text-xs text-fg-muted">
          Active while the {n.module('friday')} editor is open, shown for this computer.{' '}
          {isMac
            ? 'On Windows and Linux, ⌘ becomes Ctrl and ⌥ becomes Alt.'
            : 'On macOS, Ctrl becomes ⌘ (Ctrl+H stays Ctrl) and Alt becomes ⌥.'}
        </p>
        <div className="grid gap-x-8 sm:grid-cols-2">
          {SHORTCUT_GROUPS.map((group) => (
            <section key={group} aria-label={`${group} shortcuts`} className="pt-3">
              <h3 className="pb-1 text-2xs font-semibold tracking-wide text-fg-subtle uppercase">
                {group}
              </h3>
              <ul>
                {FRIDAY_SHORTCUTS.filter((d) => d.group === group).map((def) => (
                  <li
                    key={def.id}
                    className="flex min-h-8 items-center justify-between gap-3 text-xs text-fg-muted"
                  >
                    <span>
                      {def.label}
                      {def.scope === 'terminal' && (
                        <span className="ml-1.5 text-2xs text-fg-subtle">in the terminal</span>
                      )}
                      {def.scope === 'java' && (
                        <span className="ml-1.5 text-2xs text-fg-subtle">in Java files</span>
                      )}
                    </span>
                    <span className="flex flex-wrap items-center justify-end gap-1">
                      {combosFor(def).map((combo, i) => (
                        <span key={i} className="flex items-center gap-0.5">
                          {i > 0 && <span className="px-0.5 text-2xs text-fg-subtle">or</span>}
                          {comboKeys(combo).map((key) => (
                            <Kbd key={key}>{key}</Kbd>
                          ))}
                        </span>
                      ))}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      </SettingsGroup>
    </div>
  );
}

function AboutSection() {
  const n = useNames();
  return (
    <footer className="flex items-center gap-3 text-xs text-fg-subtle">
      <LogoMark className="size-5" />
      <div className="flex flex-col gap-0.5">
        <span>
          <span className="font-medium text-fg-muted">{SUITE_NAME}</span> — {SUITE_TAGLINE}
        </span>
        {MODULES.map((m) => (
          <span key={m.id}>
            <span className="font-medium text-fg-muted">{n.module(m.id)}</span> —{' '}
            {n.stark ? m.tagline : m.description}
          </span>
        ))}
      </div>
    </footer>
  );
}

function ThemeChoice({
  theme,
  label,
  checked,
  current,
  onSelect,
}: {
  theme: ThemeDefinition;
  label: string;
  checked: boolean;
  current: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={checked}
      aria-label={theme.label}
      title={theme.description}
      onClick={onSelect}
      className={cn(
        'flex min-w-0 items-center gap-2 rounded-md border px-2 py-1.5 text-left text-xs transition-colors',
        'hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
        checked ? 'border-accent bg-accent-muted text-fg' : 'border-border text-fg-muted',
      )}
    >
      <ThemeSwatch colors={theme.swatch} />
      <span className="truncate">{label}</span>
      {current && (
        <span
          className="ml-auto size-1.5 shrink-0 rounded-full bg-success"
          title="The theme in use now"
        >
          <span className="sr-only">(in use)</span>
        </span>
      )}
    </button>
  );
}

function ThemePicker({
  value,
  saved,
  onChange,
}: {
  value: ThemePreference;
  /** The theme the app uses now, marked in the list. */
  saved: ThemePreference;
  onChange: (theme: ThemePreference) => void;
}) {
  return (
    <div role="radiogroup" aria-label="Theme" className="mt-3 flex flex-col gap-3">
      <div>
        <p className="mb-1.5 text-2xs font-medium tracking-wide text-fg-subtle uppercase">
          Standard
        </p>
        <div className="grid grid-cols-3 gap-2">
          {THEMES.filter((t) => t.group === 'standard').map((t) => (
            <ThemeChoice
              key={t.id}
              theme={t}
              label={t.label}
              checked={t.id === value}
              current={t.id === saved}
              onSelect={() => onChange(t.id)}
            />
          ))}
        </div>
      </div>
      <div>
        <p className="mb-1.5 text-2xs font-medium tracking-wide text-fg-subtle uppercase">
          Palettes
        </p>
        <div className="flex flex-col gap-1.5">
          {THEME_FAMILIES.map((family) => (
            <div key={family.id} className="grid grid-cols-[5rem_1fr] items-center gap-2">
              <span className="truncate text-xs font-medium text-fg">{family.label}</span>
              <div className="grid grid-cols-3 gap-2">
                {themesInFamily(family.id).map((t) => (
                  <ThemeChoice
                    key={t.id}
                    theme={t}
                    label={t.variant ?? t.label}
                    checked={t.id === value}
                    current={t.id === saved}
                    onSelect={() => onChange(t.id as ThemePreference)}
                  />
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function SettingsGroup({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="rounded-lg border border-border bg-surface shadow-raised">
      <h2 className="flex h-10 items-center border-b border-border px-4 text-xs font-semibold">
        {title}
      </h2>
      <div className="divide-y divide-border px-4 py-1">{children}</div>
    </section>
  );
}

function SettingRow({
  label,
  description,
  htmlFor,
  children,
}: {
  label: string;
  description: string;
  htmlFor?: string;
  children: ReactNode;
}) {
  return (
    <div className="flex items-center justify-between gap-6 py-3">
      <div className="min-w-0">
        <label htmlFor={htmlFor} className="text-sm font-medium text-fg">
          {label}
        </label>
        <p className="text-xs text-fg-muted">{description}</p>
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}
