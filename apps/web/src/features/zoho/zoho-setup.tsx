import type { ZohoStatus } from '@jarvis/shared';
import { ChevronRight, RotateCw, Upload } from 'lucide-react';
import { useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { installZohoVsix, restartZoho, setupZoho, updateZohoSetting } from '@/api/zoho';
import { notify } from '@/lib/notify';
import { cn } from '@/lib/utils';
import { ZohoServicesIcon } from './zoho-icon';
import { applyZohoStatus, hostLabel } from './zoho-status-info';
import { useZohoStore } from './zoho-store';

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Turn on / off, where the extension comes from, restart: shared by the view and Extensions. */
export function ZohoSetupControls({ compact = false }: { compact?: boolean }) {
  const status = useZohoStore((s) => s.status);
  const [busy, setBusy] = useState<string | null>(null);
  const [path, setPath] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);

  const run = async (what: string, action: () => Promise<ZohoStatus>) => {
    setBusy(what);
    try {
      applyZohoStatus(await action());
    } catch (error) {
      notify('error', `Zoho Services: ${what} failed`, { description: message(error) });
    } finally {
      setBusy(null);
    }
  };

  if (status && !status.available) {
    return (
      <p className="text-2xs text-fg-muted">
        {status.reason ?? 'Zoho Services is not available on this server.'}
      </p>
    );
  }
  const label = hostLabel(status);
  return (
    <div className="flex flex-col gap-2 text-2xs">
      <div className="flex items-center justify-between gap-2">
        <label htmlFor="zoho-enabled" className="text-fg-muted">
          Run Zoho Services
        </label>
        <Switch
          id="zoho-enabled"
          checked={Boolean(status?.enabled)}
          disabled={busy !== null || !status}
          onCheckedChange={(enabled) =>
            void run(enabled ? 'Turn on' : 'Turn off', () => setupZoho({ enabled }))
          }
        />
      </div>
      <div className="flex items-center gap-1.5">
        <span
          className={cn(
            'size-1.5 rounded-full',
            label.tone === 'ok' && 'bg-success',
            label.tone === 'busy' && 'animate-pulse bg-warning',
            label.tone === 'bad' && 'bg-danger',
            label.tone === 'off' && 'bg-fg-subtle',
          )}
        />
        <span className="text-fg">{label.text}</span>
        {status?.enabled && (
          <Button
            size="xs"
            variant="ghost"
            className="ml-auto"
            loading={busy === 'Restart'}
            disabled={busy !== null}
            onClick={() => void run('Restart', restartZoho)}
          >
            <RotateCw /> Restart
          </Button>
        )}
      </div>
      {status?.hostError && <p className="text-danger break-words">{status.hostError}</p>}
      {status?.extension ? (
        <p className="text-fg-subtle break-all">
          {status.extension.displayName} {status.extension.version} ·{' '}
          {status.extension.source === 'vscode'
            ? 'the copy VS Code installed'
            : status.extension.source === 'installed'
              ? 'installed from a .vsix'
              : 'a folder you chose'}
          {!compact && <span className="block">{status.extension.path}</span>}
        </p>
      ) : (
        status?.enabled && (
          <p className="text-fg-muted">
            Install the Zoho Services extension in VS Code, or install its .vsix here.
          </p>
        )
      )}
      {status && (
        <p className={cn(status.java.available ? 'text-fg-subtle' : 'text-warning')}>
          Java tooling (build, run and debug):{' '}
          {status.java.available ? 'found' : (status.java.reason ?? 'not found')}
        </p>
      )}
      {!compact && (
        <>
          <div className="flex items-center gap-1.5">
            <input
              ref={file}
              type="file"
              accept=".vsix"
              className="hidden"
              aria-label="Zoho Services .vsix file"
              onChange={(e) => {
                const chosen = e.target.files?.[0];
                e.target.value = '';
                if (chosen) void run('Install', () => installZohoVsix(chosen));
              }}
            />
            <Button
              size="xs"
              variant="outline"
              loading={busy === 'Install'}
              disabled={busy !== null}
              onClick={() => file.current?.click()}
            >
              <Upload /> Install from .vsix…
            </Button>
          </div>
          <form
            className="flex items-center gap-1.5"
            onSubmit={(e) => {
              e.preventDefault();
              void run('Use folder', () => setupZoho({ extensionPath: path?.trim() || null }));
            }}
          >
            <Input
              aria-label="Extension folder"
              placeholder="Extension folder (empty: find automatically)"
              value={path ?? (status?.extension?.source === 'custom' ? status.extension.path : '')}
              onChange={(e) => setPath(e.target.value)}
              className="h-6 text-2xs"
              spellCheck={false}
            />
            <Button size="xs" variant="secondary" type="submit" disabled={busy !== null}>
              Use
            </Button>
          </form>
        </>
      )}
    </div>
  );
}

/** The extension's own settings (`contributes.configuration`), saved as user settings. */
export function ZohoSettingsForm() {
  const contributes = useZohoStore((s) => s.contributes);
  const settings = useZohoStore((s) => s.settings);
  const [draft, setDraft] = useState<Record<string, string>>({});
  if (!contributes?.configuration.length) return null;
  const save = async (key: string, value: unknown) => {
    try {
      await updateZohoSetting(key, value);
    } catch (error) {
      notify('error', `Could not save ${key}`, { description: message(error) });
    }
  };
  return (
    <div className="flex flex-col gap-2" role="group" aria-label="Zoho Services settings">
      {contributes.configuration.map((setting) => {
        const id = `zoho-setting-${setting.key}`;
        const value = settings[setting.key] ?? setting.default;
        const short = setting.key.replace(/^zohoservices\./i, '');
        return (
          <div key={setting.key} className="flex flex-col gap-1 text-2xs">
            <label htmlFor={id} className="font-medium text-fg">
              {short}
            </label>
            {setting.description && <span className="text-fg-subtle">{setting.description}</span>}
            {setting.type === 'boolean' ? (
              <Switch
                id={id}
                checked={Boolean(value)}
                onCheckedChange={(v) => void save(setting.key, v)}
              />
            ) : setting.enum ? (
              <Select
                id={id}
                className="h-6 text-2xs"
                value={String(value ?? '')}
                onChange={(e) => void save(setting.key, e.target.value)}
              >
                {setting.enum.map((o) => (
                  <option key={o} value={o}>
                    {o}
                  </option>
                ))}
              </Select>
            ) : (
              <Input
                id={id}
                className="h-6 text-2xs"
                spellCheck={false}
                value={
                  draft[setting.key] ??
                  (value === null || value === undefined
                    ? ''
                    : typeof value === 'object'
                      ? JSON.stringify(value)
                      : String(value))
                }
                onChange={(e) => setDraft((d) => ({ ...d, [setting.key]: e.target.value }))}
                onBlur={() => {
                  const text = draft[setting.key];
                  if (text === undefined) return;
                  setDraft(({ [setting.key]: _gone, ...rest }) => rest);
                  let next: unknown = text;
                  if (setting.type === 'number' || setting.type === 'integer')
                    next = text === '' ? null : Number(text);
                  else if (setting.type === 'object' || setting.type === 'array') {
                    try {
                      next = JSON.parse(text);
                    } catch {
                      notify('error', `${short}: not valid JSON`);
                      return;
                    }
                  }
                  void save(setting.key, next);
                }}
              />
            )}
          </div>
        );
      })}
    </div>
  );
}

/** Zoho Services' entry at the top of the Extensions panel. */
export function ZohoExtensionItem() {
  const status = useZohoStore((s) => s.status);
  const [open, setOpen] = useState(false);
  const on = Boolean(status?.enabled);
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
          <ZohoServicesIcon className="size-4.5" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setOpen(!open)}
              aria-expanded={open}
              className="min-w-0 truncate text-left text-xs font-semibold text-fg hover:underline"
            >
              Zoho Services
            </button>
            {on && (
              <span className="shrink-0 rounded-sm bg-success-muted px-1 text-[0.625rem] font-medium text-success">
                Enabled
              </span>
            )}
          </div>
          <p className={cn('mt-0.5 text-2xs text-fg-muted', !open && 'line-clamp-2')}>
            Clone Zoho service projects, set up deployments, build, run and debug them, with the
            Zoho Services extension VS Code uses.
          </p>
          <div className="mt-1.5 flex items-center gap-1.5">
            <span className="text-[0.625rem] text-fg-subtle">Zoho · VS Code extension</span>
            <Button
              size="xs"
              variant="ghost"
              className="ml-auto text-fg-muted"
              onClick={() => setOpen(!open)}
              aria-label="Zoho Services settings"
            >
              <ChevronRight className={cn(open && 'rotate-90')} /> Settings
            </Button>
          </div>
        </div>
      </div>
      {open && (
        <div className="flex flex-col gap-3 bg-surface-raised/40 px-3 pt-1 pb-3 pl-14">
          <ZohoSetupControls />
          {status?.enabled && <ZohoSettingsForm />}
        </div>
      )}
    </li>
  );
}
