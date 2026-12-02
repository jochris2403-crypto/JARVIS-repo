import { useState, type ReactNode } from 'react';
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

export interface PromptField {
  id: string;
  label: string;
  placeholder?: string;
  initial?: string;
  optional?: boolean;
  multiline?: boolean;
  mono?: boolean;
  hint?: string;
}

/** A small form dialog: one or more text fields and a confirm button. */
export function PromptDialog({
  open,
  onOpenChange,
  title,
  description,
  fields,
  confirmLabel,
  onSubmit,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: ReactNode;
  fields: PromptField[];
  confirmLabel: string;
  onSubmit: (values: Record<string, string>) => Promise<unknown> | void;
  children?: ReactNode;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="top-[14%] max-w-md">
        {open && (
          <PromptForm
            title={title}
            description={description}
            fields={fields}
            confirmLabel={confirmLabel}
            onSubmit={onSubmit}
            onClose={() => onOpenChange(false)}
          >
            {children}
          </PromptForm>
        )}
      </DialogContent>
    </Dialog>
  );
}

function PromptForm({
  title,
  description,
  fields,
  confirmLabel,
  onSubmit,
  onClose,
  children,
}: {
  title: string;
  description?: ReactNode;
  fields: PromptField[];
  confirmLabel: string;
  onSubmit: (values: Record<string, string>) => Promise<unknown> | void;
  onClose: () => void;
  children?: ReactNode;
}) {
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(fields.map((f) => [f.id, f.initial ?? ''])),
  );
  const [busy, setBusy] = useState(false);
  const ready = fields.every((f) => f.optional || values[f.id]?.trim());
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (!ready) return;
        setBusy(true);
        void Promise.resolve(onSubmit(values))
          .then(onClose)
          .finally(() => setBusy(false));
      }}
    >
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        {description && <DialogDescription>{description}</DialogDescription>}
      </DialogHeader>
      <DialogBody className="flex flex-col gap-3">
        {fields.map((f, i) => (
          <Field
            key={f.id}
            label={f.label}
            htmlFor={`prompt-${f.id}`}
            optional={f.optional}
            hint={f.hint}
          >
            {f.multiline ? (
              <Textarea
                id={`prompt-${f.id}`}
                value={values[f.id]}
                placeholder={f.placeholder}
                onChange={(e) => setValues({ ...values, [f.id]: e.target.value })}
                rows={3}
                className="text-xs"
              />
            ) : (
              <Input
                id={`prompt-${f.id}`}
                autoFocus={i === 0}
                value={values[f.id]}
                placeholder={f.placeholder}
                onChange={(e) => setValues({ ...values, [f.id]: e.target.value })}
                spellCheck={false}
                autoComplete="off"
                className={f.mono ? 'font-mono' : undefined}
              />
            )}
          </Field>
        ))}
        {children}
      </DialogBody>
      <DialogFooter>
        <Button type="button" variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" loading={busy} disabled={!ready || busy}>
          {confirmLabel}
        </Button>
      </DialogFooter>
    </form>
  );
}
