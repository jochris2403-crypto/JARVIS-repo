import {
  Bot,
  Brackets,
  ChevronRight,
  Coffee,
  Database,
  FileCode2,
  FileJson,
  IndentIncrease,
  type LucideIcon,
  Map as MapIcon,
  Palette,
  Save,
  Sparkles,
  SquareTerminal,
  Code,
  Highlighter,
  WrapText,
  Pilcrow,
  Search,
} from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { cn } from '@/lib/utils';
import { CopilotAccount } from '../copilot/copilot-account';
import { ZohoExtensionItem } from '../../zoho/zoho-setup';
import { shortcutHint } from '../shortcuts';
import { settingsOf, useExtensionsStore } from './extensions-store';
import {
  CATEGORY_ORDER,
  EXTENSIONS,
  type ExtensionCategory,
  type ExtensionDef,
  type ExtensionSetting,
} from './registry';

const ICONS: Record<string, LucideIcon> = {
  copilot: Bot,
  'java-formatter': Coffee,
  'jsp-formatter': FileCode2,
  prettier: Sparkles,
  'xml-formatter': Code,
  'sql-formatter': Database,
  'format-on-save': Save,
  'jsp-language': FileJson,
  'bracket-colors': Brackets,
  'indent-guides': IndentIncrease,
  minimap: MapIcon,
  'word-wrap': WrapText,
  'todo-highlight': Highlighter,
  'color-preview': Palette,
  whitespace: Pilcrow,
  vim: SquareTerminal,
};

type Filter = 'all' | 'enabled' | ExtensionCategory;

/** Built-in extensions, all off until switched on here. */
export function ExtensionsPanel() {
  const enabled = useExtensionsStore((s) => s.enabled);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [expanded, setExpanded] = useState<string | null>(null);

  const q = query.trim().toLowerCase();
  const visible = EXTENSIONS.filter((e) => {
    if (filter === 'enabled' && !enabled.includes(e.id)) return false;
    if (filter !== 'all' && filter !== 'enabled' && e.category !== filter) return false;
    if (!q) return true;
    return [e.name, e.description, ...e.tags].some((t) => t.toLowerCase().includes(q));
  });

  return (
    <div className="flex h-full flex-col">
      <div className="flex shrink-0 flex-col gap-1.5 border-b border-border p-2">
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-fg-subtle" />
          <Input
            aria-label="Search extensions"
            placeholder="Search extensions"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="h-7 pl-7 text-xs"
          />
        </div>
        <div className="flex flex-wrap gap-1" role="group" aria-label="Show">
          {(['all', 'enabled', ...CATEGORY_ORDER] as Filter[]).map((f) => (
            <button
              key={f}
              type="button"
              aria-pressed={filter === f}
              onClick={() => setFilter(f)}
              className={cn(
                'rounded-full border px-2 py-0.5 text-2xs',
                filter === f
                  ? 'border-accent bg-accent-muted text-accent'
                  : 'border-border text-fg-muted hover:bg-surface-hover',
              )}
            >
              {f === 'all' ? 'All' : f === 'enabled' ? `Enabled (${enabled.length})` : f}
            </button>
          ))}
        </div>
      </div>
      <ul className="min-h-0 flex-1 overflow-auto" aria-label="Extensions">
        {(filter === 'all' || filter === 'enabled') &&
          (!q || 'zoho services java tomcat deployment'.includes(q)) && <ZohoExtensionItem />}
        {visible.map((ext) => (
          <ExtensionItem
            key={ext.id}
            ext={ext}
            on={enabled.includes(ext.id)}
            open={expanded === ext.id}
            onToggleOpen={() => setExpanded(expanded === ext.id ? null : ext.id)}
          />
        ))}
        {!visible.length && (
          <li className="px-3 py-6 text-center text-xs text-fg-muted">
            {filter === 'enabled' && !q
              ? 'Nothing enabled yet. Pick an extension and press Enable.'
              : 'No extension matches.'}
          </li>
        )}
      </ul>
      <p className="shrink-0 border-t border-border px-3 py-1.5 text-2xs text-fg-subtle">
        Format the open file with {shortcutHint('formatDocument')}. Choices are saved in this
        browser.
      </p>
    </div>
  );
}

function ExtensionItem({
  ext,
  on,
  open,
  onToggleOpen,
}: {
  ext: ExtensionDef;
  on: boolean;
  open: boolean;
  onToggleOpen: () => void;
}) {
  const setEnabled = useExtensionsStore((s) => s.setEnabled);
  const Icon = ICONS[ext.id] ?? Sparkles;
  return (
    <li className="border-b border-border/60">
      <div className="flex gap-2.5 px-3 py-2.5">
        <div
          className={cn(
            'flex size-9 shrink-0 items-center justify-center rounded-md border',
            on
              ? 'border-accent/50 bg-accent-muted text-accent'
              : 'border-border bg-surface-raised text-fg-muted',
          )}
        >
          <Icon className="size-4.5" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={onToggleOpen}
              aria-expanded={open}
              className="min-w-0 truncate text-left text-xs font-semibold text-fg hover:underline"
            >
              {ext.name}
            </button>
            {on && (
              <span className="shrink-0 rounded-sm bg-success-muted px-1 text-[0.625rem] font-medium text-success">
                Enabled
              </span>
            )}
          </div>
          <p className={cn('mt-0.5 text-2xs text-fg-muted', !open && 'line-clamp-2')}>
            {ext.description}
          </p>
          {ext.id === 'copilot' && (on || open) && (
            <div className="mt-2">
              <CopilotAccount />
            </div>
          )}
          <div className="mt-1.5 flex items-center gap-1.5">
            <span className="text-[0.625rem] text-fg-subtle">STARK · {ext.category}</span>
            <span className="ml-auto flex shrink-0 items-center gap-1">
              {ext.settings.length > 0 && (
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={onToggleOpen}
                  aria-label={`${ext.name} settings`}
                  className="text-fg-muted"
                >
                  <ChevronRight className={cn(open && 'rotate-90')} /> Settings
                </Button>
              )}
              <Button
                size="xs"
                variant={on ? 'outline' : 'primary'}
                onClick={() => setEnabled(ext.id, !on)}
                aria-label={`${on ? 'Disable' : 'Enable'} ${ext.name}`}
              >
                {on ? 'Disable' : 'Enable'}
              </Button>
            </span>
          </div>
        </div>
      </div>
      {open && (
        <div className="flex flex-col gap-2 bg-surface-raised/40 px-3 pt-1 pb-3 pl-14">
          <div className="flex flex-wrap gap-1">
            {ext.tags.map((t) => (
              <span
                key={t}
                className="rounded-sm border border-border px-1.5 text-[0.625rem] text-fg-muted"
              >
                {t}
              </span>
            ))}
          </div>
          {ext.settings.length > 0 && <SettingsForm ext={ext} />}
        </div>
      )}
    </li>
  );
}

function SettingsForm({ ext }: { ext: ExtensionDef }) {
  const stored = useExtensionsStore((s) => s.settings);
  const setSetting = useExtensionsStore((s) => s.setSetting);
  const reset = useExtensionsStore((s) => s.resetSettings);
  const values = settingsOf(ext.id, stored);
  const changed = !!stored[ext.id] && Object.keys(stored[ext.id]!).length > 0;
  return (
    <div className="flex flex-col gap-1.5" aria-label={`${ext.name} settings`} role="group">
      {ext.settings.map((setting) => (
        <SettingField
          key={setting.key}
          id={`${ext.id}-${setting.key}`}
          setting={setting}
          value={values[setting.key]!}
          onChange={(v) => setSetting(ext.id, setting.key, v)}
        />
      ))}
      {changed && (
        <Button size="xs" variant="link" className="self-start px-0" onClick={() => reset(ext.id)}>
          Restore defaults
        </Button>
      )}
    </div>
  );
}

function SettingField({
  id,
  setting,
  value,
  onChange,
}: {
  id: string;
  setting: ExtensionSetting;
  value: string | number | boolean;
  onChange: (value: string | number | boolean) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-2 text-2xs">
      <label htmlFor={id} className="text-fg-muted">
        {setting.label}
      </label>
      {setting.type === 'boolean' ? (
        <Switch id={id} checked={Boolean(value)} onCheckedChange={(v) => onChange(v)} />
      ) : setting.type === 'select' ? (
        <Select
          id={id}
          className="h-6 w-40 text-2xs"
          value={String(value)}
          onChange={(e) => onChange(e.target.value)}
        >
          {setting.options?.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </Select>
      ) : (
        <Input
          id={id}
          type="number"
          min={setting.min}
          max={setting.max}
          value={Number(value)}
          onChange={(e) => {
            const n = Number(e.target.value);
            if (Number.isFinite(n) && n >= (setting.min ?? 0) && n <= (setting.max ?? 1000))
              onChange(n);
          }}
          className="h-6 w-16 text-right text-2xs"
        />
      )}
    </div>
  );
}
