import {
  fridayBlameSchema,
  fridayRevisionFileSchema,
  type FridayBlame,
  type FridayRevisionFile,
} from '@jarvis/shared';
import { apiRequest } from '@/api/client';
import { isExternalTarget, type RepoTarget } from '@/api/git';

function query(target: RepoTarget, values: Record<string, string | undefined>): string {
  const params = new URLSearchParams();
  if (target.worktree) params.set('worktree', target.worktree);
  for (const [k, v] of Object.entries(values)) if (v) params.set(k, v);
  return params.toString();
}

/** The file as it is in `rev` (HEAD by default); null content when it is not there. */
export async function fetchRevisionFile(
  target: RepoTarget,
  path: string,
  rev = 'HEAD',
): Promise<FridayRevisionFile> {
  if (isExternalTarget(target)) return { path, rev, content: null, binary: false };
  return apiRequest(`/friday/${target.repoId}/show?${query(target, { path, rev })}`, {
    schema: fridayRevisionFileSchema,
  });
}

/** `git blame` of the file on disk: one entry per line. */
export async function fetchBlame(target: RepoTarget, path: string): Promise<FridayBlame> {
  if (isExternalTarget(target)) return { path, lines: [] };
  return apiRequest(`/friday/${target.repoId}/blame?${query(target, { path })}`, {
    schema: fridayBlameSchema,
  });
}
