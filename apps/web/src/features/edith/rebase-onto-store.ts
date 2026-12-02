import { create } from 'zustand';

/** Which branch the "Rebase onto…" dialog starts with; `null` when it is closed. */
export const useRebaseOntoDialog = create<{
  open: { ref: string | null } | null;
  show: (ref?: string | null) => void;
  hide: () => void;
}>()((set) => ({
  open: null,
  show: (ref = null) => set({ open: { ref } }),
  hide: () => set({ open: null }),
}));

/** Opens the dialog to rebase the current branch onto another (`git rebase <branch>`). */
export function openRebaseOnto(ref?: string | null) {
  useRebaseOntoDialog.getState().show(ref);
}
