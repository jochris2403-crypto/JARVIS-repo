import type { CopilotStatus } from '@jarvis/shared';
import { create } from 'zustand';

/** Copilot's install and sign-in state, as the server last reported it. */
export const useCopilotStore = create<{
  status: CopilotStatus | null;
  setStatus: (status: CopilotStatus) => void;
}>()((set) => ({
  status: null,
  setStatus: (status) => set({ status }),
}));
