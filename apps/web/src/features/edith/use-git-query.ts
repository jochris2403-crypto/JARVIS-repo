import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { RepoTarget } from '@/api/git';
import { errorMessage } from '@/lib/errors';
import { selectTarget, useEdithStore } from './edith-store';

export interface GitQuery<T> {
  data: T | null;
  error: string | null;
  loading: boolean;
  reload: () => void;
}

interface Settled<T> {
  /** Which request this answers; a different current request means "loading". */
  request: string;
  /** Which repository/worktree the data belongs to (kept on screen while reloading). */
  key: string;
  data: T | null;
  error: string | null;
}

/**
 * Loads something about the active repository and reloads it whenever the
 * repository changes (any command bumps the store's version), the target
 * changes, or `deps` change. Stale responses are dropped; the previous data
 * stays on screen while the same repository reloads.
 */
export function useGitQuery<T>(
  load: (target: RepoTarget, signal: AbortSignal) => Promise<T>,
  deps: readonly unknown[] = [],
  enabled = true,
): GitQuery<T> {
  const repoId = useEdithStore((s) => s.activeRepoId);
  const worktree = useEdithStore((s) =>
    s.activeRepoId ? (s.worktreeByRepo[s.activeRepoId] ?? null) : null,
  );
  const version = useEdithStore((s) => s.version);
  const [nonce, setNonce] = useState(0);
  const [settled, setSettled] = useState<Settled<T>>({
    request: '',
    key: '',
    data: null,
    error: null,
  });
  const loadRef = useRef(load);
  useLayoutEffect(() => {
    loadRef.current = load;
  });
  const key = `${repoId}:${worktree ?? ''}`;
  const request = JSON.stringify([key, version, nonce, ...deps]);

  useEffect(() => {
    if (!enabled) return;
    const target = selectTarget(useEdithStore.getState());
    if (!target) return;
    const controller = new AbortController();
    loadRef.current(target, controller.signal).then(
      (data) => {
        if (!controller.signal.aborted) setSettled({ request, key, data, error: null });
      },
      (error: unknown) => {
        if (!controller.signal.aborted) {
          setSettled((s) => ({
            request,
            key,
            data: s.key === key ? s.data : null,
            error: errorMessage(error),
          }));
        }
      },
    );
    return () => controller.abort();
  }, [request, key, enabled]);

  const reload = useCallback(() => setNonce((n) => n + 1), []);
  const sameRepo = settled.key === key;
  return {
    data: sameRepo ? settled.data : null,
    error: sameRepo && settled.request === request ? settled.error : null,
    loading: enabled && settled.request !== request,
    reload,
  };
}
