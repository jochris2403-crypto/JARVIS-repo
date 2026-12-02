import { Ban, CircleAlert, Play, SkipForward } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { edithViewPath } from '@/app/modules';
import { controlOperation } from '@/api/git';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Textarea } from '@/components/ui/textarea';
import { useActiveStatus, useEdithStore } from './edith-store';
import { shortSha } from './model';

const NAMES = {
  merge: 'Merge',
  rebase: 'Rebase',
  'cherry-pick': 'Cherry-pick',
  revert: 'Revert',
} as const;

/** Shown on every view while a merge, rebase, cherry-pick or revert waits for the user. */
export function OperationBanner() {
  const status = useActiveStatus();
  const run = useEdithStore((s) => s.run);
  const [aborting, setAborting] = useState(false);
  const [editing, setEditing] = useState(false);
  const [message, setMessage] = useState('');
  if (!status?.operation || status.operation === 'bisect') return null;
  const op = status.operation;
  const conflicts = status.entries.filter((e) => e.kind === 'conflict').length;
  const name = NAMES[op];

  const detail =
    op === 'rebase' && status.rebase
      ? `Step ${status.rebase.step} of ${status.rebase.total} rebasing ${status.rebase.headName ?? 'HEAD'}${
          status.rebase.stoppedAt
            ? ` — stopped at ${shortSha(status.rebase.stoppedAt)} “${status.rebase.stoppedSubject ?? ''}”`
            : ''
        }`
      : op === 'merge'
        ? `Merging ${shortSha(status.mergeHead)} into ${status.branch ?? 'HEAD'}`
        : `${name} of ${shortSha(status.pickHead)}`;

  const proceed = () =>
    void run(
      (t) =>
        controlOperation(t, {
          action: 'continue',
          message: editing && message.trim() ? message : undefined,
        }),
      {
        success: `${name} continued`,
      },
    ).then((r) => {
      if (r && !r.stopped) setEditing(false);
    });

  return (
    <div role="status" className="border-b border-warning/40 bg-warning-muted px-3 py-2">
      <div className="flex flex-wrap items-center gap-2">
        <CircleAlert className="size-4 shrink-0 text-warning" />
        <div className="min-w-0 flex-1">
          <p className="text-xs font-semibold text-fg">
            {name} in progress
            {conflicts > 0 ? (
              <span className="ml-2 font-normal text-danger">
                {conflicts} conflicted file(s) —{' '}
                <Link
                  to={edithViewPath('conflicts')}
                  className="underline underline-offset-2 hover:text-fg"
                >
                  resolve them in Conflicts
                </Link>
              </span>
            ) : (
              <span className="ml-2 font-normal text-success">Ready to continue</span>
            )}
          </p>
          <p className="truncate text-2xs text-fg-muted">{detail}</p>
        </div>
        {op !== 'rebase' || !status.rebase?.stoppedAt ? null : (
          <span className="text-2xs text-fg-subtle">
            Amend the commit from Changes if you stopped to edit it.
          </span>
        )}
        <Button
          size="xs"
          variant="ghost"
          onClick={() => {
            setEditing(!editing);
            setMessage(status.pendingMessage ?? '');
          }}
        >
          {editing ? 'Keep message' : 'Edit message'}
        </Button>
        {op !== 'merge' && (
          <Button
            size="xs"
            variant="ghost"
            onClick={() => void run((t) => controlOperation(t, { action: 'skip' }))}
          >
            <SkipForward /> Skip
          </Button>
        )}
        <Button size="xs" variant="ghost" className="text-danger" onClick={() => setAborting(true)}>
          <Ban /> Abort
        </Button>
        <Button size="xs" variant="primary" disabled={conflicts > 0} onClick={proceed}>
          <Play /> Continue
        </Button>
      </div>
      {editing && (
        <Textarea
          aria-label="Commit message for continuing"
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          rows={3}
          className="mt-2 font-mono text-2xs"
        />
      )}
      <ConfirmDialog
        open={aborting}
        onOpenChange={setAborting}
        destructive
        title={`Abort the ${op}?`}
        description={`The repository goes back to how it was before the ${op} started. Resolutions made so far are lost.`}
        confirmLabel={`Abort ${op}`}
        onConfirm={() =>
          run((t) => controlOperation(t, { action: 'abort' }), { success: `${name} aborted` })
        }
      />
    </div>
  );
}
