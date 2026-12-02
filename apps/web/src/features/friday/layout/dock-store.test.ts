import { beforeEach, describe, expect, it } from 'vitest';
import { toggleChat, toggleTerminal, useDockStore, ZONE_SIZE } from './dock-store';

describe('dock layout', () => {
  beforeEach(() => {
    useDockStore.getState().resetLayout();
    useDockStore.getState().setTerminalOpen(false);
  });

  it('moves panels to the left, right or bottom and shows a moved terminal', () => {
    const s = useDockStore.getState();
    expect(s.zones).toEqual({ side: 'left', chat: 'right', terminal: 'bottom' });
    s.move('side', 'right');
    s.move('terminal', 'left');
    expect(useDockStore.getState().zones).toEqual({
      side: 'right',
      chat: 'right',
      terminal: 'left',
    });
    expect(useDockStore.getState().terminalOpen).toBe(true);
  });

  it('keeps sizes and splits within their limits', () => {
    const s = useDockStore.getState();
    s.setSize('bottom', 5);
    expect(useDockStore.getState().size.bottom).toBe(ZONE_SIZE.bottom.min);
    s.setSize('left', 99_999);
    expect(useDockStore.getState().size.left).toBe(ZONE_SIZE.left.max);
    s.setSplit('left', 2);
    expect(useDockStore.getState().split.left).toBe(0.85);
  });

  it('toggles the terminal and the chat', () => {
    expect(toggleTerminal()).toBe(true);
    expect(toggleTerminal()).toBe(false);
    expect(toggleChat()).toBe(true);
    expect(useDockStore.getState().chatOpen).toBe(true);
    expect(toggleChat()).toBe(false);
  });

  it('ignores a stored layout that names an unknown place (such as top)', async () => {
    localStorage.setItem(
      'stark.friday.layout',
      JSON.stringify({ state: { zones: { side: 'top', terminal: 'right' } }, version: 1 }),
    );
    await useDockStore.persist.rehydrate();
    // A layout saved before the chat existed keeps its places and gains the chat.
    expect(useDockStore.getState().zones).toEqual({
      side: 'left',
      chat: 'right',
      terminal: 'right',
    });
  });
});
