import type { GitStatusCode, GitStatusEntry } from '@jarvis/shared';
import { useMemo } from 'react';
import { useActiveStatus } from '../edith/edith-store';

/** The one-letter change a file shows: conflict, untracked, else the unstaged change, else the staged one. */
export function entryCode(e: GitStatusEntry): GitStatusCode | null {
  if (e.kind === 'conflict') return 'U';
  if (e.kind === 'untracked') return '?';
  if (e.worktree !== '.') return e.worktree;
  if (e.index !== '.') return e.index;
  return null;
}

/** Path → change badge for every changed file of the current repository. */
export function useFileStatus(): Map<string, GitStatusCode> {
  const status = useActiveStatus();
  return useMemo(() => {
    const map = new Map<string, GitStatusCode>();
    for (const e of status?.entries ?? []) {
      const code = entryCode(e);
      if (code) map.set(e.path, code);
    }
    return map;
  }, [status]);
}
