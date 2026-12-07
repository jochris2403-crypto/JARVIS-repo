import type { ZohoDbConfig } from '@jarvis/shared';
import { ChevronRight, Database, RefreshCw } from 'lucide-react';
import { useCallback, useState, type FormEvent, type ReactNode } from 'react';
import { fetchZohoDbConfigs, saveZohoDbConfig } from '@/api/zoho';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import { Tooltip } from '@/components/ui/tooltip';
import { errorMessage } from '@/lib/errors';
import { notify } from '@/lib/notify';
import { cn } from '@/lib/utils';

type SectionComponent = (props: {
  title: string;
  defaultOpen?: boolean;
  actions?: ReactNode;
  onOpen?: () => void;
  children: ReactNode;
}) => ReactNode;

/**
 * The MySQL login of each Zoho project, the same settings as the extension's
 * "Switch Database: To MySQL" form. They live in the project's
 * `.zcode/zohoprojectconf.json`; every run and debug copies them into the deployment's
 * configuration.properties, so editing that file directly does not last.
 */
export function DbConfigSection({ Section }: { Section: SectionComponent }) {
  const [configs, setConfigs] = useState<ZohoDbConfig[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const load = useCallback(async () => {
    setLoading(true);
    try {
      setConfigs(await fetchZohoDbConfigs());
      setError(null);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setLoading(false);
    }
  }, []);

  return (
    <Section
      title="MySQL configuration"
      defaultOpen={false}
      onOpen={() => {
        if (configs === null) void load();
      }}
      actions={
        <Tooltip content="Reload the database settings">
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label="Reload the database settings"
            onClick={() => void load()}
            loading={loading}
          >
            <RefreshCw />
          </Button>
        </Tooltip>
      }
    >
      {error ? (
        <p className="px-3 py-2 text-2xs text-danger">{error}</p>
      ) : !configs ? (
        <p className="px-3 py-1 text-2xs text-fg-subtle">Loading…</p>
      ) : !configs.length ? (
        <p className="px-3 py-2 text-2xs text-fg-subtle">
          No Zoho project is open. Clone or set one up first.
        </p>
      ) : (
        <ul aria-label="Projects' MySQL settings" className="pb-1">
          {configs.map((config) => (
            <ProjectDb
              key={config.project}
              config={config}
              single={configs.length === 1}
              onSaved={(saved) =>
                setConfigs(
                  (list) => list?.map((c) => (c.project === saved.project ? saved : c)) ?? null,
                )
              }
            />
          ))}
        </ul>
      )}
    </Section>
  );
}

function ProjectDb({
  config,
  single,
  onSaved,
}: {
  config: ZohoDbConfig;
  single: boolean;
  onSaved: (config: ZohoDbConfig) => void;
}) {
  const [open, setOpen] = useState(single);
  return (
    <li>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        title={config.project}
        className="flex h-6 w-full items-center gap-1.5 px-2 text-left text-xs text-fg hover:bg-surface-hover"
      >
        <ChevronRight
          className={cn('size-3.5 shrink-0 transition-transform', open && 'rotate-90')}
        />
        <Database className="size-3.5 shrink-0 text-fg-muted" />
        <span className="truncate">{config.name}</span>
        <span className="ml-auto truncate text-2xs text-fg-subtle">
          {config.user || '—'}@{config.host || '—'}
        </span>
      </button>
      {open && <DbForm key={JSON.stringify(config)} config={config} onSaved={onSaved} />}
    </li>
  );
}

function DbForm({
  config,
  onSaved,
}: {
  config: ZohoDbConfig;
  onSaved: (config: ZohoDbConfig) => void;
}) {
  const [host, setHost] = useState(config.host || 'localhost');
  const [user, setUser] = useState(config.user || 'root');
  const [schema, setSchema] = useState(config.schema);
  const [password, setPassword] = useState('');
  const [clearPassword, setClearPassword] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const id = (field: string) => `zoho-db-${field}-${config.name}`;

  const check = (value: string, label: string) =>
    !value.trim()
      ? `${label} is required.`
      : /\s/.test(value.trim())
        ? `${label} cannot contain spaces.`
        : null;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const found: Record<string, string> = {};
    for (const [key, value, label] of [
      ['host', host, 'Host name'],
      ['user', user, 'Username'],
      ['schema', schema, 'Schema name'],
    ] as const) {
      const problem = check(value, label);
      if (problem) found[key] = problem;
    }
    setErrors(found);
    if (Object.keys(found).length) return;
    setSaving(true);
    try {
      const saved = await saveZohoDbConfig({
        project: config.project,
        host: host.trim(),
        user: user.trim(),
        schema: schema.trim(),
        ...(clearPassword ? { password: '' } : password ? { password } : {}),
      });
      setPassword('');
      setClearPassword(false);
      onSaved(saved);
      notify('success', `Saved the MySQL settings of ${config.name}`, {
        description: 'The next run or debug writes them into the deployment.',
      });
    } catch (e) {
      notify('error', 'Could not save the MySQL settings', { description: errorMessage(e) });
    } finally {
      setSaving(false);
    }
  };

  return (
    <form
      onSubmit={(e) => void submit(e)}
      aria-label={`MySQL settings of ${config.name}`}
      className="flex flex-col gap-2 px-3 pt-1 pb-3"
    >
      <Field label="Host name" htmlFor={id('host')} error={errors.host}>
        <Input
          id={id('host')}
          value={host}
          onChange={(e) => setHost(e.target.value)}
          className="h-7"
        />
      </Field>
      <Field label="Username" htmlFor={id('user')} error={errors.user}>
        <Input
          id={id('user')}
          value={user}
          onChange={(e) => setUser(e.target.value)}
          className="h-7"
        />
      </Field>
      <Field
        label="Password"
        htmlFor={id('password')}
        hint={
          config.hasPassword
            ? 'A password is saved. Leave empty to keep it.'
            : 'No password saved yet.'
        }
      >
        <Input
          id={id('password')}
          type="password"
          autoComplete="new-password"
          value={password}
          disabled={clearPassword}
          onChange={(e) => setPassword(e.target.value)}
          placeholder={config.hasPassword ? '••••••••' : ''}
          className="h-7"
        />
      </Field>
      {config.hasPassword && (
        <label className="flex items-center gap-1.5 text-2xs text-fg-muted">
          <input
            type="checkbox"
            checked={clearPassword}
            onChange={(e) => setClearPassword(e.target.checked)}
          />
          Remove the saved password (log in without one)
        </label>
      )}
      <Field label="Schema name" htmlFor={id('schema')} error={errors.schema}>
        <Input
          id={id('schema')}
          value={schema}
          onChange={(e) => setSchema(e.target.value)}
          className="h-7"
        />
      </Field>
      <p className="text-2xs text-fg-subtle">
        Kept in <code>.zcode/zohoprojectconf.json</code>, like “Switch Database: To MySQL”; the
        password is stored there as plain text.
      </p>
      <Button type="submit" size="sm" variant="primary" loading={saving} className="self-end">
        Save
      </Button>
    </form>
  );
}
