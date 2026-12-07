import type {
  ZohoAlert,
  ZohoForm,
  ZohoFormField,
  ZohoInputBox,
  ZohoQuickPick,
} from '@jarvis/shared';
import { useEffect, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useNavigate } from 'react-router';
import { fridayViewPath } from '@/app/modules';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command';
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
import { Field } from '@/components/ui/label';
import { Select } from '@/components/ui/select';
import { Spinner } from '@/components/ui/spinner';
import { notify } from '@/lib/notify';
import { useDockStore } from '../friday/layout/dock-store';
import { adoptTerminal } from '../friday/terminal/terminal-store';
import { onZohoEffect, sendZoho, syncZohoConnection } from './zoho-client';
import { useDebugKeys } from './use-debug-keys';
import { startJavaSync } from './java-sync';
import { openAbsolute, startZohoEditorBridge } from './zoho-editor';
import { useOutputStore } from './output-store';
import { useZohoStore } from './zoho-store';

/**
 * Everything Zoho Services shows outside its own view: its dialogs (forms, messages,
 * pickers, input boxes), progress, notifications, and the files and terminals it opens.
 * Mounted once, app-wide, like VS Code's notifications and quick input.
 */
export function ZohoRuntime() {
  const navigate = useNavigate();
  const connected = useZohoStore((s) => s.connected);
  useDebugKeys();

  useEffect(() => {
    void syncZohoConnection();
  }, []);

  useEffect(() => {
    if (!connected) return;
    const stopEditor = startZohoEditorBridge();
    const stopJava = startJavaSync();
    return () => {
      stopJava();
      stopEditor();
    };
  }, [connected]);

  useEffect(
    () =>
      onZohoEffect((effect) => {
        switch (effect.t) {
          case 'notify':
            notify(effect.level, 'Zoho Services', { description: effect.message });
            break;
          case 'openFile':
            if (!location.pathname.startsWith('/friday')) navigate(fridayViewPath('explorer'));
            void openAbsolute(effect.path, effect.line, effect.column);
            break;
          case 'openTerminal':
            adoptTerminal(effect.session, effect.repoId, effect.name, effect.focus);
            break;
          case 'showChannel':
            useOutputStore.getState().show({ kind: 'channel', channel: effect.channel });
            useDockStore.getState().setOutputOpen(true);
            break;
          case 'revealView':
            navigate(fridayViewPath('zoho'));
            break;
        }
      }),
    [navigate],
  );

  const forms = useZohoStore((s) => s.forms);
  const alerts = useZohoStore((s) => s.alerts);
  const quickPicks = useZohoStore((s) => s.quickPicks);
  const inputBoxes = useZohoStore((s) => s.inputBoxes);
  // One dialog at a time, the newest on top (as the extension asks in order).
  const form = forms[forms.length - 1];
  const modal = alerts.filter((a) => a.modal);
  const toasts = alerts.filter((a) => !a.modal);
  const pick = quickPicks[0];
  const box = inputBoxes[0];

  return (
    <>
      {form && <FormDialog key={form.id} form={form} />}
      {!form && modal[0] && <AlertDialog key={modal[0].id} alert={modal[0]} />}
      {pick && <QuickPickDialog key={pick.id} pick={pick} />}
      {!pick && box && <InputBoxDialog key={box.id} box={box} />}
      <ZohoCorner toasts={toasts} />
    </>
  );
}

// ── Forms (the extension's ZCFormDialog: clone, deployment, settings…) ──────

function FormDialog({ form }: { form: ZohoForm }) {
  // What you typed, with the value the extension had then: when the extension changes a
  // field itself (fills it in, resets it), its value wins.
  // An edit also hides that field's error until the extension validates again.
  const [edits, setEdits] = useState<
    Record<string, { value: string; base: string; errors: ZohoForm['errors'] }>
  >({});
  const values = Object.fromEntries(
    form.fields.map((f) => {
      const edit = edits[f.id];
      return [f.id, edit && edit.base === f.value ? edit.value : f.value];
    }),
  );
  const setValue = (field: ZohoFormField, value: string) =>
    setEdits((e) => ({ ...e, [field.id]: { value, base: field.value, errors: form.errors } }));

  const busy = form.busy !== null;
  const act = (action: string) => sendZoho({ t: 'formAction', id: form.id, action, values });
  const submit = form.actions.find((a) => a.type === 'submit');
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) sendZoho({ t: 'formDismiss', id: form.id });
      }}
    >
      <DialogContent
        className="max-w-xl"
        aria-describedby={form.description ? undefined : undefined}
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (submit && !busy) act(submit.id);
          }}
        >
          <DialogHeader>
            <DialogTitle>{form.title || 'Zoho Services'}</DialogTitle>
            {form.description && <DialogDescription>{form.description}</DialogDescription>}
          </DialogHeader>
          <DialogBody className="flex max-h-[60vh] flex-col gap-3 overflow-auto">
            {form.fields.map((field) => (
              <FormField
                key={field.id}
                field={field}
                value={values[field.id] ?? ''}
                error={edits[field.id]?.errors === form.errors ? undefined : form.errors[field.id]}
                disabled={busy || field.disabled}
                onChange={(value) => setValue(field, value)}
              />
            ))}
            {form.errors._form && (
              <p role="alert" className="text-xs text-danger">
                {form.errors._form}
              </p>
            )}
          </DialogBody>
          <DialogFooter>
            {busy && <Spinner className="mr-auto size-4" label="Working" />}
            {form.actions.map((action) => (
              <Button
                key={action.id}
                type={action.type === 'submit' ? 'submit' : 'button'}
                variant={action.type === 'submit' ? 'primary' : 'secondary'}
                size="sm"
                loading={form.busy === action.id}
                disabled={busy && form.busy !== action.id}
                onClick={action.type === 'submit' ? undefined : () => act(action.id)}
              >
                {action.label}
              </Button>
            ))}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function FormField({
  field,
  value,
  error,
  disabled,
  onChange,
}: {
  field: ZohoFormField;
  value: string;
  error: string | undefined;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  const id = `zoho-field-${field.id}`;
  if (field.type === 'label') {
    return <p className="text-xs whitespace-pre-wrap text-fg-muted">{field.label || value}</p>;
  }
  if (field.type === 'checkbox') {
    return (
      <label className="flex items-start gap-2 text-xs text-fg">
        <Checkbox
          id={id}
          checked={value === 'true'}
          disabled={disabled}
          onChange={(e) => onChange(e.target.checked ? 'true' : 'false')}
          className="mt-0.5"
        />
        <span>
          {field.label}
          {field.description && (
            <span className="block text-2xs text-fg-subtle">{field.description}</span>
          )}
          {error && <span className="block text-2xs text-danger">{error}</span>}
        </span>
      </label>
    );
  }
  return (
    <Field label={field.label} htmlFor={id} error={error} hint={field.description || undefined}>
      {field.type === 'list' ? (
        <Select
          id={id}
          value={value}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value)}
        >
          <option value="">{field.placeholder || 'Choose…'}</option>
          {field.options.map((o) => (
            <option key={o.id} value={o.id}>
              {o.label}
            </option>
          ))}
        </Select>
      ) : (
        <Input
          id={id}
          type={field.type === 'passwordfield' ? 'password' : 'text'}
          value={value}
          disabled={disabled}
          placeholder={
            field.placeholder || (field.type === 'fileexplorer' ? 'Absolute path' : undefined)
          }
          autoComplete={field.type === 'passwordfield' ? 'current-password' : 'off'}
          spellCheck={false}
          aria-invalid={error ? true : undefined}
          onChange={(e) => onChange(e.target.value)}
        />
      )}
    </Field>
  );
}

// ── Messages with buttons (showInformationMessage(…, 'Yes', 'No'), modal) ─────

function AlertDialog({ alert }: { alert: ZohoAlert }) {
  const answer = (action: string | null) => sendZoho({ t: 'alertAnswer', id: alert.id, action });
  return (
    <Dialog open onOpenChange={(open) => !open && answer(null)}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{alert.title || 'Zoho Services'}</DialogTitle>
        </DialogHeader>
        <DialogBody>
          <DialogDescription className="text-sm whitespace-pre-wrap text-fg">
            {alert.message}
          </DialogDescription>
        </DialogBody>
        <DialogFooter>
          {alert.actions.length === 0 && (
            <Button size="sm" variant="primary" onClick={() => answer(null)}>
              OK
            </Button>
          )}
          {alert.actions.map((action, i) => (
            <Button
              key={action.id}
              size="sm"
              variant={i === 0 ? 'primary' : 'secondary'}
              onClick={() => answer(action.id)}
            >
              {action.label}
            </Button>
          ))}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ── Quick pick and input box ───────────────────────────────────────────────

function QuickPickDialog({ pick }: { pick: ZohoQuickPick }) {
  const answer = (index: number | null) => sendZoho({ t: 'quickPickAnswer', id: pick.id, index });
  return (
    <Dialog open onOpenChange={(open) => !open && answer(null)}>
      <DialogContent
        className="top-[12%] max-w-xl p-0"
        showClose={false}
        aria-describedby={undefined}
      >
        <DialogTitle className="sr-only">{pick.placeholder || 'Choose'}</DialogTitle>
        <Command
          filter={(value, search) => {
            const item = pick.items[Number(value)];
            if (!item) return 0;
            const text = `${item.label} ${pick.matchOnDescription ? (item.description ?? '') : ''} ${item.detail ?? ''}`;
            return text.toLowerCase().includes(search.toLowerCase()) ? 1 : 0;
          }}
        >
          <CommandInput placeholder={pick.placeholder || 'Type to filter'} autoFocus />
          <CommandList className="max-h-[50vh]">
            <CommandEmpty>No matching items</CommandEmpty>
            {pick.items.map((item, i) => (
              <CommandItem key={i} value={String(i)} onSelect={() => answer(i)}>
                <div className="flex min-w-0 flex-col">
                  <span className="truncate">
                    {item.label}
                    {item.description && (
                      <span className="ml-2 text-xs text-fg-subtle">{item.description}</span>
                    )}
                  </span>
                  {item.detail && (
                    <span className="truncate text-2xs text-fg-subtle">{item.detail}</span>
                  )}
                </div>
              </CommandItem>
            ))}
          </CommandList>
        </Command>
      </DialogContent>
    </Dialog>
  );
}

function InputBoxDialog({ box }: { box: ZohoInputBox }) {
  const [value, setValue] = useState(box.value);
  const answer = (v: string | null) => sendZoho({ t: 'inputBoxAnswer', id: box.id, value: v });
  return (
    <Dialog open onOpenChange={(open) => !open && answer(null)}>
      <DialogContent className="top-[12%] max-w-xl" showClose={false} aria-describedby={undefined}>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            answer(value);
          }}
          className="flex flex-col gap-2 p-3"
        >
          <DialogTitle className="text-xs font-normal text-fg-muted">
            {box.prompt || 'Press Enter to confirm or Escape to cancel'}
          </DialogTitle>
          <Input
            autoFocus
            type={box.password ? 'password' : 'text'}
            value={value}
            placeholder={box.placeholder}
            spellCheck={false}
            onChange={(e) => setValue(e.target.value)}
          />
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ── Notifications with buttons and progress, bottom right ──────────────────

function ZohoCorner({ toasts }: { toasts: ZohoAlert[] }) {
  const progress = useZohoStore(
    useShallow((s) => s.progress.filter((p) => p.kind === 'notification')),
  );
  if (!toasts.length && !progress.length) return null;
  return (
    <div className="pointer-events-none fixed right-4 bottom-10 z-40 flex w-96 max-w-[calc(100%-2rem)] flex-col gap-2">
      {progress.map((p) => (
        <div
          key={p.id}
          role="status"
          className="pointer-events-auto flex items-center gap-2 rounded-md border border-border-strong bg-surface-overlay px-3 py-2 text-xs text-fg shadow-overlay"
        >
          <Spinner className="size-3.5 shrink-0" label="In progress" />
          <span className="min-w-0 flex-1 truncate" title={p.message}>
            <span className="font-medium">Zoho Services</span> · {p.message}
          </span>
        </div>
      ))}
      {toasts.map((alert) => (
        <div
          key={alert.id}
          role="alertdialog"
          aria-label={alert.title || 'Zoho Services'}
          className="pointer-events-auto flex flex-col gap-2 rounded-md border border-border-strong bg-surface-overlay px-3 py-2.5 text-xs text-fg shadow-overlay"
        >
          <p className="whitespace-pre-wrap">
            <span className="font-medium">{alert.title || 'Zoho Services'}</span>
            {alert.message && <span className="block text-fg-muted">{alert.message}</span>}
          </p>
          <div className="flex justify-end gap-1.5">
            {alert.actions.map((action, i) => (
              <Button
                key={action.id}
                size="xs"
                variant={i === 0 ? 'primary' : 'secondary'}
                onClick={() => sendZoho({ t: 'alertAnswer', id: alert.id, action: action.id })}
              >
                {action.label}
              </Button>
            ))}
            <Button
              size="xs"
              variant="ghost"
              onClick={() => sendZoho({ t: 'alertAnswer', id: alert.id, action: null })}
            >
              Dismiss
            </Button>
          </div>
        </div>
      ))}
    </div>
  );
}
