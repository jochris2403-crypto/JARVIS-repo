import {
  GLOBALS_ENVIRONMENT_ID,
  type KarenEnvironment,
  type KarenVariableInput,
} from '@jarvis/shared';
import { CircleCheck, Eye, EyeOff, Globe, Layers, Lock, Plus, Save, Trash2 } from 'lucide-react';
import { useState } from 'react';
import {
  createKarenEnvironment,
  deleteKarenEnvironment,
  updateKarenEnvironment,
} from '@/api/karen';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { Tooltip } from '@/components/ui/tooltip';
import { errorMessage } from '@/lib/errors';
import { notify } from '@/lib/notify';
import { cn } from '@/lib/utils';
import { useKarenStore } from './karen-store';
import { rowId } from './model';

interface VarRow {
  id: string;
  key: string;
  /** null = keep the stored secret. */
  value: string | null;
  secret: boolean;
  enabled: boolean;
  hasValue: boolean;
}

const rowsOf = (env: KarenEnvironment): VarRow[] =>
  env.variables.map((v) => ({
    id: v.id,
    key: v.key,
    value: v.secret ? null : v.value,
    secret: v.secret,
    enabled: v.enabled,
    hasValue: v.hasValue,
  }));

export function EnvironmentsView() {
  const environments = useKarenStore((s) => s.environments);
  const activeEnv = useKarenStore((s) => s.environmentId);
  const setEnvironment = useKarenStore((s) => s.setEnvironment);
  const loadEnvironments = useKarenStore((s) => s.loadEnvironments);
  const [selected, setSelected] = useState<string>(GLOBALS_ENVIRONMENT_ID);
  const [creating, setCreating] = useState(false);

  if (!environments) {
    return (
      <div className="flex h-full items-center justify-center gap-2 text-xs text-fg-muted">
        <Spinner /> Loading environments…
      </div>
    );
  }
  const all = [environments.globals, ...environments.environments];
  const env = all.find((e) => e.id === selected) ?? environments.globals;

  const create = async () => {
    setCreating(true);
    try {
      let n = environments.environments.length + 1;
      const names = new Set(environments.environments.map((e) => e.name.toLowerCase()));
      while (names.has(`environment ${n}`)) n++;
      const created = await createKarenEnvironment({ name: `Environment ${n}`, variables: [] });
      await loadEnvironments();
      setSelected(created.id);
    } catch (error) {
      notify('error', 'Could not create', { description: errorMessage(error) });
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="flex h-full min-h-0">
      <aside
        className="flex w-64 shrink-0 flex-col border-r border-border bg-surface"
        aria-label="Environments"
      >
        <div className="flex items-center justify-between border-b border-border px-3 py-2">
          <h2 className="text-xs font-semibold text-fg">Environments</h2>
          <Tooltip content="New environment">
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label="New environment"
              onClick={() => void create()}
              loading={creating}
            >
              <Plus />
            </Button>
          </Tooltip>
        </div>
        <ul className="flex-1 overflow-auto p-1">
          {all.map((e) => {
            const isGlobals = e.id === GLOBALS_ENVIRONMENT_ID;
            const Icon = isGlobals ? Globe : Layers;
            return (
              <li key={e.id}>
                <button
                  type="button"
                  onClick={() => setSelected(e.id)}
                  aria-current={e.id === env.id ? 'true' : undefined}
                  className={cn(
                    'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs',
                    e.id === env.id
                      ? 'bg-surface-active text-fg'
                      : 'text-fg-muted hover:bg-surface-hover hover:text-fg',
                  )}
                >
                  <Icon className="size-3.5 shrink-0" />
                  <span className="min-w-0 flex-1 truncate">{isGlobals ? 'Globals' : e.name}</span>
                  {e.id === activeEnv && (
                    <CircleCheck className="size-3.5 text-success" aria-label="Active" />
                  )}
                  <span className="text-2xs text-fg-subtle">{e.variables.length}</span>
                </button>
              </li>
            );
          })}
        </ul>
        <p className="border-t border-border p-3 text-2xs leading-relaxed text-fg-subtle">
          Use <code className="font-mono">{'{{name}}'}</code> in URLs, headers, auth and bodies. The
          active environment wins over the globals.
        </p>
      </aside>
      <EnvironmentEditor
        key={`${env.id}:${env.updatedAt}`}
        env={env}
        active={env.id === activeEnv}
        onActivate={() => setEnvironment(env.id === GLOBALS_ENVIRONMENT_ID ? null : env.id)}
        onDeleted={() => setSelected(GLOBALS_ENVIRONMENT_ID)}
      />
    </div>
  );
}

function EnvironmentEditor({
  env,
  active,
  onActivate,
  onDeleted,
}: {
  env: KarenEnvironment;
  active: boolean;
  onActivate: () => void;
  onDeleted: () => void;
}) {
  const loadEnvironments = useKarenStore((s) => s.loadEnvironments);
  const setEnvironment = useKarenStore((s) => s.setEnvironment);
  const isGlobals = env.id === GLOBALS_ENVIRONMENT_ID;
  const [name, setName] = useState(env.name);
  const [rows, setRows] = useState<VarRow[]>(() => rowsOf(env));
  const [revealed, setRevealed] = useState<Set<string>>(new Set());
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dirty = name !== env.name || JSON.stringify(rows) !== JSON.stringify(rowsOf(env));

  const edit = (id: string, patch: Partial<VarRow>) =>
    setRows((rs) => rs.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  // See KeyValueTable: the blank row's id carries over so the focus stays put.
  const [ghostId, setGhostId] = useState(rowId);
  const all = [
    ...rows,
    { id: ghostId, key: '', value: '', secret: false, enabled: true, hasValue: false },
  ];

  const save = async () => {
    const keys = rows.map((r) => r.key.trim()).filter(Boolean);
    const dup = keys.find((k, i) => keys.indexOf(k) !== i);
    if (dup) return setError(`"${dup}" is defined twice`);
    const bad = keys.find((k) => /[{}\s]/.test(k));
    if (bad) return setError(`"${bad}": names cannot contain spaces or braces`);
    setSaving(true);
    setError(null);
    try {
      const variables: KarenVariableInput[] = rows
        .filter((r) => r.key.trim())
        .map((r) => ({
          id: r.id,
          key: r.key.trim(),
          value: r.value,
          secret: r.secret,
          enabled: r.enabled,
        }));
      await updateKarenEnvironment(env.id, {
        name: isGlobals ? 'Globals' : name.trim() || env.name,
        variables,
      });
      await loadEnvironments();
      notify('success', `Saved ${isGlobals ? 'globals' : name}`);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="flex min-w-0 flex-1 flex-col" aria-label={isGlobals ? 'Globals' : env.name}>
      <header className="flex items-center gap-2 border-b border-border px-4 py-2.5">
        {isGlobals ? (
          <h2 className="flex items-center gap-2 text-sm font-semibold text-fg">
            <Globe className="size-4" /> Globals
            <span className="text-2xs font-normal text-fg-muted">
              available in every environment
            </span>
          </h2>
        ) : (
          <Input
            aria-label="Environment name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="h-8 max-w-xs font-medium"
            maxLength={120}
          />
        )}
        <div className="flex-1" />
        {!isGlobals &&
          (active ? (
            <Badge tone="success">Active</Badge>
          ) : (
            <Button size="sm" onClick={onActivate}>
              <CircleCheck /> Use this environment
            </Button>
          ))}
        {!isGlobals && (
          <Button
            size="sm"
            variant="ghost"
            className="hover:text-danger"
            onClick={() => setDeleting(true)}
          >
            <Trash2 /> Delete
          </Button>
        )}
        <Button
          size="sm"
          variant="primary"
          onClick={() => void save()}
          disabled={!dirty}
          loading={saving}
        >
          <Save /> Save
        </Button>
      </header>
      {error && (
        <p
          role="alert"
          className="border-b border-danger/40 bg-danger-muted px-4 py-1.5 text-xs text-danger"
        >
          {error}
        </p>
      )}
      <div className="min-h-0 flex-1 overflow-auto">
        <table className="w-full table-fixed text-xs" aria-label="Variables">
          <thead className="text-left text-2xs text-fg-subtle uppercase">
            <tr>
              <th className="w-8 border-b border-border" aria-label="Enabled" />
              <th className="w-[30%] border-b border-border px-2 py-1 font-medium">Variable</th>
              <th className="border-b border-border px-2 py-1 font-medium">Value</th>
              <th className="w-20 border-b border-border px-2 py-1 text-center font-medium">
                Secret
              </th>
              <th className="w-8 border-b border-border" aria-label="Remove" />
            </tr>
          </thead>
          <tbody>
            {all.map((row) => {
              const ghost = row.id === ghostId;
              const commit = (patch: Partial<VarRow>) => {
                if (ghost) {
                  setRows((rs) => [...rs, { ...row, ...patch }]);
                  setGhostId(rowId());
                } else edit(row.id, patch);
              };
              const show = !row.secret || revealed.has(row.id);
              return (
                <tr key={row.id} className={cn('group', !row.enabled && !ghost && 'opacity-55')}>
                  <td className="border-b border-border pl-2">
                    {!ghost && (
                      <Checkbox
                        checked={row.enabled}
                        onChange={(e) => edit(row.id, { enabled: e.target.checked })}
                        aria-label={`Enable ${row.key}`}
                      />
                    )}
                  </td>
                  <td className="border-b border-l border-border p-0">
                    <input
                      aria-label="Variable name"
                      value={row.key}
                      onChange={(e) => commit({ key: e.target.value })}
                      placeholder="baseUrl"
                      spellCheck={false}
                      className="h-7 w-full bg-transparent px-2 font-mono outline-none placeholder:text-fg-subtle focus:bg-surface-hover/40"
                    />
                  </td>
                  <td className="border-b border-l border-border p-0">
                    <div className="flex items-center">
                      <input
                        aria-label={`Value of ${row.key || 'new variable'}`}
                        type={show ? 'text' : 'password'}
                        value={row.value ?? ''}
                        onChange={(e) => commit({ value: e.target.value })}
                        placeholder={
                          row.value === null && row.hasValue
                            ? '•••••••• (saved — type to replace)'
                            : ghost
                              ? 'https://api.example.com'
                              : ''
                        }
                        spellCheck={false}
                        autoComplete="off"
                        className="h-7 min-w-0 flex-1 bg-transparent px-2 font-mono outline-none placeholder:text-fg-subtle focus:bg-surface-hover/40"
                      />
                      {row.secret && row.value !== null && (
                        <button
                          type="button"
                          aria-label={show ? 'Hide value' : 'Show value'}
                          onClick={() =>
                            setRevealed((s) => {
                              const n = new Set(s);
                              if (n.has(row.id)) n.delete(row.id);
                              else n.add(row.id);
                              return n;
                            })
                          }
                          className="px-1.5 text-fg-subtle hover:text-fg"
                        >
                          {show ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
                        </button>
                      )}
                    </div>
                  </td>
                  <td className="border-b border-l border-border text-center">
                    {!ghost && (
                      <Tooltip
                        content={
                          row.secret
                            ? 'Secret: encrypted on the server, hidden here (Copy as cURL includes it)'
                            : 'Make secret'
                        }
                      >
                        <button
                          type="button"
                          aria-pressed={row.secret}
                          aria-label={`Secret ${row.key}`}
                          onClick={() =>
                            // A kept secret (null) stays kept: the server stores it as plain text on save.
                            edit(row.id, { secret: !row.secret })
                          }
                          className={cn(
                            'rounded p-1',
                            row.secret ? 'text-warning' : 'text-fg-subtle hover:text-fg',
                          )}
                        >
                          <Lock className="size-3.5" />
                        </button>
                      </Tooltip>
                    )}
                  </td>
                  <td className="border-b border-border text-center">
                    {!ghost && (
                      <button
                        type="button"
                        aria-label={`Remove ${row.key}`}
                        onClick={() => setRows((rs) => rs.filter((r) => r.id !== row.id))}
                        className="rounded p-1 text-fg-subtle opacity-0 group-hover:opacity-100 hover:text-danger focus-visible:opacity-100"
                      >
                        <Trash2 className="size-3.5" />
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {rows.length === 0 && (
          <EmptyState
            size="sm"
            icon={Layers}
            title="No variables yet"
            description="Type a name and value in the row above. Mark tokens and passwords as secret: they are encrypted on the server and hidden here; only Copy as cURL includes their values."
          />
        )}
      </div>
      <ConfirmDialog
        open={deleting}
        onOpenChange={setDeleting}
        title={`Delete ${env.name}?`}
        description="The environment and its variables, secrets included, are deleted."
        confirmLabel="Delete environment"
        destructive
        onConfirm={async () => {
          try {
            await deleteKarenEnvironment(env.id);
            if (active) setEnvironment(null);
            await loadEnvironments();
            onDeleted();
          } catch (err) {
            notify('error', 'Could not delete', { description: errorMessage(err) });
          }
        }}
      />
    </section>
  );
}
