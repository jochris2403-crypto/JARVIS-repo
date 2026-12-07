import type { RedisConnection, RedisTestResult } from '@jarvis/shared';
import { CircleAlert, CircleCheck, PlugZap } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ApiClientError } from '@/api/client';
import { testRedisConnection } from '@/api/homer';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Field, Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { errorMessage } from '@/lib/errors';
import { notify } from '@/lib/notify';
import { cn } from '@/lib/utils';
import { initialValues, parseRedisForm, type FormErrors, type FormValues } from './connection-form';
import { useHomerStore } from './homer-store';
import { names } from '@/lib/names';

type TestState =
  | { status: 'idle' }
  | { status: 'testing' }
  | { status: 'ok'; result: RedisTestResult }
  | { status: 'error'; message: string };

/** Create/edit dialog for a Redis connection, driven by the H.O.M.E.R. store. */
export function RedisConnectionDialog() {
  const dialog = useHomerStore((s) => s.dialog);
  const openDialog = useHomerStore((s) => s.openDialog);
  const connection = useHomerStore((s) =>
    s.dialog?.mode === 'edit'
      ? s.connections.find((c) => c.id === (s.dialog as { id: string }).id)
      : undefined,
  );
  const close = () => openDialog(null);
  return (
    <Dialog open={dialog !== null} onOpenChange={(open) => !open && close()}>
      <DialogContent className="top-[8%] max-w-xl" onInteractOutside={(e) => e.preventDefault()}>
        {dialog && (
          <RedisForm
            key={dialog.mode === 'edit' ? dialog.id : 'create'}
            connection={connection}
            onDone={close}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function RedisForm({ connection, onDone }: { connection?: RedisConnection; onDone: () => void }) {
  const editing = connection !== undefined;
  const save = useHomerStore((s) => s.save);
  const [values, setValues] = useState(() => initialValues(connection));
  const [errors, setErrors] = useState<FormErrors>({});
  const [passwordTouched, setPasswordTouched] = useState(false);
  const [test, setTest] = useState<TestState>({ status: 'idle' });
  const [saving, setSaving] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const testAbort = useRef<AbortController | null>(null);
  useEffect(() => () => testAbort.current?.abort(), []);

  const keepPassword = editing && !passwordTouched;
  const set = <K extends keyof FormValues>(key: K, value: FormValues[K]) => {
    setValues((v) => ({ ...v, [key]: value }));
    setErrors((e) => ({ ...e, [key]: undefined }));
    setSubmitError(null);
    setTest({ status: 'idle' });
  };
  const validate = () => {
    const parsed = parseRedisForm(values, keepPassword);
    setErrors(parsed.ok ? {} : parsed.errors);
    return parsed;
  };

  const runTest = async () => {
    const parsed = validate();
    if (!parsed.ok) return;
    testAbort.current?.abort();
    const controller = new AbortController();
    testAbort.current = controller;
    setTest({ status: 'testing' });
    try {
      const result = await testRedisConnection(parsed.input, connection?.id, controller.signal);
      setTest({ status: 'ok', result });
    } catch (error) {
      if (!controller.signal.aborted) setTest({ status: 'error', message: errorMessage(error) });
    }
  };

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    const parsed = validate();
    if (!parsed.ok) return;
    setSaving(true);
    try {
      const saved = await save(parsed.input, connection?.id);
      notify('success', editing ? `Saved ${saved.name}` : `Added ${saved.name}`);
      onDone();
    } catch (error) {
      if (error instanceof ApiClientError && error.code === 'CONFLICT') {
        setErrors((e) => ({ ...e, name: error.message }));
      } else setSubmitError(errorMessage(error));
      setSaving(false);
    }
  };

  const props = (field: keyof FormValues, id: string) => ({
    id,
    'aria-invalid': errors[field] ? true : undefined,
    disabled: saving,
  });

  return (
    <form
      onSubmit={(e) => void onSubmit(e)}
      noValidate
      aria-label={editing ? 'Edit Redis connection' : 'New Redis connection'}
    >
      <DialogHeader>
        <DialogTitle>{editing ? 'Edit Redis connection' : 'New Redis connection'}</DialogTitle>
        <DialogDescription>
          The password is encrypted and stored by the S.T.A.R.K. server. It is never sent back to
          the browser.
        </DialogDescription>
      </DialogHeader>
      <DialogBody className="flex max-h-[62vh] flex-col gap-4 overflow-y-auto">
        <Field label="Connection name" htmlFor="redis-name" error={errors.name}>
          <Input
            {...props('name', 'redis-name')}
            autoFocus
            value={values.name}
            onChange={(e) => set('name', e.target.value)}
            placeholder="Local cache"
            maxLength={80}
          />
        </Field>
        <div className="grid grid-cols-[1fr_7rem] gap-3">
          <Field label="Host" htmlFor="redis-host" error={errors.host}>
            <Input
              {...props('host', 'redis-host')}
              value={values.host}
              onChange={(e) => set('host', e.target.value)}
              spellCheck={false}
              autoCapitalize="none"
              className="font-mono"
            />
          </Field>
          <Field label="Port" htmlFor="redis-port" error={errors.port}>
            <Input
              {...props('port', 'redis-port')}
              value={values.port}
              onChange={(e) => set('port', e.target.value)}
              inputMode="numeric"
              className="font-mono"
            />
          </Field>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Username" htmlFor="redis-user" optional hint="ACL user; blank for default.">
            <Input
              {...props('username', 'redis-user')}
              value={values.username}
              onChange={(e) => set('username', e.target.value)}
              autoComplete="off"
              spellCheck={false}
            />
          </Field>
          <Field
            label="Password"
            htmlFor="redis-password"
            optional
            hint={
              editing && connection.hasPassword && !passwordTouched
                ? 'Leave blank to keep the saved password.'
                : undefined
            }
          >
            <Input
              {...props('password', 'redis-password')}
              type="password"
              value={values.password}
              onChange={(e) => {
                setPasswordTouched(true);
                set('password', e.target.value);
              }}
              placeholder={
                editing && connection.hasPassword && !passwordTouched ? '••••••••' : undefined
              }
              autoComplete="new-password"
            />
          </Field>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Default database" htmlFor="redis-db" error={errors.db}>
            <Input
              {...props('db', 'redis-db')}
              value={values.db}
              onChange={(e) => set('db', e.target.value)}
              inputMode="numeric"
              className="font-mono"
            />
          </Field>
          <Field label="Timeout (s)" htmlFor="redis-timeout" error={errors.timeoutSeconds}>
            <Input
              {...props('timeoutSeconds', 'redis-timeout')}
              value={values.timeoutSeconds}
              onChange={(e) => set('timeoutSeconds', e.target.value)}
              inputMode="decimal"
              className="font-mono"
            />
          </Field>
        </div>
        <div className="flex flex-col divide-y divide-border rounded-md border border-border">
          <ToggleRow
            id="redis-tls"
            label="Use TLS"
            description="Encrypt traffic between S.T.A.R.K. and Redis (rediss://)."
            checked={values.tls}
            onChange={(v) => set('tls', v)}
            disabled={saving}
          />
          <ToggleRow
            id="redis-readonly"
            label="Read-only"
            description={`${names().actor('homer')} will refuse every command and edit that writes.`}
            checked={values.readOnly}
            onChange={(v) => set('readOnly', v)}
            disabled={saving}
          />
        </div>
      </DialogBody>
      {(test.status === 'ok' || test.status === 'error' || submitError) && (
        <div className="flex flex-col gap-2 border-t border-border px-5 py-3">
          {(test.status === 'ok' || test.status === 'error') && (
            <div
              role="status"
              className={cn(
                'flex items-start gap-2.5 rounded-md px-3 py-2 text-xs',
                test.status === 'ok'
                  ? 'bg-success-muted text-success'
                  : 'bg-danger-muted text-danger',
              )}
            >
              {test.status === 'ok' ? (
                <CircleCheck className="mt-px size-3.5 shrink-0" />
              ) : (
                <CircleAlert className="mt-px size-3.5 shrink-0" />
              )}
              {test.status === 'ok' ? (
                <span>
                  Connection successful.{' '}
                  <span className="font-mono text-2xs">
                    Redis {test.result.version} · {test.result.mode} · {test.result.latencyMs} ms
                  </span>
                </span>
              ) : (
                <span>{test.message}</span>
              )}
            </div>
          )}
          {submitError && (
            <p role="alert" className="rounded-md bg-danger-muted px-3 py-2 text-xs text-danger">
              {submitError}
            </p>
          )}
        </div>
      )}
      <DialogFooter className="justify-between">
        <Button
          onClick={() => void runTest()}
          loading={test.status === 'testing'}
          disabled={saving}
        >
          {test.status !== 'testing' && <PlugZap />} Test connection
        </Button>
        <div className="flex items-center gap-2">
          <Button variant="ghost" onClick={onDone} disabled={saving}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" loading={saving}>
            {editing ? 'Save' : 'Add connection'}
          </Button>
        </div>
      </DialogFooter>
    </form>
  );
}

function ToggleRow(props: {
  id: string;
  label: string;
  description: string;
  checked: boolean;
  onChange: (value: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <div className="flex items-center justify-between gap-6 p-3">
      <div className="min-w-0">
        <Label htmlFor={props.id}>{props.label}</Label>
        <p className="text-2xs text-fg-muted">{props.description}</p>
      </div>
      <Switch
        id={props.id}
        checked={props.checked}
        onCheckedChange={props.onChange}
        disabled={props.disabled}
      />
    </div>
  );
}
