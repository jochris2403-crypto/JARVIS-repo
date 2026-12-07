import { describe, expect, it } from 'vitest';
import { EDITH_TABS, EDITH_VIEWS, edithTabOf, edithTabViews, MODULES } from './modules.js';

describe('modules', () => {
  it('lists the modules in display order, F.R.I.D.A.Y. first', () => {
    expect(MODULES.map((m) => m.shortName)).toEqual([
      'FRIDAY',
      'EDITH',
      'VERONICA',
      'HOMER',
      'KAREN',
    ]);
  });

  it('groups every E.D.I.T.H. view into one of four tabs', () => {
    expect(EDITH_TABS.map((t) => t.label)).toEqual([
      'Suit-Up',
      'Black Box',
      'Multiverse',
      'Armory',
    ]);
    expect(EDITH_TABS.map((t) => t.shortcut)).toEqual(['1', '2', '3', '4']);
    for (const tab of EDITH_TABS) expect(edithTabViews(tab.id)[0]!.id).toBe(tab.id);
    expect(EDITH_VIEWS).toHaveLength(10);
    expect(edithTabViews('history').map((v) => v.label)).toEqual([
      'History',
      'Diff',
      'Reset',
      'Interactive Rebase',
    ]);
    expect(edithTabOf('conflicts')).toBe('changes');
    expect(edithTabOf('worktrees')).toBe('branches');
  });
});
