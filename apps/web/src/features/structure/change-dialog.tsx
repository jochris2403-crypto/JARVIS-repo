import type { StructureApplyResult, StructureChangeInput, StructurePreview } from '@jarvis/shared';
import {
  ArrowLeft,
  Check,
  CircleAlert,
  Copy,
  Info,
  Lock,
  ShieldAlert,
  TriangleAlert,
} from 'lucide-react';
import { Fragment, useEffect, useState, type ReactNode } from 'react';
import { applyStructureChange, previewStructureChange } from '@/api/structure';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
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
import { Spinner } from '@/components/ui/spinner';
import { errorCode, errorMessage } from '@/lib/errors';
import { notify } from '@/lib/notify';
import { cn } from '@/lib/utils';
import { selectActiveProfile, useConnectionStore } from '@/stores/connection-store';

const RISK = {
  safe: { label: 'Safe', tone: 'success', icon: Info },
  caution: { label: 'Caution', tone: 'warning', icon: TriangleAlert },
  destructive: { label: 'Destructive', tone: 'danger', icon: ShieldAlert },
} as const;

/** Server preview of the current change, debounced; stale requests are aborted. */
function useStructurePreview(change: StructureChangeInput | null, revision: number) {
  const connectionId = useConnectionStore((s) => s.activeId);
  const database = useConnectionStore((s) => s.activeDatabase);
  const json = change ? JSON.stringify(change) : null;
  // `revision` asks for a fresh preview of the same change (after a CONFLICT).
  const key = json && connectionId && database ? `${revision}:${json}` : null;
  const [state, setState] = useState<{
    key: string;
    preview: StructurePreview | null;
    error: string | null;
  } | null>(null);

  useEffect(() => {
    if (!key || !connectionId || !database) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      previewStructureChange(
        connectionId,
        database,
        JSON.parse(json!) as StructureChangeInput,
        controller.signal,
      )
        .then((preview) => setState({ key, preview, error: null }))
        .catch((error: unknown) => {
          if (!controller.signal.aborted)
            setState({ key, preview: null, error: errorMessage(error) });
        });
    }, 250);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
    // `json` is part of `key`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, connectionId, database]);

  const current = state && state.key === key ? state : null;
  return {
    preview: current?.preview ?? null,
    error: current?.error ?? null,
    loading: key !== null && current === null,
  };
}

const DDL_TOKEN =
  /(`(?:[^`]|``)*`)|('(?:[^'\\]|\\.|'')*')|\b(CREATE|TABLE|ALTER|ADD|DROP|MODIFY|CHANGE|RENAME|COLUMN|TO|INDEX|UNIQUE|FULLTEXT|PRIMARY|FOREIGN|KEY|CONSTRAINT|REFERENCES|ON|DELETE|UPDATE|CASCADE|RESTRICT|SET|NO|ACTION|NOT|NULL|DEFAULT|AUTO_INCREMENT|COMMENT|AFTER|FIRST|CHECK|ENGINE|COLLATE|CHARACTER|CHARSET|UNSIGNED|ZEROFILL|INVISIBLE)\b/g;

/** Minimal colouring of generated DDL. Purely presentational. */
export function DdlText({ sql }: { sql: string }) {
  const out: ReactNode[] = [];
  let last = 0;
  for (const match of sql.matchAll(DDL_TOKEN)) {
    const [text, identifier, string] = match;
    if (match.index > last) out.push(sql.slice(last, match.index));
    out.push(
      <span
        key={match.index}
        className={identifier ? 'text-fg' : string ? 'text-success' : 'text-accent'}
      >
        {text}
      </span>,
    );
    last = match.index + text.length;
  }
  if (last < sql.length) out.push(sql.slice(last));
  return out.map((node, i) => <Fragment key={i}>{node}</Fragment>);
}

export function SqlBlock({ statements, className }: { statements: string[]; className?: string }) {
  const [copied, setCopied] = useState(false);
  const text = statements.map((s) => `${s};`).join('\n\n');
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      notify('error', 'Could not copy to the clipboard');
    }
  };
  return (
    <div className={cn('relative rounded-md border border-border bg-bg', className)}>
      <Button
        size="icon-xs"
        variant="ghost"
        className="absolute top-1 right-1"
        aria-label="Copy SQL"
        title="Copy SQL"
        onClick={() => void copy()}
      >
        {copied ? <Check /> : <Copy />}
      </Button>
      <pre
        aria-label="Generated SQL"
        className="max-h-56 overflow-auto px-3 py-2 pr-8 font-mono text-xs leading-relaxed whitespace-pre-wrap text-fg-muted"
      >
        {statements.map((s, i) => (
          <Fragment key={i}>
            {i > 0 && '\n\n'}
            <DdlText sql={s} />;
          </Fragment>
        ))}
      </pre>
    </div>
  );
}

export function Explanations({ preview }: { preview: StructurePreview }) {
  const risk = RISK[preview.risk];
  const Icon = risk.icon;
  return (
    <div
      className={cn(
        'rounded-md border px-3 py-2 text-xs',
        preview.risk === 'destructive'
          ? 'border-danger/40 bg-danger-muted'
          : preview.risk === 'caution'
            ? 'border-warning/40 bg-warning-muted'
            : 'border-border bg-surface',
      )}
    >
      <div className="mb-1 flex items-center gap-1.5">
        <Icon
          className={cn(
            'size-3.5',
            preview.risk === 'destructive'
              ? 'text-danger'
              : preview.risk === 'caution'
                ? 'text-warning'
                : 'text-success',
          )}
        />
        <span className="font-medium text-fg">What this does</span>
        <Badge tone={risk.tone} className="ml-auto" data-testid="risk">
          {risk.label}
        </Badge>
      </div>
      <ul aria-label="Consequences" className="list-disc space-y-0.5 pl-5 text-fg-muted">
        {preview.explanations.map((text, i) => (
          <li key={i}>{text}</li>
        ))}
      </ul>
    </div>
  );
}

interface ChangeDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: ReactNode;
  /** The change the form describes; null while the form is incomplete. */
  change: StructureChangeInput | null;
  /** Why the form is incomplete, shown instead of a preview. */
  formError?: string | null;
  /** Label of the final button, e.g. "Drop column". */
  applyLabel: string;
  /** Text the user must type to confirm (the table name, for dropping a table). */
  confirmText?: string;
  /** Skip the form step: the dialog opens on the review (for drops). */
  reviewOnly?: boolean;
  className?: string;
  /** Runs after a successful apply, once the dialog is closed (e.g. navigate). */
  onApplied?: (result: StructureApplyResult) => void;
  children?: ReactNode;
}

/**
 * Every structural change goes through this dialog: the form (children) with a live,
 * server-generated SQL preview, then a review step that explains the consequences
 * and asks for explicit confirmation, and only then the apply request.
 */
export function ChangeDialog({
  open,
  onOpenChange,
  title,
  description,
  change,
  formError,
  applyLabel,
  confirmText,
  reviewOnly = false,
  className,
  onApplied,
  children,
}: ChangeDialogProps) {
  const connectionId = useConnectionStore((s) => s.activeId);
  const database = useConnectionStore((s) => s.activeDatabase);
  const readOnly = useConnectionStore(selectActiveProfile)?.readOnly ?? false;
  const refreshSchema = useConnectionStore((s) => s.refreshSchema);
  const [step, setStep] = useState<'edit' | 'review'>(reviewOnly ? 'review' : 'edit');
  const [acknowledged, setAcknowledged] = useState(false);
  const [typed, setTyped] = useState('');
  const [applying, setApplying] = useState(false);
  const [applyError, setApplyError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const { preview, error, loading } = useStructurePreview(open ? change : null, revision);

  // A new change (edited form) needs a new review.
  const changeKey = JSON.stringify(change);
  const [reviewedKey, setReviewedKey] = useState(changeKey);
  if (reviewedKey !== changeKey) {
    setReviewedKey(changeKey);
    setAcknowledged(false);
    setApplyError(null);
    if (!reviewOnly) setStep('edit');
  }

  const needsAck = preview !== null && preview.risk !== 'safe';
  const typedOk = !confirmText || typed === confirmText;
  const canApply =
    step === 'review' &&
    preview !== null &&
    !loading &&
    !readOnly &&
    (!needsAck || acknowledged) &&
    typedOk &&
    !applying;

  const apply = async () => {
    if (!preview || !change || !connectionId || !database) return;
    setApplying(true);
    setApplyError(null);
    try {
      const result = await applyStructureChange(connectionId, database, {
        change,
        confirm: true,
        expectedStatements: preview.statements,
      });
      notify('success', `${applyLabel}: done`, {
        description:
          result.warningCount > 0
            ? `MySQL reported ${result.warningCount} warning${result.warningCount === 1 ? '' : 's'}.`
            : undefined,
      });
      setApplying(false);
      // Close first, so remounting on the new schema cannot swallow this dialog's state.
      onOpenChange(false);
      onApplied?.(result);
      void refreshSchema();
    } catch (err) {
      setApplying(false);
      setApplyError(errorMessage(err));
      if (errorCode(err) === 'CONFLICT') {
        // The table changed since the preview: show the new SQL and ask again.
        setRevision((n) => n + 1);
        setAcknowledged(false);
        setTyped('');
      }
      // A failed statement may still have changed something; the server forgot its cache too.
      void refreshSchema();
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !applying && onOpenChange(next)}>
      <DialogContent
        className={cn('top-[8%] flex max-h-[84vh] max-w-xl flex-col', className)}
        {...(description ? {} : { 'aria-describedby': undefined })}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {description && <DialogDescription>{description}</DialogDescription>}
        </DialogHeader>
        <DialogBody className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto">
          {readOnly && (
            <p className="flex items-center gap-1.5 rounded-md bg-warning-muted px-2.5 py-1.5 text-xs text-warning">
              <Lock className="size-3.5" /> This connection is read-only: you can preview the SQL,
              but not apply it.
            </p>
          )}
          {step === 'edit' && children}

          {formError ? (
            <p className="text-xs text-fg-muted" role="status">
              {formError}
            </p>
          ) : error ? (
            <p
              role="alert"
              className="flex items-start gap-1.5 rounded-md bg-danger-muted px-2.5 py-1.5 text-xs text-danger"
            >
              <CircleAlert className="mt-px size-3.5 shrink-0" /> {error}
            </p>
          ) : preview ? (
            <div className={cn('flex flex-col gap-2', loading && 'opacity-60')}>
              {step === 'review' && <Explanations preview={preview} />}
              <SqlBlock statements={preview.statements} />
            </div>
          ) : (
            loading && (
              <p role="status" className="flex items-center gap-2 text-xs text-fg-muted">
                <Spinner className="size-3" /> Generating SQL…
              </p>
            )
          )}

          {step === 'review' && preview && !formError && !error && (
            <div className="flex flex-col gap-2">
              {needsAck && (
                <label className="flex items-start gap-2 text-xs text-fg">
                  <Checkbox
                    className="mt-0.5"
                    checked={acknowledged}
                    onChange={(e) => setAcknowledged(e.target.checked)}
                  />
                  I have read what this does and want to apply it.
                </label>
              )}
              {confirmText && (
                <label className="flex flex-col gap-1 text-xs text-fg">
                  <span>
                    Type <span className="font-mono font-semibold">{confirmText}</span> to confirm
                  </span>
                  <Input
                    aria-label="Type the name to confirm"
                    autoComplete="off"
                    value={typed}
                    onChange={(e) => setTyped(e.target.value)}
                    className="h-7 font-mono text-xs"
                  />
                </label>
              )}
            </div>
          )}
          {applyError && (
            <p
              role="alert"
              className="flex items-start gap-1.5 rounded-md bg-danger-muted px-2.5 py-1.5 text-xs text-danger"
            >
              <CircleAlert className="mt-px size-3.5 shrink-0" />
              <span>
                <span className="font-medium">MySQL did not apply the change.</span> {applyError}
              </span>
            </p>
          )}
        </DialogBody>
        <DialogFooter>
          {step === 'review' && !reviewOnly && (
            <Button
              variant="ghost"
              className="mr-auto"
              onClick={() => setStep('edit')}
              disabled={applying}
            >
              <ArrowLeft /> Back
            </Button>
          )}
          <Button onClick={() => onOpenChange(false)} disabled={applying}>
            Cancel
          </Button>
          {step === 'edit' ? (
            <Button
              variant="primary"
              disabled={!preview || loading || !!formError || !!error}
              onClick={() => setStep('review')}
            >
              Review change
            </Button>
          ) : (
            <Button
              variant={preview?.risk === 'destructive' ? 'danger' : 'primary'}
              disabled={!canApply}
              loading={applying}
              onClick={() => void apply()}
            >
              {applyLabel}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
