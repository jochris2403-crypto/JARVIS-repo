import { useState, type FormEvent, type ReactNode } from 'react';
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
import { Field } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { errorMessage } from '@/lib/errors';

export interface FormField {
  name: string;
  label: string;
  initial?: string;
  multiline?: boolean;
  placeholder?: string;
  hint?: ReactNode;
  optional?: boolean;
  /** Returns an error message, or null when the value is fine. */
  validate?: (value: string) => string | null;
}

export interface FormDialogSpec {
  title: string;
  description?: ReactNode;
  fields: FormField[];
  submitLabel: string;
  onSubmit: (values: Record<string, string>) => Promise<unknown>;
}

/** A small form in a dialog, for the Keys view's add/edit actions. */
export function FormDialog({
  spec,
  onClose,
}: {
  spec: FormDialogSpec | null;
  onClose: () => void;
}) {
  return (
    <Dialog open={spec !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="top-[12%] max-w-lg" onInteractOutside={(e) => e.preventDefault()}>
        {spec && <FormBody key={spec.title} spec={spec} onClose={onClose} />}
      </DialogContent>
    </Dialog>
  );
}

function FormBody({ spec, onClose }: { spec: FormDialogSpec; onClose: () => void }) {
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(spec.fields.map((f) => [f.name, f.initial ?? ''])),
  );
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const next: Record<string, string> = {};
    for (const f of spec.fields) {
      const v = values[f.name] ?? '';
      const problem = f.validate?.(v) ?? (!f.optional && v === '' ? 'Required' : null);
      if (problem) next[f.name] = problem;
    }
    setErrors(next);
    if (Object.keys(next).length > 0) return;
    setBusy(true);
    setError(null);
    try {
      await spec.onSubmit(values);
      onClose();
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };

  return (
    <form onSubmit={(e) => void submit(e)} noValidate aria-label={spec.title}>
      <DialogHeader>
        <DialogTitle>{spec.title}</DialogTitle>
        {spec.description && <DialogDescription>{spec.description}</DialogDescription>}
      </DialogHeader>
      <DialogBody className="flex max-h-[60vh] flex-col gap-3.5 overflow-y-auto">
        {spec.fields.map((f, i) => {
          const id = `form-${f.name}`;
          const common = {
            id,
            autoFocus: i === 0,
            value: values[f.name] ?? '',
            placeholder: f.placeholder,
            disabled: busy,
            spellCheck: false,
            'aria-invalid': errors[f.name] ? true : undefined,
            className: 'font-mono',
          };
          const change = (v: string) => {
            setValues((s) => ({ ...s, [f.name]: v }));
            setErrors((e) => ({ ...e, [f.name]: '' }));
          };
          return (
            <Field
              key={f.name}
              label={f.label}
              htmlFor={id}
              error={errors[f.name] || undefined}
              hint={f.hint}
              optional={f.optional}
            >
              {f.multiline ? (
                <Textarea
                  {...common}
                  rows={6}
                  className="font-mono text-xs"
                  onChange={(e) => change(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                      e.preventDefault();
                      e.currentTarget.form?.requestSubmit();
                    }
                  }}
                />
              ) : (
                <Input {...common} onChange={(e) => change(e.target.value)} />
              )}
            </Field>
          );
        })}
        {error && (
          <p role="alert" className="rounded-md bg-danger-muted px-3 py-2 text-xs text-danger">
            {error}
          </p>
        )}
      </DialogBody>
      <DialogFooter>
        <Button variant="ghost" onClick={onClose} disabled={busy}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" loading={busy}>
          {spec.submitLabel}
        </Button>
      </DialogFooter>
    </form>
  );
}
