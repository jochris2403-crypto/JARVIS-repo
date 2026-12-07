import { isExternalTarget, type RepoTarget } from '@/api/git';
import { notify } from '@/lib/notify';
import { keyOf, selectFridayTarget, useEdithStore } from '../edith/edith-store';
import { onBufferSaved, useFridayStore, type Buffer } from '../friday/friday-store';
import { sendZoho } from './zoho-client';
import { names } from '@/lib/names';

/**
 * Tells Zoho Services what happens in the editor (a file opened, saved, became active),
 * as VS Code tells its extensions, with absolute paths, and opens the files it asks for.
 */

const join = (root: string, rel: string) => `${root.replace(/[\\/]+$/, '')}/${rel}`;

/** The folder a repository target is checked out in. */
export function rootOf(target: RepoTarget | null): string | null {
  if (!target) return null;
  if (target.worktree) return target.worktree;
  return useEdithStore.getState().repos.find((r) => r.id === target.repoId)?.path ?? null;
}

export function absolutePath(buffer: Pick<Buffer, 'target' | 'path'>): string | null {
  if (isExternalTarget(buffer.target)) return buffer.path;
  const root = rootOf(buffer.target);
  return root ? join(root, buffer.path) : null;
}

const inside = (file: string, root: string) => {
  const r = root.replace(/[\\/]+$/, '');
  return file === r || file.startsWith(`${r}/`) || file.startsWith(`${r}\\`);
};
const relative = (file: string, root: string) =>
  file.slice(root.replace(/[\\/]+$/, '').length + 1).replace(/\\/g, '/');

/**
 * Opens an absolute path: in the current repository (or worktree) when it is inside it,
 * else in the repository that holds it (switching to it).
 */
export async function openAbsolute(file: string, line?: number, column?: number): Promise<boolean> {
  const edith = useEdithStore.getState();
  const current = selectFridayTarget(edith);
  const at =
    line !== undefined
      ? { line: line + 1, ...(column !== undefined ? { column: column + 1 } : {}) }
      : undefined;
  const currentRoot = rootOf(current);
  if (currentRoot && inside(file, currentRoot)) {
    await useFridayStore.getState().open(relative(file, currentRoot), at);
    return true;
  }
  const holder = [...edith.repos]
    .filter((r) => r.available && inside(file, r.path))
    .sort((a, b) => b.path.length - a.path.length)[0];
  if (!holder) {
    // A deployment's files, a Mercurial project: opened by absolute path.
    if (!current) {
      notify('info', `Add a repository in ${names().module('edith')} first to open files`, {
        description: file,
      });
      return false;
    }
    await useFridayStore.getState().open(file, at, { external: true });
    return true;
  }
  edith.selectFor('friday', holder.id);
  if (edith.worktreeByRepo[holder.id]) useEdithStore.getState().selectWorktree(null);
  await useFridayStore.getState().open(relative(file, holder.path), at);
  return true;
}

let lastActive: string | null | undefined;
let lastFolder: string | null | undefined;
let known = new Set<string>();

function activeBuffer(): Buffer | null {
  const s = useFridayStore.getState();
  const key = keyOf(selectFridayTarget(useEdithStore.getState()));
  const id = key ? s.active[key] : null;
  return id ? (s.buffers[id] ?? null) : null;
}

function report() {
  // The selected repository (or worktree): where Zoho Services clones new projects.
  const folder = rootOf(selectFridayTarget(useEdithStore.getState()));
  if (folder !== lastFolder) {
    lastFolder = folder;
    sendZoho({ t: 'workspace', folder });
  }
  const s = useFridayStore.getState();
  const now = new Set<string>();
  for (const buffer of Object.values(s.buffers)) {
    if (buffer.status !== 'ready') continue;
    now.add(buffer.id);
    if (!known.has(buffer.id)) {
      const file = absolutePath(buffer);
      if (file) sendZoho({ t: 'editor', event: 'open', path: file });
    }
  }
  known = now;
  const active = activeBuffer();
  const activePath = active?.status === 'ready' ? absolutePath(active) : null;
  if (activePath !== lastActive) {
    lastActive = activePath;
    sendZoho({ t: 'editor', event: 'active', path: activePath });
  }
}

/** Starts reporting editor events; returns the stop function. */
export function startZohoEditorBridge(): () => void {
  lastActive = undefined;
  lastFolder = undefined;
  known = new Set();
  report();
  const stopFriday = useFridayStore.subscribe(report);
  const stopEdith = useEdithStore.subscribe((s, prev) => {
    if (
      s.fridayRepoId !== prev.fridayRepoId ||
      s.worktreeByRepo !== prev.worktreeByRepo ||
      s.repos !== prev.repos
    )
      report();
  });
  const stopSave = onBufferSaved((buffer) => {
    const file = absolutePath(buffer);
    if (file) sendZoho({ t: 'editor', event: 'save', path: file });
  });
  return () => {
    stopFriday();
    stopEdith();
    stopSave();
  };
}

/** The absolute path of the file in the editor now (for diagnostics). */
export function activeAbsolutePath(): string | null {
  const active = activeBuffer();
  return active ? absolutePath(active) : null;
}
