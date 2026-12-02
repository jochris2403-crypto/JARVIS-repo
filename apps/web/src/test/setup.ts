import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach, beforeEach, vi } from 'vitest';
import { preloadAllWorkspaces } from '@/app/lazy-workspaces';
import { resetExplorerStore } from '@/features/explorer/explorer-store';
import { useAuthStore } from '@/stores/auth-store';

// Workspaces are code-split; load them up front so tests render them synchronously.
await preloadAllWorkspaces();

// Most tests exercise the signed-in app; auth tests reset this themselves.
beforeEach(() => {
  useAuthStore.setState({ status: 'signed-in', authRequired: false, username: null, error: null });
  resetExplorerStore();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

// jsdom lacks these browser APIs, which Radix, cmdk and the theme hook rely on.
if (!window.matchMedia) {
  window.matchMedia = (query: string) =>
    ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      addListener: () => undefined,
      removeListener: () => undefined,
      dispatchEvent: () => false,
    }) as MediaQueryList;
}

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
globalThis.ResizeObserver ??= ResizeObserverStub as unknown as typeof ResizeObserver;
Element.prototype.scrollIntoView ??= () => undefined;
