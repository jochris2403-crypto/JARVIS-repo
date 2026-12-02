import type { GitCommit, GitRebaseAction, GitRebaseStep } from '@jarvis/shared';

export interface PlanStep {
  action: GitRebaseAction;
  commit: GitCommit;
  /** User-edited message: for reword, or for a squash group (kept on the group's last member). */
  message?: string;
}

export const ACTION_INFO: Record<GitRebaseAction, { key: string; label: string; hint: string }> = {
  pick: { key: 'p', label: 'Pick', hint: 'Keep the commit as it is' },
  reword: { key: 'r', label: 'Reword', hint: 'Keep it, with a new message' },
  edit: { key: 'e', label: 'Edit', hint: 'Stop after applying it, so you can amend it' },
  squash: { key: 's', label: 'Squash', hint: 'Fold into the commit above, combining messages' },
  fixup: { key: 'f', label: 'Fixup', hint: 'Fold into the commit above, discarding this message' },
  drop: { key: 'd', label: 'Drop', hint: 'Remove the commit' },
};

export const fullMessage = (c: GitCommit) => (c.body ? `${c.subject}\n\n${c.body}` : c.subject);

const folds = (a: GitRebaseAction) => a === 'squash' || a === 'fixup';

/** Index of the last member of each fold group that contains a squash, keyed by the group's head. */
export function squashGroups(steps: readonly PlanStep[]): Map<number, number> {
  const groups = new Map<number, number>();
  let head = -1;
  let hasSquash = false;
  const close = (end: number) => {
    if (head >= 0 && hasSquash) groups.set(head, end);
  };
  let last = -1;
  steps.forEach((s, i) => {
    if (s.action === 'drop') return;
    if (folds(s.action) && head >= 0) {
      if (s.action === 'squash') hasSquash = true;
      last = i;
    } else {
      close(last);
      head = i;
      last = i;
      hasSquash = false;
    }
  });
  close(last);
  return groups;
}

/** Default message of a squash group: every member's message, as git would combine them. */
export function defaultGroupMessage(steps: readonly PlanStep[], head: number, end: number): string {
  const parts: string[] = [];
  for (let i = head; i <= end; i++) {
    const s = steps[i]!;
    if (s.action === 'drop' || s.action === 'fixup') continue;
    parts.push(
      s.action === 'reword' && s.message !== undefined ? s.message : fullMessage(s.commit),
    );
  }
  return parts.join('\n\n');
}

export interface ResultCommit {
  subject: string;
  from: string[];
  stops: boolean;
}

/** The history the plan produces, oldest first. */
export function previewPlan(
  steps: readonly PlanStep[],
  groupMessages: Map<number, string>,
): ResultCommit[] {
  const out: ResultCommit[] = [];
  const groups = squashGroups(steps);
  steps.forEach((s, i) => {
    if (s.action === 'drop') return;
    if (folds(s.action) && out.length) {
      out[out.length - 1]!.from.push(s.commit.hash);
      return;
    }
    const message = groups.has(i)
      ? (groupMessages.get(i) ?? defaultGroupMessage(steps, i, groups.get(i)!))
      : s.action === 'reword' && s.message !== undefined
        ? s.message
        : s.commit.subject;
    out.push({
      subject: message.split('\n')[0] ?? '',
      from: [s.commit.hash],
      stops: s.action === 'edit',
    });
  });
  return out;
}

/** The steps sent to the server; group messages ride on each group's last member. */
export function toSteps(
  steps: readonly PlanStep[],
  groupMessages: Map<number, string>,
): GitRebaseStep[] {
  const groups = squashGroups(steps);
  const messageAt = new Map<number, string>();
  for (const [head, end] of groups) {
    messageAt.set(end, groupMessages.get(head) ?? defaultGroupMessage(steps, head, end));
  }
  return steps.map((s, i) => ({
    action: s.action,
    hash: s.commit.hash,
    message:
      messageAt.get(i) ??
      (s.action === 'reword' ? (s.message ?? fullMessage(s.commit)) : undefined),
  }));
}
