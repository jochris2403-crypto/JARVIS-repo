import type { ReactNode } from 'react';
import { create } from 'zustand';

/** What the Output panel shows: an output channel, the debug console or the problems list. */
export type OutputTab =
  | { kind: 'channel'; channel: string }
  | { kind: 'debug' }
  | { kind: 'problems' }
  /** Java search results (references, implementations) and call / type hierarchies. */
  | { kind: 'references' }
  | { kind: 'hierarchy' };

interface OutputState {
  tab: OutputTab;
  show: (tab: OutputTab) => void;
}

export const useOutputStore = create<OutputState>()((set) => ({
  tab: { kind: 'channel', channel: 'Zoho Services' },
  show: (tab) => set({ tab }),
}));

/** Extra tabs other features add (the debug console). */
export const extraTabs: { id: OutputTab['kind']; label: string; render: () => ReactNode }[] = [];
export function registerOutputTab(tab: (typeof extraTabs)[number]) {
  if (!extraTabs.some((t) => t.id === tab.id)) extraTabs.push(tab);
}
