import {
  getEngine,
  isPgManageOperation,
  type AnyManageOperation,
  type ManageApplyResult,
  type ManagePreview,
} from '@jarvis/shared';
import { ArrowLeft, CircleAlert, Info, ShieldAlert, TriangleAlert } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { applyChange, previewChange } from '@/api/manage';
import { Badge } from '@/components/ui/badge';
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
import { Spinner } from '@/components/ui/spinner';
import { notify } from '@/lib/notify';
import { cn } from '@/lib/utils';
import { activeEngine, useActiveEngine } from '@/hooks/use-module-nav';
import { useConnectionStore } from '@/stores/connection-store';
import { describeError } from './describe-error';
import { pgDoneMessage } from './postgres/pg-done-message';

/** Brings the client up to date after a change: database (keyspace) list or schema. */
async function refreshAfter(
  operation: AnyManageOperation,
  result: ManageApplyResult,
): Promise<void> {
  const store = useConnectionStore.getState();
  if (operation.action === 'renameSchema') {
    // Follow the active schema to its new name instead of falling back to none.
    const wasActive = store.activeDatabase === operation.name;
    await store.reloadDatabases();
    if (wasActive) await useConnectionStore.getState().selectDatabase(result.database);
    return;
  }
  if (operation.action === 'createSchema') await store.reloadDatabases();
  else if (operation.action === 'dropSchema')
    await store.reloadDatabases({ dropped: result.database });
  else if (
    operation.action === 'createDatabase' ||
    operation.action === 'createKeyspace' ||
    operation.action === 'alterKeyspace'
  )
    await store.reloadDatabases();
  else if (operation.action === 'dropDatabase' || operation.action === 'dropKeyspace')
    await store.reloadDatabases({ dropped: result.database });
  else if (store.activeDatabase === result.database) await store.refreshSchema();
}

function doneMessage(operation: AnyManageOperation, result: ManageApplyResult): string {
  const name = result.name;
  if (isPgManageOperation(operation)) return pgDoneMessage(operation, name);
  switch (operation.action) {
    case 'createDatabase':
      return `Created database ${name}`;
    case 'dropDatabase':
      return `Dropped database ${name}`;
    case 'truncateTable':
      return `Emptied table ${name}`;
    case 'copyTable':
      return `Created table ${name}`;
    case 'createView':
      return `Saved view ${name}`;
    case 'renameView':
      return `Renamed view to ${name}`;
    case 'dropView':
      return `Dropped view ${name}`;
    case 'createRoutine':
      return `Created ${operation.kind} ${name}`;
    case 'dropRoutine':
      return `Dropped ${operation.kind} ${name}`;
    case 'createTrigger':
      return `Created trigger ${name}`;
    case 'dropTrigger':
      return `Dropped trigger ${name}`;
    case 'createKeyspace':
      return `Created keyspace ${name}`;
    case 'alterKeyspace':
      return `Changed keyspace ${name}`;
    case 'dropKeyspace':
      return `Dropped keyspace ${name}`;
    case 'createCqlTable':
      return `Created table ${name}`;
    case 'addCqlColumns':
      return `Added ${operation.columns.length === 1 ? 'a column' : 'columns'} to ${name}`;
    case 'dropCqlColumns':
      return `Dropped ${operation.columns.length === 1 ? 'a column' : 'columns'} from ${name}`;
    case 'renameCqlColumn':
      return `Renamed ${operation.column} to ${operation.newName}`;
    case 'alterCqlTableOptions':
      return `Changed the options of ${name}`;
    case 'dropCqlTable':
      return `Dropped table ${name}`;
    case 'truncateCqlTable':
      return `Emptied table ${name}`;
    case 'createIndex':
      return `Created index ${name}`;
    case 'dropIndex':
      return `Dropped index ${name}`;
    case 'createMaterializedView':
      return `Created materialized view ${name}`;
    case 'dropMaterializedView':
      return `Dropped materialized view ${name}`;
    case 'createType':
      return `Created type ${name}`;
    case 'alterType':
      return `Changed type ${name}`;
    case 'dropType':
      return `Dropped type ${name}`;
    case 'dropFunction':
      return `Dropped function ${name}`;
    case 'dropAggregate':
      return `Dropped aggregate ${name}`;
  }
}

const RISK: Record<
  ManagePreview['risk'],
  { label: string; tone: 'success' | 'warning' | 'danger' }
> = {
  safe: { label: 'Safe', tone: 'success' },
  caution: { label: 'Review', tone: 'warning' },
  destructive: { label: 'Destructive', tone: 'danger' },
};

interface ChangeDialogProps {
  onClose: () => void;
  title: string;
  description?: ReactNode;
  /** Form fields. Without them the dialog opens straight on the review step. */
  children?: ReactNode;
  /** The request the form describes, or null while it is incomplete. */
  operation: AnyManageOperation | null;
  /** Called after the change was applied and the client refreshed. */
  onApplied?: (result: ManageApplyResult) => void;
  className?: string;
}

type Step =
  | { kind: 'edit'; error: string | null; loading: boolean }
  | { kind: 'review'; preview: ManagePreview; operation: AnyManageOperation; error: string | null };

/**
 * Every change in Schematics and the database manager goes through here: the form (if any), then
 * the server's preview — the exact statements, risk and consequences — and only
 * then an explicit Apply (with the object's name typed for the worst ones).
 */
export function ChangeDialog({
  onClose,
  title,
  description,
  children,
  operation,
  onApplied,
  className,
}: ChangeDialogProps) {
  const connectionId = useConnectionStore((s) => s.activeId);
  /** SQL or CQL: what the statements are written in. */
  const language = getEngine(useActiveEngine()).language;
  const hasForm = children !== undefined;
  const [step, setStep] = useState<Step>({ kind: 'edit', error: null, loading: !hasForm });
  const [typed, setTyped] = useState('');
  const [applying, setApplying] = useState(false);

  const review = async (op: AnyManageOperation) => {
    if (!connectionId) return;
    setStep({ kind: 'edit', error: null, loading: true });
    try {
      const preview = await previewChange(connectionId, op);
      setTyped('');
      setStep({ kind: 'review', preview, operation: op, error: null });
    } catch (error) {
      setStep({ kind: 'edit', error: describeError(error), loading: false });
    }
  };

  // Actions without a form (drop, truncate) are previewed as soon as they open.
  const autoOperation = hasForm ? null : operation;
  useEffect(() => {
    if (!autoOperation || !connectionId) return;
    const controller = new AbortController();
    previewChange(connectionId, autoOperation, controller.signal).then(
      (preview) => setStep({ kind: 'review', preview, operation: autoOperation, error: null }),
      (error: unknown) => {
        if (!controller.signal.aborted)
          setStep({ kind: 'edit', error: describeError(error), loading: false });
      },
    );
    return () => controller.abort();
    // Only on open: the operation of a form-less dialog never changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const apply = async () => {
    if (!connectionId || step.kind !== 'review') return;
    setApplying(true);
    try {
      const result = await applyChange(connectionId, {
        operation: step.operation,
        confirm: true,
        confirmText: step.preview.typedConfirmation === null ? undefined : typed,
        // PostgreSQL refuses (instead of running different SQL) if the database changed meanwhile.
        ...(isPgManageOperation(step.operation)
          ? { expectedStatements: step.preview.statements }
          : {}),
      });
      await refreshAfter(step.operation, result);
      notify('success', doneMessage(step.operation, result), {
        description:
          result.warningCount > 0
            ? `${getEngine(activeEngine()).label} reported ${result.warningCount} warning${result.warningCount === 1 ? '' : 's'}.`
            : undefined,
      });
      onApplied?.(result);
      onClose();
    } catch (error) {
      setStep({ ...step, error: describeError(error) });
    } finally {
      setApplying(false);
    }
  };

  const preview = step.kind === 'review' ? step.preview : null;
  const destructive = preview?.risk === 'destructive';
  const typedOk = preview?.typedConfirmation == null || typed === preview.typedConfirmation;

  return (
    <Dialog open onOpenChange={(open) => !open && !applying && onClose()}>
      <DialogContent className={cn('top-[8%] max-w-2xl', className)}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {description && <DialogDescription>{description}</DialogDescription>}
        </DialogHeader>

        {step.kind === 'edit' ? (
          <>
            <DialogBody className="flex max-h-[65vh] flex-col gap-3.5 overflow-y-auto">
              {children}
              {step.loading && !hasForm && (
                <div role="status" className="flex items-center gap-2 text-xs text-fg-muted">
                  <Spinner className="size-3.5" label="Preparing" /> Preparing the change…
                </div>
              )}
              {step.error && <ErrorBox message={step.error} />}
            </DialogBody>
            <DialogFooter>
              <Button onClick={onClose}>Cancel</Button>
              {hasForm && (
                <Button
                  variant="primary"
                  disabled={operation === null}
                  loading={step.loading}
                  onClick={() => operation && void review(operation)}
                >
                  Review {language}
                </Button>
              )}
            </DialogFooter>
          </>
        ) : (
          <>
            <DialogBody className="flex max-h-[65vh] flex-col gap-3 overflow-y-auto">
              <div className="flex items-start gap-2">
                <Badge tone={RISK[step.preview.risk].tone}>{RISK[step.preview.risk].label}</Badge>
                <p className="text-sm text-fg">{step.preview.summary}</p>
              </div>
              {step.preview.consequences.length > 0 && (
                <ul
                  aria-label="Consequences"
                  className={cn(
                    'flex flex-col gap-1.5 rounded-md border px-3 py-2 text-xs',
                    destructive
                      ? 'border-danger/40 bg-danger-muted text-fg'
                      : 'border-border bg-surface text-fg-muted',
                  )}
                >
                  {step.preview.consequences.map((c) => (
                    <li key={c} className="flex gap-2">
                      {destructive ? (
                        <TriangleAlert className="mt-px size-3.5 shrink-0 text-danger" />
                      ) : (
                        <Info className="mt-px size-3.5 shrink-0 text-fg-subtle" />
                      )}
                      <span>{c}</span>
                    </li>
                  ))}
                </ul>
              )}
              <div>
                <p className="mb-1 text-2xs tracking-wide text-fg-subtle uppercase">
                  {language} to run
                </p>
                <pre
                  aria-label={`${language} to run`}
                  className="max-h-64 overflow-auto rounded-md border border-border bg-bg p-3 font-mono text-xs leading-relaxed whitespace-pre text-fg"
                >
                  {step.preview.statements.join(';\n\n')}
                </pre>
              </div>
              {step.preview.typedConfirmation !== null && (
                <label className="flex flex-col gap-1.5 text-xs">
                  <span className="flex items-center gap-1.5 text-fg">
                    <ShieldAlert className="size-3.5 text-danger" />
                    Type{' '}
                    <span className="font-mono font-semibold">
                      {step.preview.typedConfirmation}
                    </span>{' '}
                    to confirm
                  </span>
                  <Input
                    value={typed}
                    onChange={(e) => setTyped(e.target.value)}
                    autoComplete="off"
                    spellCheck={false}
                    aria-label={`Type ${step.preview.typedConfirmation} to confirm`}
                    className="font-mono"
                  />
                </label>
              )}
              {step.error && <ErrorBox message={step.error} />}
            </DialogBody>
            <DialogFooter>
              {hasForm && (
                <Button
                  variant="ghost"
                  className="mr-auto"
                  disabled={applying}
                  onClick={() => setStep({ kind: 'edit', error: null, loading: false })}
                >
                  <ArrowLeft /> Edit
                </Button>
              )}
              <Button disabled={applying} onClick={onClose}>
                Cancel
              </Button>
              <Button
                variant={destructive ? 'danger' : 'primary'}
                disabled={!typedOk}
                loading={applying}
                onClick={() => void apply()}
              >
                {destructive ? 'Apply — cannot be undone' : 'Apply'}
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

function ErrorBox({ message }: { message: string }) {
  return (
    <p
      role="alert"
      className="flex gap-2 rounded-md border border-danger/40 bg-danger-muted px-3 py-2 text-xs text-fg"
    >
      <CircleAlert className="mt-px size-3.5 shrink-0 text-danger" />
      <span className="min-w-0 break-words">{message}</span>
    </p>
  );
}
