import type { GitDiffFile, IdeTarget } from '@jarvis/shared';
import { create } from 'zustand';

/** A change Claude Code proposes, waiting for the user. */
export interface ProposedChange {
  id: number;
  title: string;
  target: IdeTarget;
  path: string;
  isNew: boolean;
  file: GitDiffFile;
  contents: string;
}

interface ClaudeState {
  /** The browser's link to the bridge. */
  link: 'off' | 'connecting' | 'open';
  /** Claude Code sessions connected to F.R.I.D.A.Y. */
  clients: number;
  /** Changes to review, oldest first. */
  proposals: ProposedChange[];
  setLink: (link: ClaudeState['link']) => void;
  setClients: (clients: number) => void;
  propose: (change: ProposedChange) => void;
  dismiss: (id: number) => void;
}

export const useClaudeStore = create<ClaudeState>()((set) => ({
  link: 'off',
  clients: 0,
  proposals: [],
  setLink: (link) => set({ link }),
  setClients: (clients) => set({ clients }),
  propose: (change) =>
    set((s) => ({ proposals: [...s.proposals.filter((p) => p.id !== change.id), change] })),
  dismiss: (id) => set((s) => ({ proposals: s.proposals.filter((p) => p.id !== id) })),
}));
