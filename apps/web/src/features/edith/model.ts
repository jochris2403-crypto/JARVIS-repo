import type {
  GitDiffFile,
  GitDiffHunk,
  GitDiffLine,
  GitStatus,
  GitStatusCode,
  GitStatusEntry,
} from '@jarvis/shared';

/** The groups the Changes view and the status board show. */
export interface StatusGroups {
  conflicts: GitStatusEntry[];
  /** Changes in the index (what the next commit will contain). */
  staged: GitStatusEntry[];
  /** Tracked files changed in the working tree but not staged. */
  unstaged: GitStatusEntry[];
  untracked: GitStatusEntry[];
}

export function groupStatus(status: GitStatus | null): StatusGroups {
  const groups: StatusGroups = { conflicts: [], staged: [], unstaged: [], untracked: [] };
  if (!status) return groups;
  for (const entry of status.entries) {
    if (entry.kind === 'conflict') groups.conflicts.push(entry);
    else if (entry.kind === 'untracked') groups.untracked.push(entry);
    else {
      if (entry.index !== '.') groups.staged.push(entry);
      if (entry.worktree !== '.') groups.unstaged.push(entry);
    }
  }
  const byPath = (a: GitStatusEntry, b: GitStatusEntry) => a.path.localeCompare(b.path);
  groups.conflicts.sort(byPath);
  groups.staged.sort(byPath);
  groups.unstaged.sort(byPath);
  groups.untracked.sort(byPath);
  return groups;
}

export type ChangeTone = 'success' | 'warning' | 'danger' | 'accent' | 'neutral';

export const CODE_LABEL: Record<GitStatusCode, string> = {
  '.': 'Unchanged',
  M: 'Modified',
  T: 'Type changed',
  A: 'Added',
  D: 'Deleted',
  R: 'Renamed',
  C: 'Copied',
  U: 'Conflict',
  '?': 'Untracked',
  '!': 'Ignored',
};

export const CODE_TONE: Record<GitStatusCode, ChangeTone> = {
  '.': 'neutral',
  M: 'warning',
  T: 'warning',
  A: 'success',
  D: 'danger',
  R: 'accent',
  C: 'accent',
  U: 'danger',
  '?': 'success',
  '!': 'neutral',
};

/** Who changed a conflicted file, from its two-letter code. */
export const CONFLICT_LABEL: Record<string, string> = {
  DD: 'Deleted by both',
  AU: 'Added by us',
  UD: 'Deleted by them',
  UA: 'Added by them',
  DU: 'Deleted by us',
  AA: 'Added by both',
  UU: 'Both modified',
};

export function splitPath(path: string): { dir: string; name: string } {
  const trimmed = path.endsWith('/') ? path.slice(0, -1) : path;
  const slash = trimmed.lastIndexOf('/');
  return slash < 0
    ? { dir: '', name: path }
    : { dir: trimmed.slice(0, slash + 1), name: path.slice(slash + 1) };
}

export const shortSha = (sha: string | null | undefined) => (sha ? sha.slice(0, 7) : '');

// ── Patches for partial staging ─────────────────────────────────────────────

function lineText(type: 'context' | 'add' | 'del', content: string) {
  return `${type === 'add' ? '+' : type === 'del' ? '-' : ' '}${content}`;
}

/**
 * A patch containing one hunk of a file, for `git apply`. With `selected`, only
 * those line indexes are applied: unselected additions are dropped and
 * unselected deletions become context (the classic "stage lines" recipe).
 * `reverse` builds it for reverse application (unstaging, discarding), where
 * the roles of unselected lines swap.
 */
export function buildHunkPatch(
  file: GitDiffFile,
  hunk: GitDiffHunk,
  selected?: ReadonlySet<number>,
  reverse = false,
): string {
  const out: string[] = [];
  let oldCount = 0;
  let newCount = 0;
  hunk.lines.forEach((line, i) => {
    if (line.type === 'note') {
      out.push(line.content);
      return;
    }
    const picked = !selected || selected.has(i);
    if (line.type === 'context') {
      out.push(lineText('context', line.content));
      oldCount++;
      newCount++;
    } else if (line.type === 'add') {
      if (picked) {
        out.push(lineText('add', line.content));
        newCount++;
      } else if (reverse) {
        // Applied in reverse against a file that already has this line: keep it as context.
        out.push(lineText('context', line.content));
        oldCount++;
        newCount++;
      }
    } else {
      if (picked) {
        out.push(lineText('del', line.content));
        oldCount++;
      } else if (!reverse) {
        out.push(lineText('context', line.content));
        oldCount++;
        newCount++;
      }
    }
  });
  const header = `@@ -${hunk.oldStart},${oldCount} +${hunk.newStart},${newCount} @@`;
  return [...patchHeader(file), header, ...out].join('\n') + '\n';
}

/** The file header lines `git apply` needs (`diff --git`, `---`, `+++`, modes). */
function patchHeader(file: GitDiffFile): string[] {
  const lines = file.headerLines.filter((l) => !l.startsWith('index '));
  const hasMinus = lines.some((l) => l.startsWith('--- '));
  if (!hasMinus) {
    lines.push(`--- ${file.oldPath ? `a/${file.oldPath}` : '/dev/null'}`);
    lines.push(`+++ ${file.newPath ? `b/${file.newPath}` : '/dev/null'}`);
  }
  return lines;
}

/** Whether a hunk line can be picked for line staging. */
export const isChangeLine = (type: string) => type === 'add' || type === 'del';

export type SplitRow =
  { kind: 'note'; index: number } | { kind: 'pair'; left: number | null; right: number | null };

/** Pairs lines for side-by-side display: context on both sides, a run of deletions beside the additions that follow it. */
export function pairLines(lines: readonly GitDiffLine[]): SplitRow[] {
  const rows: SplitRow[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (line.type === 'note') {
      rows.push({ kind: 'note', index: i++ });
    } else if (line.type === 'context') {
      rows.push({ kind: 'pair', left: i, right: i });
      i++;
    } else {
      const dels: number[] = [];
      const adds: number[] = [];
      while (i < lines.length && lines[i]!.type === 'del') dels.push(i++);
      while (i < lines.length && lines[i]!.type === 'add') adds.push(i++);
      for (let k = 0; k < Math.max(dels.length, adds.length); k++) {
        rows.push({ kind: 'pair', left: dels[k] ?? null, right: adds[k] ?? null });
      }
    }
  }
  return rows;
}
