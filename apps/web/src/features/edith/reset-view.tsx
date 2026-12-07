import type { GitCommit, GitLog, GitStatusEntry } from '@jarvis/shared';
import {
  Archive,
  CircleDot,
  GitBranchPlus,
  History,
  Layers,
  ShieldAlert,
  Undo2,
  type LucideIcon,
} from 'lucide-react';
import { useState } from 'react';
import { createBranch, fetchLog, reset } from '@/api/git';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from '@/components/ui/dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { errorMessage } from '@/lib/errors';
import { cn, formatRelativeTime } from '@/lib/utils';
import { selectTarget, useActiveStatus, useEdithStore } from './edith-store';
import { groupStatus, shortSha } from './model';
import { useGitQuery } from './use-git-query';

export type ResetMode = 'soft' | 'mixed' | 'hard';

const MODES: { mode: ResetMode; label: string; flag: string; icon: LucideIcon; tone: string }[] = [
  { mode: 'soft', label: 'Soft', flag: '--soft', icon: Layers, tone: 'text-success' },
  { mode: 'mixed', label: 'Mixed', flag: '--mixed', icon: Archive, tone: 'text-warning' },
  { mode: 'hard', label: 'Hard', flag: '--hard', icon: ShieldAlert, tone: 'text-danger' },
];

interface LastReset {
  branch: string;
  mode: ResetMode;
  from: string;
  to: string;
  backup: string | null;
}

/** A branch name for the safety copy, e.g. `backup/main-20261202-143005`. */
function backupName(branch: string | null): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  return `backup/${(branch ?? 'detached').replace(/[^\w./-]/g, '-')}-${stamp}`;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** git reset as a guarded operation: pick a commit, see exactly what changes, then consent. */
export function ResetView() {
  const status = useActiveStatus();
  const run = useEdithStore((s) => s.run);
  // Always a commit id: a typed revision (HEAD~5, origin/main) is resolved once, on Use,
  // so it keeps meaning the same commit while HEAD moves.
  const [target, setTarget] = useState<string | null>(null);
  /** The revision the user typed for the target, shown beside it. */
  const [typed, setTyped] = useState<string | null>(null);
  const [resolving, setResolving] = useState(false);
  const [typedError, setTypedError] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  // The branch's own line by default, so row n is HEAD~n; merged-in commits on request.
  const [showMerged, setShowMerged] = useState(false);
  const [mode, setMode] = useState<ResetMode>('soft');
  const [backup, setBackup] = useState(true);
  const [consent, setConsent] = useState(false);
  // Fixed when the consent dialog opens, so the name shown is the name created.
  const [backupAs, setBackupAs] = useState<string | null>(null);
  const [last, setLast] = useState<LastReset | null>(null);

  const recent = useGitQuery<GitLog>(
    (t, signal) => fetchLog(t, { rev: 'HEAD', limit: 40, firstParent: !showMerged }, signal),
    [showMerged],
  );
  const picked = useGitQuery<GitLog>(
    (t, signal) => fetchLog(t, { rev: target!, limit: 1 }, signal),
    [target],
    target !== null,
  );
  const leaving = useGitQuery<GitLog>(
    (t, signal) => fetchLog(t, { rev: `${target}..HEAD`, limit: 500 }, signal),
    [target],
    target !== null,
  );
  const arriving = useGitQuery<GitLog>(
    (t, signal) => fetchLog(t, { rev: `HEAD..${target}`, limit: 500 }, signal),
    [target],
    target !== null,
  );

  const branch = status?.branch ?? null;
  const branchLabel = branch ?? 'HEAD (detached)';
  const groups = groupStatus(status);
  const tracked = uniqueByPath([...groups.conflicts, ...groups.staged, ...groups.unstaged]);
  const commit = picked.data?.commits[0] ?? null;
  const leavingCommits = leaving.data?.commits ?? [];
  const arrivingCommits = arriving.data?.commits ?? [];
  const sameCommit = !!commit && commit.hash === status?.head;
  const noEffect =
    sameCommit &&
    (mode === 'soft' || (mode === 'mixed' && groups.staged.length === 0) || tracked.length === 0);

  if (!status) return null;
  if (!status.head) {
    return (
      <EmptyState
        icon={History}
        title="Nothing to reset yet"
        description="This repository has no commits. Make one first."
        className="mt-20"
      />
    );
  }
  if (status.operation) {
    return (
      <EmptyState
        icon={History}
        title={`A ${status.operation} is in progress`}
        description="Finish or abort it from the banner above before resetting."
        className="mt-20"
      />
    );
  }

  const choose = (hash: string, label: string | null = null) => {
    setTarget(hash);
    setTyped(label);
    setTypedError(null);
    setDraft(label ?? hash);
    setBackup(true);
  };

  /** Resolves a typed revision to the commit it names now. */
  const chooseTyped = async (rev: string) => {
    const t = selectTarget(useEdithStore.getState());
    if (!t) return;
    setResolving(true);
    setTypedError(null);
    try {
      const found = (await fetchLog(t, { rev, limit: 1 })).commits[0];
      if (!found) throw new Error(`${rev} does not name a commit`);
      choose(found.hash, found.hash.startsWith(rev) ? null : rev);
    } catch (error) {
      setTypedError(
        /bad revision|unknown revision|ambiguous argument/i.test(errorMessage(error))
          ? `${rev} does not name a commit in this repository.`
          : errorMessage(error),
      );
    } finally {
      setResolving(false);
    }
  };

  const confirm = async () => {
    if (!commit) return;
    const from = status.head!;
    const backupBranch = backup ? (backupAs ?? backupName(branch)) : null;
    if (backupBranch) {
      const made = await run((t) => createBranch(t, { name: backupBranch, startPoint: from }), {
        success: `Backup branch ${backupBranch} created`,
      });
      if (!made) return; // Never reset without the backup the user asked for.
    }
    const done = await run((t) => reset(t, { ref: commit.hash, mode }), {
      success: `${branchLabel} reset to ${shortSha(commit.hash)} (${mode})`,
    });
    if (done) {
      setLast({ branch: branchLabel, mode, from, to: commit.hash, backup: backupBranch });
      setTarget(null);
      setTyped(null);
      setDraft('');
    }
  };

  const undo = () => {
    if (!last) return;
    void run((t) => reset(t, { ref: last.from, mode: last.mode === 'hard' ? 'hard' : 'soft' }), {
      success: `${last.branch} is back at ${shortSha(last.from)}`,
    }).then((r) => r && setLast(null));
  };

  return (
    <div className="flex h-full min-h-0">
      {/* Target picker */}
      <div className="flex w-[26rem] shrink-0 flex-col border-r border-border">
        <div className="border-b border-border bg-surface px-3 py-2">
          <p className="text-xs font-medium text-fg">1. Reset {branchLabel} to…</p>
          <form
            className="mt-1.5 flex gap-1.5"
            onSubmit={(e) => {
              e.preventDefault();
              if (draft.trim()) void chooseTyped(draft.trim());
            }}
          >
            <Input
              aria-label="Target revision"
              placeholder="HEAD~1, origin/main, a tag or commit id"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              className="h-7 font-mono text-xs"
              spellCheck={false}
            />
            <Button size="xs" type="submit" className="h-7" loading={resolving}>
              Use
            </Button>
          </form>
          {typedError && (
            <p role="alert" className="mt-1 text-2xs text-danger">
              {typedError}
            </p>
          )}
          {status.upstream && (
            <Button
              size="xs"
              variant="ghost"
              className="mt-1 font-mono"
              onClick={() => void chooseTyped(status.upstream!)}
            >
              {status.upstream}
            </Button>
          )}
        </div>
        <label className="flex items-center gap-2 border-b border-border px-3 py-1.5 text-2xs text-fg-muted">
          <Checkbox checked={showMerged} onChange={(e) => setShowMerged(e.target.checked)} />
          Show commits brought in by merges
          {!showMerged && <span className="ml-auto text-fg-subtle">row n is HEAD~n</span>}
        </label>
        <ul className="min-h-0 flex-1 overflow-auto p-1.5" aria-label="Recent commits">
          {recent.loading && !recent.data && (
            <li className="flex items-center gap-2 p-2 text-xs text-fg-muted">
              <Spinner className="size-3.5" /> Reading history…
            </li>
          )}
          {recent.data?.commits.map((c, i) => (
            <li key={c.hash}>
              <button
                type="button"
                onClick={() => choose(c.hash)}
                aria-pressed={commit?.hash === c.hash}
                className={cn(
                  'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs',
                  commit?.hash === c.hash
                    ? 'bg-accent-muted ring-1 ring-accent'
                    : 'hover:bg-surface-hover',
                )}
              >
                <CircleDot
                  className={cn(
                    'size-3.5 shrink-0',
                    c.hash === status.head ? 'text-accent' : 'text-fg-subtle',
                  )}
                />
                <span className="w-14 shrink-0 font-mono text-2xs text-fg-muted">
                  {shortSha(c.hash)}
                </span>
                <span className="min-w-0 flex-1 truncate text-fg">{c.subject}</span>
                {c.hash === status.head ? (
                  <span className="shrink-0 text-2xs font-medium text-accent">HEAD</span>
                ) : !showMerged ? (
                  <span className="shrink-0 font-mono text-2xs text-fg-subtle">HEAD~{i}</span>
                ) : (
                  <span className="shrink-0 text-2xs text-fg-subtle">
                    {formatRelativeTime(Date.parse(c.authorDate))}
                  </span>
                )}
              </button>
            </li>
          ))}
        </ul>
      </div>

      {/* Mode, impact and consent */}
      <div className="min-w-0 flex-1 overflow-auto p-4">
        <div className="mx-auto flex max-w-3xl flex-col gap-4">
          {last && (
            <div className="flex items-start gap-3 rounded-lg border border-accent/40 bg-accent-muted p-3 text-xs">
              <Undo2 className="mt-0.5 size-4 shrink-0 text-accent" />
              <div className="min-w-0 flex-1">
                <p className="font-medium text-fg">
                  {last.branch} was at <code className="font-mono">{shortSha(last.from)}</code>{' '}
                  before the {last.mode} reset.
                </p>
                <p className="mt-0.5 text-fg-muted">
                  {last.backup
                    ? `A copy is kept on branch ${last.backup}. `
                    : 'Note this id if you may want those commits back. '}
                  {last.mode === 'hard'
                    ? 'Uncommitted changes discarded by a hard reset cannot be brought back.'
                    : 'Moving back restores the commits; your current files stay as they are.'}
                </p>
              </div>
              <Button size="xs" variant="outline" onClick={undo}>
                Move back to {shortSha(last.from)}
              </Button>
            </div>
          )}

          {target === null ? (
            <EmptyState
              icon={History}
              title="Pick a commit to reset to"
              description="Choose one on the left, or type any revision. Nothing changes until you confirm."
              className="mt-12"
            />
          ) : picked.error ? (
            <p className="text-xs text-danger">{picked.error}</p>
          ) : !commit ? (
            <div className="flex items-center gap-2 text-xs text-fg-muted">
              <Spinner className="size-3.5" /> Looking up {target}…
            </div>
          ) : (
            <>
              <div className="rounded-lg border border-border bg-surface p-3">
                <p className="text-2xs tracking-wide text-fg-subtle uppercase">Target</p>
                <p className="mt-1 text-sm text-fg">
                  {typed && (
                    <>
                      <code className="font-mono text-fg-muted">{typed}</code>
                      <span className="text-fg-subtle"> → </span>
                    </>
                  )}
                  <code className="font-mono text-accent">{shortSha(commit.hash)}</code>{' '}
                  {commit.subject}
                </p>
                <p className="mt-0.5 text-2xs text-fg-muted">
                  {commit.authorName} · {new Date(commit.authorDate).toLocaleString()}
                </p>
              </div>

              <div>
                <p className="mb-2 text-xs font-medium text-fg">2. Choose how far the reset goes</p>
                <div role="radiogroup" aria-label="Reset mode" className="grid grid-cols-3 gap-2">
                  {MODES.map((m) => (
                    <button
                      key={m.mode}
                      type="button"
                      role="radio"
                      aria-checked={mode === m.mode}
                      onClick={() => setMode(m.mode)}
                      className={cn(
                        'flex flex-col gap-1 rounded-lg border p-3 text-left transition-colors',
                        mode === m.mode
                          ? m.mode === 'hard'
                            ? 'border-danger bg-danger-muted'
                            : 'border-accent bg-accent-muted'
                          : 'border-border bg-surface hover:bg-surface-hover',
                      )}
                    >
                      <span className="flex items-center gap-1.5 text-sm font-medium text-fg">
                        <m.icon className={cn('size-4', m.tone)} /> {m.label}
                        <code className="ml-auto font-mono text-2xs text-fg-subtle">{m.flag}</code>
                      </span>
                      <span className="text-2xs leading-relaxed text-fg-muted">
                        {m.mode === 'soft' &&
                          'Moves the branch only. Changes from the removed commits stay staged, ready to commit again.'}
                        {m.mode === 'mixed' &&
                          'Moves the branch and clears the staging area. All changes stay in your files, unstaged.'}
                        {m.mode === 'hard' &&
                          'Moves the branch and makes every tracked file match the target. Uncommitted work is destroyed.'}
                      </span>
                    </button>
                  ))}
                </div>
              </div>

              <Impact
                mode={mode}
                branch={branchLabel}
                target={commit}
                leaving={leavingCommits}
                arriving={arrivingCommits}
                loading={leaving.loading || arriving.loading}
                tracked={tracked}
                staged={groups.staged.length}
                untracked={groups.untracked.length}
              />

              <label className="flex items-start gap-2 rounded-lg border border-border bg-surface p-3 text-xs">
                <Checkbox
                  checked={backup}
                  onChange={(e) => setBackup(e.target.checked)}
                  className="mt-0.5"
                />
                <span>
                  <span className="flex items-center gap-1.5 font-medium text-fg">
                    <GitBranchPlus className="size-3.5" /> Keep a backup branch first
                  </span>
                  <span className="text-fg-muted">
                    Creates <code className="font-mono">{backupName(branch)}</code> at{' '}
                    {shortSha(status.head)}, so the current commits stay reachable.
                    {mode === 'hard' && ' It does not save uncommitted changes.'}
                  </span>
                </span>
              </label>

              <div className="flex items-center justify-end gap-2">
                {noEffect && (
                  <span className="text-2xs text-fg-subtle">
                    {branchLabel} is already at this commit; a {mode} reset would change nothing.
                  </span>
                )}
                <Button
                  variant={mode === 'hard' ? 'danger' : 'primary'}
                  disabled={noEffect || leaving.loading || arriving.loading}
                  onClick={() => {
                    setBackupAs(backupName(branch));
                    setConsent(true);
                  }}
                >
                  <History /> Review and reset…
                </Button>
              </div>
            </>
          )}
        </div>
      </div>

      {commit && (
        <ResetConsentDialog
          open={consent}
          onOpenChange={setConsent}
          mode={mode}
          branch={branchLabel}
          confirmWord={branch ?? 'HEAD'}
          from={status.head}
          target={commit}
          leaving={leavingCommits.length}
          lost={mode === 'hard' ? tracked.length : 0}
          backup={backup ? backupAs : null}
          onConfirm={confirm}
        />
      )}
    </div>
  );
}

function uniqueByPath(entries: GitStatusEntry[]): GitStatusEntry[] {
  const seen = new Set<string>();
  return entries.filter((e) => !seen.has(e.path) && seen.add(e.path));
}

/** Plain-language list of what the reset will do, before anything happens. */
function Impact({
  mode,
  branch,
  target,
  leaving,
  arriving,
  loading,
  tracked,
  staged,
  untracked,
}: {
  mode: ResetMode;
  branch: string;
  target: GitCommit;
  leaving: GitCommit[];
  arriving: GitCommit[];
  loading: boolean;
  tracked: GitStatusEntry[];
  staged: number;
  untracked: number;
}) {
  if (loading && !leaving.length && !arriving.length) {
    return (
      <div className="flex items-center gap-2 text-xs text-fg-muted">
        <Spinner className="size-3.5" /> Working out what changes…
      </div>
    );
  }
  return (
    <section
      aria-label="What will happen"
      className={cn(
        'rounded-lg border p-3 text-xs',
        mode === 'hard' ? 'border-danger/50 bg-danger-muted/40' : 'border-border bg-surface',
      )}
    >
      <p className="mb-2 font-medium text-fg">What will happen</p>
      <ul className="flex list-disc flex-col gap-1.5 pl-4 text-fg-muted">
        <li>
          <span className="text-fg">{branch}</span> will point at{' '}
          <code className="font-mono">{shortSha(target.hash)}</code>.
        </li>
        {leaving.length > 0 && (
          <li>
            <span className={mode === 'hard' ? 'text-danger' : 'text-fg'}>
              {plural(leaving.length, 'commit')} will leave the branch
            </span>
            {mode === 'soft' && ' — their changes stay staged.'}
            {mode === 'mixed' && ' — their changes stay in your files, unstaged.'}
            {mode === 'hard' && ' — and their changes disappear from your files.'}
            {leaving.some((c) => c.parents.length > 1) && (
              <span className="block text-2xs text-fg-subtle">
                {plural(leaving.filter((c) => c.parents.length > 1).length, 'merge commit')} and the
                commits they brought in are counted. HEAD~n steps back n commits along the branch's
                first parent only, so more than n commits can leave.
              </span>
            )}
            <ul className="mt-1 flex max-h-40 flex-col gap-0.5 overflow-auto [&>li]:shrink-0 rounded-md border border-border bg-bg p-1.5 font-mono text-2xs">
              {leaving.map((c) => (
                <li key={c.hash} className="truncate">
                  <span className="text-fg-subtle">{shortSha(c.hash)}</span>{' '}
                  <span className="text-fg">{c.subject}</span>
                </li>
              ))}
            </ul>
          </li>
        )}
        {arriving.length > 0 && (
          <li>
            The branch moves <em>forward</em> past {plural(arriving.length, 'commit')} it does not
            have yet.
          </li>
        )}
        {mode === 'mixed' && staged > 0 && (
          <li>{plural(staged, 'staged file')} will be unstaged (the edits are kept).</li>
        )}
        {mode === 'hard' && tracked.length > 0 && (
          <li>
            <span className="font-medium text-danger">
              Uncommitted changes in {plural(tracked.length, 'file')} will be destroyed
            </span>{' '}
            — they were never committed, so no backup can bring them back:
            <ul className="mt-1 flex max-h-32 flex-col gap-0.5 overflow-auto [&>li]:shrink-0 rounded-md border border-border bg-bg p-1.5 font-mono text-2xs text-fg">
              {tracked.map((e) => (
                <li key={e.path} className="truncate">
                  {e.path}
                </li>
              ))}
            </ul>
          </li>
        )}
        {mode !== 'hard' && tracked.length > 0 && (
          <li>Your uncommitted edits in {plural(tracked.length, 'file')} are kept.</li>
        )}
        {untracked > 0 && (
          <li>
            {plural(untracked, 'untracked file')} {untracked === 1 ? 'is' : 'are'} not touched by
            any reset.
          </li>
        )}
      </ul>
    </section>
  );
}

/** The consent step: a plain statement of consequences; a hard reset must be typed out. */
function ResetConsentDialog({
  open,
  onOpenChange,
  mode,
  branch,
  confirmWord,
  from,
  target,
  leaving,
  lost,
  backup,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  mode: ResetMode;
  branch: string;
  confirmWord: string;
  from: string;
  target: GitCommit;
  leaving: number;
  lost: number;
  backup: string | null;
  onConfirm: () => Promise<void>;
}) {
  const [typed, setTyped] = useState('');
  const [pending, setPending] = useState(false);
  const hard = mode === 'hard';
  const ready = !hard || typed.trim() === confirmWord;

  const close = (next: boolean) => {
    if (pending) return;
    if (!next) setTyped('');
    onOpenChange(next);
  };
  const go = async () => {
    setPending(true);
    try {
      await onConfirm();
    } finally {
      setPending(false);
      setTyped('');
      onOpenChange(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent showClose={false} className="max-w-lg" role="alertdialog">
        <DialogBody className="flex gap-3.5 pt-5">
          <div
            className={cn(
              'flex size-8 shrink-0 items-center justify-center rounded-md',
              hard ? 'bg-danger-muted text-danger' : 'bg-warning-muted text-warning',
            )}
          >
            <ShieldAlert className="size-4" />
          </div>
          <div className="flex min-w-0 flex-col gap-2">
            <DialogTitle>
              {hard ? 'Hard reset' : mode === 'mixed' ? 'Mixed reset' : 'Soft reset'} {branch} to{' '}
              {shortSha(target.hash)}?
            </DialogTitle>
            <DialogDescription asChild>
              <div className="flex flex-col gap-2 text-xs leading-relaxed text-fg-muted">
                <p>
                  This rewrites where <strong className="text-fg">{branch}</strong> points: from{' '}
                  <code className="font-mono">{shortSha(from)}</code> to{' '}
                  <code className="font-mono">{shortSha(target.hash)}</code> “{target.subject}”.
                </p>
                <ul className="list-disc pl-4">
                  {leaving > 0 && (
                    <li>
                      {plural(leaving, 'commit')} will no longer be on {branch}.{' '}
                      {backup
                        ? `They stay reachable on ${backup}.`
                        : 'Without a backup branch they can only be found again through the reflog.'}
                    </li>
                  )}
                  {hard && lost > 0 && (
                    <li className="text-danger">
                      Uncommitted changes in {plural(lost, 'file')} will be permanently deleted.
                      This cannot be undone.
                    </li>
                  )}
                  {hard && lost === 0 && <li>Every tracked file will match the target commit.</li>}
                  {!hard && <li>No file contents are lost; your edits stay on disk.</li>}
                  <li>
                    If {branch} was already pushed, the remote will need a force push to match —
                    don’t do that on branches others use.
                  </li>
                </ul>
                {hard && (
                  <label className="mt-1 flex flex-col gap-1">
                    <span>
                      Type <code className="font-mono text-fg">{confirmWord}</code> to confirm.
                    </span>
                    <input
                      autoFocus
                      value={typed}
                      onChange={(e) => setTyped(e.target.value)}
                      aria-label={`Type ${confirmWord} to confirm`}
                      spellCheck={false}
                      className="h-7 rounded-md border border-border-strong bg-surface-raised px-2 font-mono text-xs text-fg focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                    />
                  </label>
                )}
              </div>
            </DialogDescription>
          </div>
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" onClick={() => close(false)} disabled={pending} autoFocus={!hard}>
            Cancel
          </Button>
          <Button
            variant={hard ? 'danger' : 'primary'}
            disabled={!ready}
            loading={pending}
            onClick={() => void go()}
          >
            {hard ? 'Destroy changes and reset' : `Reset (${mode})`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
