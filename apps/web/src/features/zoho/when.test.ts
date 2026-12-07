import { describe, expect, it } from 'vitest';
import { evaluateWhen } from './when';

describe('evaluateWhen', () => {
  const ctx = { view: 'deploymentView', viewItem: 'Context:File' };
  it('compares and matches', () => {
    expect(evaluateWhen('view == deploymentView', ctx)).toBe(true);
    expect(evaluateWhen('view == other', ctx)).toBe(false);
    expect(evaluateWhen('view == deploymentView && viewItem == "Context:File"', ctx)).toBe(true);
    expect(
      evaluateWhen('view == deploymentView && viewItem =~ /Context:Folder|Context:Project/', ctx),
    ).toBe(false);
    expect(evaluateWhen('viewItem =~ /Context:File|Context:Folder/', ctx)).toBe(true);
    expect(evaluateWhen('!(view == x) || false', ctx)).toBe(true);
    expect(evaluateWhen(undefined, ctx)).toBe(true);
    expect(evaluateWhen('false', ctx)).toBe(false);
  });
});
