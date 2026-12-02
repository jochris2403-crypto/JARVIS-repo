import {
  GIT_REBASE_ACTIONS,
  type GitLog,
  type GitRebaseAction,
  type GitRefs,
} from '@jarvis/shared';
import {
  ArrowDown,
  ArrowUp,
  GripVertical,
  ListRestart,
  Play,
  RotateCcw,
  Square,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { fetchLog, fetchRefs, interactiveRebase } from '@/api/git';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';
import { useActiveStatus, useEdithStore } from './edith-store';
import { shortSha } from './model';
import {
  ACTION_INFO,
  defaultGroupMessage,
  fullMessage,
  previewPlan,
  squashGroups,
  toSteps,
  type PlanStep,
} from './rebase-plan';
import { useGitQuery } from './use-git-query';

const ACTION_CLASS: Record<GitRebaseAction, string> = {
  pick: 'text-fg',
  reword: 'text-accent',
  edit: 'text-warning',
  squash: 'text-success',
  fixup: 'text-success',
  drop: 'text-danger line-through',
};

/** git rebase -i, without the editor: arrange the todo list visually, then run it. */
export function RebaseView() {
  const status = useActiveStatus();
  const run = useEdithStore((s) => s.run);
  const handoff = useEdithStore((s) => s.rebaseBase);
  const setHandoff = useEdithStore((s) => s.setRebaseBase);
  // A commit handed over from History becomes the starting base.
  const [chosen, setChosen] = useState<string | null>(() => handoff);
  const [draft, setDraft] = useState<string | null>(null);
  const [autostash, setAutostash] = useState(true);
  const [steps, setSteps] = useState<PlanStep[]>([]);
  const [groupMessages, setGroupMessages] = useState<Map<number, string>>(new Map());
  const [dragging, setDragging] = useState<number | null>(null);
  const [focus, setFocus] = useState(0);

  useEffect(() => {
    if (handoff) setHandoff(null);
  }, [handoff, setHandoff]);

  // The branch's recent first-parent history, so "last N" never reaches past the root commit.
  const recent = useGitQuery<GitLog>((t, signal) =>
    fetchLog(t, { rev: 'HEAD', firstParent: true, limit: 11 }, signal),
  );
  const lastN = (n: number): string | null => {
    const commits = recent.data?.commits ?? [];
    return n < commits.length ? commits[n]!.hash : null;
  };
  const available = Math.max(0, (recent.data?.commits.length ?? 0) - 1);
  const base = chosen ?? lastN(Math.min(5, available));
  const input = draft ?? base ?? '';
  const choose = (rev: string) => {
    setChosen(rev);
    setDraft(null);
  };

  const log = useGitQuery<GitLog>(
    (t, signal) => fetchLog(t, { rev: `${base}..HEAD`, limit: 500 }, signal),
    [base],
    base !== null,
  );
  const refs = useGitQuery<GitRefs>((t, signal) => fetchRefs(t, signal));

  // Start a fresh plan whenever the range's commits change (adjusting state while rendering).
  const commitsKey = log.data?.commits.map((c) => c.hash).join(',') ?? '';
  const [planKey, setPlanKey] = useState('');
  if (planKey !== commitsKey) {
    setPlanKey(commitsKey);
    setSteps(
      [...(log.data?.commits ?? [])].reverse().map((commit) => ({ action: 'pick', commit })),
    );
    setGroupMessages(new Map());
  }

  const merges = log.data?.commits.some((c) => c.parents.length > 1) ?? false;
  const groups = useMemo(() => squashGroups(steps), [steps]);
  const preview = useMemo(() => previewPlan(steps, groupMessages), [steps, groupMessages]);
  const changed = steps.some(
    (s, i) =>
      s.action !== 'pick' ||
      s.commit.hash !== log.data?.commits[log.data.commits.length - 1 - i]?.hash,
  );
  const firstKept = steps.find((s) => s.action !== 'drop');
  const invalid = firstKept && (firstKept.action === 'squash' || firstKept.action === 'fixup');

  const update = (i: number, patch: Partial<PlanStep>) => {
    setSteps((s) => s.map((step, k) => (k === i ? { ...step, ...patch } : step)));
    setGroupMessages(new Map());
  };
  const move = (from: number, to: number) => {
    if (to < 0 || to >= steps.length || from === to) return;
    setSteps((s) => {
      const next = [...s];
      const [item] = next.splice(from, 1);
      next.splice(to, 0, item!);
      return next;
    });
    setGroupMessages(new Map());
    setFocus(to);
    // Keep keyboard focus on the row that moved.
    requestAnimationFrame(() =>
      document.querySelector<HTMLElement>(`[data-step="${to}"]`)?.focus(),
    );
  };

  const start = () =>
    base &&
    void run(
      (t) => interactiveRebase(t, { base, steps: toSteps(steps, groupMessages), autostash }),
      { success: 'History rewritten', stopped: 'Rebase paused for you' },
    );

  const presets = [
    ...(status?.upstream ? [{ label: status.upstream, rev: status.upstream }] : []),
    ...(refs.data?.branches
      .filter((b) => !b.head)
      .slice(0, 4)
      .map((b) => ({ label: b.name, rev: b.name })) ?? []),
  ];

  if (status?.operation === 'rebase') {
    return (
      <EmptyState
        icon={ListRestart}
        title={`Rebase in progress — step ${status.rebase?.step ?? '?'} of ${status.rebase?.total ?? '?'}`}
        description={
          status.rebase?.stoppedAt
            ? `Stopped at ${shortSha(status.rebase.stoppedAt)} “${status.rebase.stoppedSubject ?? ''}”. Make your changes (amend from Changes), resolve any conflicts, then Continue from the banner above — or Abort to put everything back.`
            : 'Resolve the conflicts in Changes, then Continue from the banner above — or Abort to put everything back.'
        }
        className="mt-20"
      />
    );
  }

  return (
    <div className="flex h-full min-h-0">
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex flex-wrap items-center gap-2 border-b border-border bg-surface px-3 py-2">
          <span className="text-xs text-fg-muted">Rewrite the commits after</span>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (input.trim()) choose(input.trim());
            }}
            className="flex items-center gap-1.5"
          >
            <Input
              aria-label="Base revision"
              value={input}
              onChange={(e) => setDraft(e.target.value)}
              className="h-7 w-48 font-mono text-xs"
              spellCheck={false}
            />
            <Button size="xs" type="submit">
              Load
            </Button>
          </form>
          {[3, 5, 10].map((n) => (
            <Button
              key={n}
              size="xs"
              variant="ghost"
              disabled={n > available}
              title={n > available ? `This branch has only ${available + 1} commits` : undefined}
              onClick={() => choose(`HEAD~${n}`)}
            >
              last {n}
            </Button>
          ))}
          {presets.map((p) => (
            <Button
              key={p.rev}
              size="xs"
              variant="ghost"
              className="font-mono"
              onClick={() => choose(p.rev)}
            >
              since {p.label}
            </Button>
          ))}
        </div>

        <div className="min-h-0 flex-1 overflow-auto p-3">
          {base === null && recent.data ? (
            <EmptyState
              icon={ListRestart}
              title="Nothing to rewrite yet"
              description="This branch has a single commit. Make a few more, then come back to reorder, squash or reword them."
              className="mt-12"
            />
          ) : log.loading && !log.data ? (
            <div className="flex items-center gap-2 text-xs text-fg-muted">
              <Spinner className="size-3.5" /> Reading commits…
            </div>
          ) : log.error ? (
            <p className="text-xs text-danger">{log.error}</p>
          ) : steps.length === 0 ? (
            <EmptyState
              icon={ListRestart}
              title="No commits after that base"
              description="Choose an older base, e.g. HEAD~10, or a branch your work started from."
              className="mt-12"
            />
          ) : (
            <>
              {merges && (
                <p className="mb-2 rounded-md bg-warning-muted px-3 py-2 text-xs text-warning">
                  This range contains merge commits. Interactive rebase here works on linear history
                  only — choose a base after the last merge.
                </p>
              )}
              <p className="mb-2 text-2xs text-fg-subtle">
                Oldest at the top, as git applies them. Drag rows (or use ↑/↓ and Alt+↑/↓) to
                reorder; keys p r e s f d set the action of the focused row.
              </p>
              <ol
                className="flex flex-col gap-1"
                onKeyDown={(e) => {
                  const target = e.target as HTMLElement;
                  if (target.closest('textarea, input, select')) return;
                  const action = GIT_REBASE_ACTIONS.find((a) => ACTION_INFO[a].key === e.key);
                  if (action) {
                    e.preventDefault();
                    update(focus, { action });
                  } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                    e.preventDefault();
                    const to = focus + (e.key === 'ArrowDown' ? 1 : -1);
                    if (e.altKey) move(focus, to);
                    else {
                      const next = Math.max(0, Math.min(steps.length - 1, to));
                      setFocus(next);
                      document.querySelector<HTMLElement>(`[data-step="${next}"]`)?.focus();
                    }
                  }
                }}
              >
                {steps.map((step, i) => {
                  const groupEnd = groups.get(i);
                  return (
                    <li
                      key={step.commit.hash}
                      tabIndex={0}
                      data-step={i}
                      onFocus={() => setFocus(i)}
                      draggable
                      onDragStart={() => setDragging(i)}
                      onDragOver={(e) => e.preventDefault()}
                      onDrop={() => {
                        if (dragging !== null) move(dragging, i);
                        setDragging(null);
                      }}
                      onDragEnd={() => setDragging(null)}
                      className={cn(
                        'rounded-md border bg-surface px-2 py-1.5 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
                        dragging === i ? 'opacity-40' : '',
                        step.action === 'squash' || step.action === 'fixup'
                          ? 'ml-6 border-success/40'
                          : 'border-border',
                        step.action === 'drop' && 'opacity-60',
                      )}
                    >
                      <div className="flex items-center gap-2">
                        <GripVertical
                          className="size-3.5 shrink-0 cursor-grab text-fg-subtle"
                          aria-hidden
                        />
                        <select
                          aria-label={`Action for ${shortSha(step.commit.hash)}`}
                          value={step.action}
                          onChange={(e) => update(i, { action: e.target.value as GitRebaseAction })}
                          className={cn(
                            'h-6 rounded-sm border border-border-strong bg-surface-raised px-1 font-mono text-2xs font-semibold',
                            ACTION_CLASS[step.action],
                          )}
                          title={ACTION_INFO[step.action].hint}
                        >
                          {GIT_REBASE_ACTIONS.map((a) => (
                            <option key={a} value={a}>
                              {a}
                            </option>
                          ))}
                        </select>
                        <code className="font-mono text-2xs text-fg-subtle">
                          {shortSha(step.commit.hash)}
                        </code>
                        <span
                          className={cn(
                            'min-w-0 flex-1 truncate text-xs',
                            ACTION_CLASS[step.action],
                          )}
                        >
                          {step.commit.subject}
                        </span>
                        <span className="hidden text-2xs text-fg-subtle md:inline">
                          {ACTION_INFO[step.action].hint}
                        </span>
                        <Button
                          size="icon-xs"
                          variant="ghost"
                          aria-label="Move up"
                          disabled={i === 0}
                          onClick={() => move(i, i - 1)}
                        >
                          <ArrowUp />
                        </Button>
                        <Button
                          size="icon-xs"
                          variant="ghost"
                          aria-label="Move down"
                          disabled={i === steps.length - 1}
                          onClick={() => move(i, i + 1)}
                        >
                          <ArrowDown />
                        </Button>
                      </div>
                      {step.action === 'reword' && (
                        <Textarea
                          aria-label={`New message for ${shortSha(step.commit.hash)}`}
                          value={step.message ?? fullMessage(step.commit)}
                          onChange={(e) => update(i, { message: e.target.value })}
                          rows={2}
                          className="mt-1.5 font-mono text-2xs"
                        />
                      )}
                      {groupEnd !== undefined && (
                        <div className="mt-1.5">
                          <p className="mb-1 text-2xs text-success">
                            Message of the combined commit (rows {i + 1}–{groupEnd + 1})
                          </p>
                          <Textarea
                            aria-label="Combined commit message"
                            value={groupMessages.get(i) ?? defaultGroupMessage(steps, i, groupEnd)}
                            onChange={(e) =>
                              setGroupMessages(new Map(groupMessages).set(i, e.target.value))
                            }
                            rows={3}
                            className="font-mono text-2xs"
                          />
                        </div>
                      )}
                    </li>
                  );
                })}
              </ol>
            </>
          )}
        </div>
      </div>

      <aside className="flex w-80 shrink-0 flex-col border-l border-border bg-surface">
        <div className="border-b border-border px-3 py-2">
          <h2 className="text-xs font-semibold text-fg">Resulting history</h2>
          <p className="text-2xs text-fg-subtle">
            {steps.length} commit{steps.length === 1 ? '' : 's'} → {preview.length}
          </p>
        </div>
        <ol className="min-h-0 flex-1 overflow-auto p-2">
          {[...preview].reverse().map((r, i) => (
            <li
              key={`${r.from.join('-')}-${i}`}
              className="flex items-start gap-2 rounded-md px-2 py-1.5 text-xs"
            >
              <span
                className={cn(
                  'mt-1 size-2 shrink-0 rounded-full',
                  r.stops ? 'bg-warning' : r.from.length > 1 ? 'bg-success' : 'bg-accent',
                )}
              />
              <span className="min-w-0">
                <span className="block truncate text-fg">{r.subject}</span>
                <span className="block font-mono text-2xs text-fg-subtle">
                  {r.from.map(shortSha).join(' + ')}
                  {r.stops && ' · stops for editing'}
                </span>
              </span>
            </li>
          ))}
          <li className="flex items-center gap-2 px-2 py-1.5 font-mono text-2xs text-fg-subtle">
            <Square className="size-2" />{' '}
            {base && /^[0-9a-f]{40}$/.test(base) ? shortSha(base) : base}
          </li>
        </ol>
        <div className="flex flex-col gap-2 border-t border-border p-3">
          <label className="flex items-center gap-1.5 text-2xs text-fg-muted">
            <Checkbox checked={autostash} onChange={(e) => setAutostash(e.target.checked)} /> Stash
            my uncommitted changes during the rebase
          </label>
          {invalid && (
            <p className="text-2xs text-danger">
              The first kept commit can’t be squashed or fixed up — there is nothing above it.
            </p>
          )}
          <p className="text-2xs text-fg-subtle">
            Rewritten commits get new ids. Don’t rewrite commits others already pulled.
          </p>
          <div className="flex gap-2">
            <Button
              size="sm"
              variant="ghost"
              disabled={!changed}
              onClick={() => {
                setSteps(
                  [...(log.data?.commits ?? [])]
                    .reverse()
                    .map((commit) => ({ action: 'pick', commit })),
                );
                setGroupMessages(new Map());
              }}
            >
              <RotateCcw /> Reset
            </Button>
            <Button
              size="sm"
              variant="primary"
              className="flex-1"
              disabled={!steps.length || merges || !!invalid || !changed}
              onClick={start}
            >
              <Play /> Start rebase
            </Button>
          </div>
        </div>
      </aside>
    </div>
  );
}
