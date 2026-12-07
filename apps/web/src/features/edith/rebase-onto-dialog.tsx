import type { GitRefs } from '@jarvis/shared';
import { Cloud, GitBranch, GitPullRequestArrow } from 'lucide-react';
import { useMemo, useState } from 'react';
import { rebase, fetchRefs } from '@/api/git';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { ComboboxList, type ComboboxItem } from '@/components/ui/combobox-list';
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
import { useActiveStatus, useEdithStore } from './edith-store';
import { useRebaseOntoDialog } from './rebase-onto-store';
import { useGitQuery } from './use-git-query';

/** `git rebase <upstream>` for the current branch, with a branch picker. Mounted once. */
export function RebaseOntoDialog() {
  const open = useRebaseOntoDialog((s) => s.open);
  const hide = useRebaseOntoDialog((s) => s.hide);
  return (
    <Dialog open={open !== null} onOpenChange={(o) => !o && hide()}>
      <DialogContent className="top-[12%] max-w-lg">
        {open && <RebaseOntoForm initial={open.ref} onClose={hide} />}
      </DialogContent>
    </Dialog>
  );
}

function RebaseOntoForm({ initial, onClose }: { initial: string | null; onClose: () => void }) {
  const status = useActiveStatus();
  const run = useEdithStore((s) => s.run);
  const refs = useGitQuery<GitRefs>((t, signal) => fetchRefs(t, signal));
  const [picked, setTarget] = useState<string | null>(initial);
  const [autostash, setAutostash] = useState(true);
  const [busy, setBusy] = useState(false);
  const current = status?.branch ?? null;
  // Opened without a branch: start on main or master (local first), the usual upstream.
  const fallback = useMemo(() => {
    if (!refs.data) return null;
    const local = refs.data.branches.map((b) => b.name);
    const remote = refs.data.remoteBranches.map((b) => b.name);
    return (
      ['main', 'master'].find((n) => n !== current && local.includes(n)) ??
      ['origin/main', 'origin/master'].find((n) => remote.includes(n)) ??
      null
    );
  }, [refs.data, current]);
  const target = picked ?? fallback;
  const blocked = status?.operation
    ? `A ${status.operation} is in progress. Finish or abort it first.`
    : !current
      ? 'HEAD is detached. Switch to a branch first.'
      : null;

  const items = useMemo<ComboboxItem[]>(() => {
    if (!refs.data) return [];
    return [
      ...refs.data.branches
        .filter((b) => b.name !== current)
        .map((b) => ({
          value: b.name,
          label: b.name,
          group: 'Branches',
          render: (
            <span className="flex min-w-0 flex-1 items-center gap-2">
              <GitBranch className="size-3 shrink-0 text-fg-subtle" />
              <span className="truncate font-mono">{b.name}</span>
              <span className="ml-auto truncate text-2xs text-fg-subtle">{b.subject}</span>
            </span>
          ),
        })),
      ...refs.data.remoteBranches.map((b) => ({
        value: b.name,
        label: b.name,
        group: 'Remote branches',
        render: (
          <span className="flex min-w-0 flex-1 items-center gap-2">
            <Cloud className="size-3 shrink-0 text-fg-subtle" />
            <span className="truncate font-mono text-fg-muted">{b.name}</span>
          </span>
        ),
      })),
    ];
  }, [refs.data, current]);

  const submit = async () => {
    if (!target || blocked) return;
    setBusy(true);
    const result = await run((t) => rebase(t, { upstream: target, autostash }), {
      success: `Rebased ${current} onto ${target}`,
      stopped: `Rebase onto ${target} stopped on a conflict`,
    });
    setBusy(false);
    if (result) onClose();
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle className="flex items-center gap-2">
          <GitPullRequestArrow className="size-4 text-accent" />
          Rebase {current ?? 'the current branch'} onto…
        </DialogTitle>
        <DialogDescription>
          Your commits on {current ?? 'this branch'} are replayed on top of the branch you pick,
          which rewrites their ids. Avoid it on branches others have already pulled.
        </DialogDescription>
      </DialogHeader>
      <DialogBody className="flex flex-col gap-3">
        <div className="overflow-hidden rounded-md border border-border">
          {refs.loading && !refs.data ? (
            <div className="flex items-center gap-2 p-3 text-xs text-fg-muted">
              <Spinner className="size-3.5" /> Reading branches…
            </div>
          ) : (
            <ComboboxList
              items={items}
              value={target ?? undefined}
              label="Branch to rebase onto"
              searchPlaceholder="Branch to rebase onto…"
              emptyText="No matching branch"
              onSelect={setTarget}
            />
          )}
        </div>
        <label className="flex items-center gap-2 text-xs text-fg-muted">
          <Checkbox checked={autostash} onChange={(e) => setAutostash(e.target.checked)} />
          Stash my uncommitted changes first and put them back afterwards
        </label>
        <code className="rounded-md bg-surface-raised px-2 py-1.5 font-mono text-2xs text-fg-muted">
          git rebase {autostash ? '--autostash ' : ''}
          <span className="text-fg">{target ?? '<branch>'}</span>
        </code>
        {blocked && <p className="text-xs text-warning">{blocked}</p>}
        <p className="text-2xs text-fg-subtle">
          If a commit conflicts, the rebase stops: resolve it in Conflicts, then Continue, Skip or
          Abort from the banner.
        </p>
      </DialogBody>
      <DialogFooter>
        <Button variant="ghost" size="sm" onClick={onClose}>
          Cancel
        </Button>
        <Button
          variant="primary"
          size="sm"
          disabled={!target || !!blocked || busy}
          onClick={() => void submit()}
        >
          {busy ? <Spinner className="size-3.5" /> : <GitPullRequestArrow />}
          Rebase onto {target ?? '…'}
        </Button>
      </DialogFooter>
    </>
  );
}
