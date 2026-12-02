import type { GitCommit } from '@jarvis/shared';
import { describe, expect, it } from 'vitest';
import { previewPlan, squashGroups, toSteps, type PlanStep } from './rebase-plan';

const commit = (hash: string, subject: string, body = ''): GitCommit => ({
  hash,
  parents: [],
  authorName: 'Tony Stark',
  authorEmail: 'tony@stark.test',
  authorDate: '2026-01-01T00:00:00Z',
  committerName: 'Tony Stark',
  committerDate: '2026-01-01T00:00:00Z',
  subject,
  body,
  refs: [],
});
const A = commit('a', 'Mark I');
const B = commit('b', 'Mark II', 'Flight');
const C = commit('c', 'Mark III');
const D = commit('d', 'Mark IV');

describe('rebase plan', () => {
  it('previews reword, drop and edit', () => {
    const steps: PlanStep[] = [
      { action: 'reword', commit: A, message: 'Mark I: cave build\\n\\nIn a cave' },
      { action: 'drop', commit: B },
      { action: 'edit', commit: C },
    ];
    expect(previewPlan(steps, new Map())).toEqual([
      { subject: 'Mark I: cave build\\n\\nIn a cave'.split('\n')[0], from: ['a'], stops: false },
      { subject: 'Mark III', from: ['c'], stops: true },
    ]);
  });

  it('folds squash and fixup into the commit above and combines messages', () => {
    const steps: PlanStep[] = [
      { action: 'pick', commit: A },
      { action: 'squash', commit: B },
      { action: 'fixup', commit: C },
      { action: 'pick', commit: D },
    ];
    expect(squashGroups(steps)).toEqual(new Map([[0, 2]]));
    const preview = previewPlan(steps, new Map());
    expect(preview.map((r) => r.from)).toEqual([['a', 'b', 'c'], ['d']]);
    // The combined message rides on the group's last member; fixup drops its own message.
    expect(toSteps(steps, new Map())).toEqual([
      { action: 'pick', hash: 'a', message: undefined },
      { action: 'squash', hash: 'b', message: undefined },
      { action: 'fixup', hash: 'c', message: 'Mark I\n\nMark II\n\nFlight' },
      { action: 'pick', hash: 'd', message: undefined },
    ]);
  });

  it('uses an edited group message', () => {
    const steps: PlanStep[] = [
      { action: 'pick', commit: A },
      { action: 'squash', commit: B },
    ];
    const messages = new Map([[0, 'Mark I+II']]);
    expect(previewPlan(steps, messages)[0]!.subject).toBe('Mark I+II');
    expect(toSteps(steps, messages)[1]!.message).toBe('Mark I+II');
  });

  it('a fixup-only group keeps the head message and sends none', () => {
    const steps: PlanStep[] = [
      { action: 'pick', commit: A },
      { action: 'fixup', commit: B },
    ];
    expect(squashGroups(steps).size).toBe(0);
    expect(previewPlan(steps, new Map())[0]!.subject).toBe('Mark I');
    expect(toSteps(steps, new Map()).every((s) => s.message === undefined)).toBe(true);
  });
});
