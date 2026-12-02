import {
  rowChangeFailureSchema,
  type RowChangesApplyResult,
  type RowChangesPreview,
  type TableInfo,
} from '@jarvis/shared';
import { CircleAlert, RefreshCw, Trash2, TriangleAlert } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { ApiClientError } from '@/api/client';
import { applyRowChanges, previewRowChanges } from '@/api/row-changes';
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
import { Spinner } from '@/components/ui/spinner';
import { errorMessage } from '@/lib/errors';
import { notify } from '@/lib/notify';
import { uuid } from '@/lib/uuid';
import { cn, formatCount } from '@/lib/utils';
import { describeResult, toRequest, usePendingStore, type PendingChange } from './pending-store';

type Phase =
  | { step: 'previewing' }
  | { step: 'preview'; preview: RowChangesPreview }
  | { step: 'applying'; preview: RowChangesPreview }
  | {
      step: 'failed';
      preview: RowChangesPreview | null;
      message: string;
      /** The change the server named, if any. */
      changeIndex: number | null;
    };

const KIND_LABEL = { insert: 'Insert', update: 'Update', delete: 'Delete' } as const;
const KIND_TONE = { insert: 'success', update: 'accent', delete: 'danger' } as const;

const rows = (n: number) => `${formatCount(n)} row${n === 1 ? '' : 's'}`;

/**
 * Shows exactly what the pending changes will run — each statement, the rows it will
 * affect, and anything to watch out for — and applies them in one transaction only once
 * the user confirms.
 */
export function ReviewDialog({
  open,
  onOpenChange,
  table,
  tableKey,
  connectionId,
  database,
  onApplied,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  table: TableInfo;
  tableKey: string;
  connectionId: string;
  database: string;
  onApplied: (result: RowChangesApplyResult, applied: PendingChange[]) => void;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <Dialog open={open} onOpenChange={(next) => !busy && onOpenChange(next)}>
      <DialogContent className="top-[8%] flex max-h-[84vh] max-w-3xl flex-col" showClose={!busy}>
        {open && (
          <Review
            table={table}
            tableKey={tableKey}
            connectionId={connectionId}
            database={database}
            onBusy={setBusy}
            onClose={() => onOpenChange(false)}
            onApplied={(result, applied) => {
              onOpenChange(false);
              onApplied(result, applied);
            }}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function Review({
  table,
  tableKey,
  connectionId,
  database,
  onBusy,
  onClose,
  onApplied,
}: {
  table: TableInfo;
  tableKey: string;
  connectionId: string;
  database: string;
  onBusy: (busy: boolean) => void;
  onClose: () => void;
  onApplied: (result: RowChangesApplyResult, applied: PendingChange[]) => void;
}) {
  // What was previewed is what gets applied.
  const [previewed, setPreviewed] = useState<PendingChange[]>(
    () => usePendingStore.getState().byTable[tableKey] ?? [],
  );
  const [phase, setPhase] = useState<Phase>({ step: 'previewing' });
  const [acknowledged, setAcknowledged] = useState(false);
  const [round, setRound] = useState(0);
  const applying = useRef<AbortController | null>(null);
  const rerun = () => {
    setPhase({ step: 'previewing' });
    setAcknowledged(false);
    setRound((n) => n + 1);
  };

  useEffect(() => {
    const current = usePendingStore.getState().byTable[tableKey] ?? [];
    if (current.length === 0) return;
    const controller = new AbortController();
    previewRowChanges(
      connectionId,
      database,
      table.name,
      toRequest(current),
      controller.signal,
    ).then(
      (preview) => {
        setPreviewed(current);
        setPhase({ step: 'preview', preview });
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        setPhase({
          step: 'failed',
          preview: null,
          message: errorMessage(error),
          changeIndex: null,
        });
      },
    );
    return () => controller.abort();
  }, [round, connectionId, database, table.name, tableKey]);

  useEffect(() => () => applying.current?.abort(), []);

  const preview = phase.step === 'previewing' ? null : phase.preview;
  const warnings = preview
    ? preview.warnings.length + preview.statements.reduce((n, s) => n + s.warnings.length, 0)
    : 0;
  const affected = preview?.statements.reduce((n, s) => n + s.matchedRows, 0) ?? 0;
  const deletes = previewed.some((c) => c.kind === 'delete');

  const apply = async () => {
    if (!preview) return;
    const controller = new AbortController();
    applying.current = controller;
    setPhase({ step: 'applying', preview });
    onBusy(true);
    try {
      const result = await applyRowChanges(
        connectionId,
        database,
        table.name,
        {
          changes: toRequest(previewed),
          expected: preview.statements.map((s) => s.matchedRows),
          executionId: uuid(),
        },
        controller.signal,
      );
      const store = usePendingStore.getState();
      for (const c of previewed) store.remove(tableKey, c.id);
      notify('success', `Changes applied to ${table.name}`, {
        description: describeResult(result),
      });
      onApplied(result, previewed);
    } catch (error) {
      const detail =
        error instanceof ApiClientError ? rowChangeFailureSchema.safeParse(error.details) : null;
      const code = error instanceof ApiClientError ? error.code : null;
      setPhase({
        step: 'failed',
        preview,
        message:
          code === 'ABORTED'
            ? 'Stopped. The transaction was rolled back; nothing was saved.'
            : errorMessage(error),
        changeIndex: detail?.success ? detail.data.changeIndex : null,
      });
    } finally {
      applying.current = null;
      onBusy(false);
    }
  };

  const removeChange = (id: string) => {
    usePendingStore.getState().remove(tableKey, id);
    if ((usePendingStore.getState().byTable[tableKey] ?? []).length === 0) onClose();
    else rerun();
  };

  const failedIndex = phase.step === 'failed' ? phase.changeIndex : null;
  const canApply =
    phase.step === 'preview' && (warnings === 0 || acknowledged) && previewed.length > 0;

  return (
    <>
      <DialogHeader>
        <DialogTitle>
          Review changes · <span className="font-mono">{table.name}</span>
        </DialogTitle>
        <DialogDescription>
          {previewed.length} statement{previewed.length === 1 ? '' : 's'}, run in order in one
          transaction: either all are saved or none is.
          {preview && ` They will affect ${rows(affected)} in ${table.name}.`}
        </DialogDescription>
      </DialogHeader>

      {phase.step === 'failed' && (
        <div
          role="alert"
          className="flex items-start gap-2 border-b border-border bg-danger-muted px-5 py-2 text-xs text-danger"
        >
          <CircleAlert className="mt-0.5 size-3.5 shrink-0" />
          <span className="min-w-0 flex-1">{phase.message}</span>
          <Button size="xs" onClick={rerun}>
            <RefreshCw /> Preview again
          </Button>
        </div>
      )}

      <DialogBody className="min-h-0 flex-1 overflow-y-auto">
        {phase.step === 'previewing' ? (
          <div className="flex items-center gap-2 py-6 text-xs text-fg-muted">
            <Spinner className="size-3.5" /> Counting the rows each change affects…
          </div>
        ) : (
          <div className="flex flex-col gap-2">
            {preview && preview.warnings.length > 0 && (
              <ul className="flex flex-col gap-1 rounded-md bg-warning-muted px-3 py-2 text-xs text-warning">
                {preview.warnings.map((w) => (
                  <li key={w} className="flex gap-1.5">
                    <TriangleAlert className="mt-0.5 size-3.5 shrink-0" /> {w}
                  </li>
                ))}
              </ul>
            )}
            <ol aria-label="Statements" className="flex flex-col gap-2">
              {previewed.map((change, i) => {
                const statement = preview?.statements[i];
                const mismatch = statement && statement.matchedRows !== statement.requestedRows;
                return (
                  <li
                    key={change.id}
                    aria-label={`Statement ${i + 1}`}
                    className={cn(
                      'rounded-md border border-border bg-surface',
                      failedIndex === i && 'border-danger ring-1 ring-danger',
                    )}
                  >
                    <div className="flex items-center gap-2 border-b border-border px-2.5 py-1 text-xs">
                      <span className="font-mono text-2xs text-fg-subtle">{i + 1}</span>
                      <Badge tone={KIND_TONE[change.kind]}>{KIND_LABEL[change.kind]}</Badge>
                      {statement && (
                        <span
                          className={cn(
                            'tabular-nums',
                            mismatch ? 'text-warning' : 'text-fg-muted',
                          )}
                        >
                          {change.kind === 'insert'
                            ? 'adds 1 row'
                            : mismatch
                              ? `affects ${formatCount(statement.matchedRows)} of ${rows(statement.requestedRows)}`
                              : `affects ${rows(statement.matchedRows)}`}
                        </span>
                      )}
                      {statement?.cascades.map((c) => (
                        <span key={c.constraint} className="text-2xs text-warning">
                          + {rows(c.rows)} in {c.table}
                        </span>
                      ))}
                      {failedIndex === i && <span className="text-2xs text-danger">failed</span>}
                      <Button
                        size="icon-xs"
                        variant="ghost"
                        className="ml-auto"
                        aria-label={`Remove change ${i + 1}`}
                        title="Remove this change"
                        disabled={phase.step === 'applying'}
                        onClick={() => removeChange(change.id)}
                      >
                        <Trash2 />
                      </Button>
                    </div>
                    {statement && (
                      <pre className="max-h-32 overflow-auto px-2.5 py-1.5 font-mono text-2xs break-all whitespace-pre-wrap text-fg">
                        {statement.displaySql}
                      </pre>
                    )}
                    {statement && statement.warnings.length > 0 && (
                      <ul className="flex flex-col gap-0.5 border-t border-border px-2.5 py-1.5 text-2xs text-warning">
                        {statement.warnings.map((w) => (
                          <li key={w} className="flex gap-1.5">
                            <TriangleAlert className="size-3 shrink-0" /> {w}
                          </li>
                        ))}
                      </ul>
                    )}
                  </li>
                );
              })}
            </ol>
            {preview && (
              <p className="text-2xs text-fg-subtle">
                Values are sent separately from the SQL (bound parameters); they are shown inline
                here only to read. Before writing, each statement's rows are counted again and
                locked; if a count differs from this preview, everything is rolled back.
              </p>
            )}
          </div>
        )}
      </DialogBody>

      <DialogFooter>
        {warnings > 0 && phase.step === 'preview' && (
          <label className="mr-auto flex items-center gap-1.5 text-xs text-warning">
            <Checkbox checked={acknowledged} onChange={(e) => setAcknowledged(e.target.checked)} />I
            have read the {warnings === 1 ? 'warning' : `${warnings} warnings`}
          </label>
        )}
        {phase.step === 'applying' ? (
          <Button size="sm" onClick={() => applying.current?.abort()}>
            Stop
          </Button>
        ) : (
          <Button size="sm" autoFocus onClick={onClose}>
            Cancel
          </Button>
        )}
        <Button
          size="sm"
          variant={deletes ? 'danger' : 'primary'}
          disabled={!canApply}
          loading={phase.step === 'applying'}
          onClick={() => void apply()}
        >
          Apply {previewed.length} change{previewed.length === 1 ? '' : 's'}
        </Button>
      </DialogFooter>
    </>
  );
}
