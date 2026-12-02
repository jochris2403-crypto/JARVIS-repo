import { getModule, MODULES, SUITE_NAME, SUITE_TAGLINE } from '@jarvis/shared';
import type { ReactNode } from 'react';
import { MODULE_NAV } from '@/app/modules';
import { LogoMark } from '@/components/brand/logo';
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
import { THEME_FAMILIES, THEMES, themesInFamily, type ThemeDefinition } from '@/lib/themes';
import { altKeyLabel, cn, isMac, modKeyLabel } from '@/lib/utils';
import { normalizeUiScale, UI_SCALES, useUiStore, type ThemePreference } from '@/stores/ui-store';

const SHORTCUTS: readonly { label: string; keys: string[] }[] = [
  { label: 'Open command palette', keys: [modKeyLabel, 'K'] },
  { label: 'Toggle sidebar', keys: [modKeyLabel, 'B'] },
  { label: 'Open settings', keys: [modKeyLabel, ','] },
  ...MODULES.flatMap((m) =>
    MODULE_NAV[m.id].map((w) => ({
      label: `${getModule(m.id).shortName}: go to ${w.label}`,
      keys: [altKeyLabel, w.shortcut],
    })),
  ),
];

export function SettingsPage() {
  const theme = useUiStore((s) => s.theme);
  const setTheme = useUiStore((s) => s.setTheme);
  const reducedMotion = useUiStore((s) => s.reducedMotion);
  const setReducedMotion = useUiStore((s) => s.setReducedMotion);
  const uiScale = useUiStore((s) => s.uiScale);
  const setUiScale = useUiStore((s) => s.setUiScale);

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-6 py-6">
      <header>
        <h1 className="text-base font-semibold tracking-tight">Settings</h1>
        <p className="mt-0.5 text-xs text-fg-muted">Preferences are stored in this browser.</p>
      </header>

      <SettingsGroup title="Appearance">
        <div className="py-3">
          <p className="text-sm font-medium text-fg">Theme</p>
          <p className="text-xs text-fg-muted">
            Standard themes, plus palettes inspired by the AIs of the Marvel universe.
          </p>
          <ThemePicker value={theme} onChange={setTheme} />
        </div>
        <SettingRow
          label="Interface scale"
          description="Size of text, controls and spacing across the whole app."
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
          label="Reduce motion"
          description="Disable interface animations and transitions."
          htmlFor="reduce-motion"
        >
          <Switch id="reduce-motion" checked={reducedMotion} onCheckedChange={setReducedMotion} />
        </SettingRow>
      </SettingsGroup>

      <SystemStatusPanel />

      <SettingsGroup title="Keyboard shortcuts">
        <ul className="grid gap-x-8 sm:grid-cols-2">
          {SHORTCUTS.map(({ label, keys }) => (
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

      <SettingsGroup title={`${getModule('friday').name} editor shortcuts`}>
        <p className="pt-2 text-xs text-fg-muted">
          Active while the F.R.I.D.A.Y. IDE is open, shown for this computer.{' '}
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

      <footer className="flex items-center gap-3 border-t border-border pt-4 text-xs text-fg-subtle">
        <LogoMark className="size-5" />
        <div className="flex flex-col gap-0.5">
          <span>
            <span className="font-medium text-fg-muted">{SUITE_NAME}</span> — {SUITE_TAGLINE}
          </span>
          {MODULES.map((m) => (
            <span key={m.id}>
              <span className="font-medium text-fg-muted">{m.name}</span> — {m.tagline}
            </span>
          ))}
        </div>
      </footer>
    </div>
  );
}

function ThemeChoice({
  theme,
  label,
  checked,
  onSelect,
}: {
  theme: ThemeDefinition;
  label: string;
  checked: boolean;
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
    </button>
  );
}

function ThemePicker({
  value,
  onChange,
}: {
  value: ThemePreference;
  onChange: (theme: ThemePreference) => void;
}) {
  return (
    <div role="radiogroup" aria-label="Theme" className="mt-3 flex flex-col gap-3">
      <div>
        <p className="mb-1.5 text-2xs font-medium tracking-wide text-fg-subtle uppercase">
          Standard
        </p>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {THEMES.filter((t) => t.group === 'standard').map((t) => (
            <ThemeChoice
              key={t.id}
              theme={t}
              label={t.label}
              checked={t.id === value}
              onSelect={() => onChange(t.id)}
            />
          ))}
        </div>
      </div>
      <div>
        <p className="mb-1.5 text-2xs font-medium tracking-wide text-fg-subtle uppercase">
          Marvel AIs
        </p>
        <div className="flex flex-col gap-1.5">
          {THEME_FAMILIES.map((family) => (
            <div key={family.id} className="grid grid-cols-[6.5rem_1fr] items-center gap-2">
              <span className="truncate text-xs font-medium text-fg">{family.label}</span>
              <div className="grid grid-cols-3 gap-2">
                {themesInFamily(family.id).map((t) => (
                  <ThemeChoice
                    key={t.id}
                    theme={t}
                    label={t.variant ?? t.label}
                    checked={t.id === value}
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
