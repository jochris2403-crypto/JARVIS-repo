import type { GitDiffFile } from '@jarvis/shared';

/** What the Diff view compares, kept in the URL (`/edith/diff?source=commit&commit=abc`). */
export type DiffSource = 'worktree' | 'unstaged' | 'staged' | 'commit' | 'range';

export const DIFF_SOURCES: readonly { value: DiffSource; label: string }[] = [
  { value: 'worktree', label: 'Uncommitted' },
  { value: 'unstaged', label: 'Unstaged' },
  { value: 'staged', label: 'Staged' },
  { value: 'commit', label: 'Commit' },
  { value: 'range', label: 'Compare' },
];

export type DiffContext = '0' | '3' | '10' | '25' | 'file';

export const DIFF_CONTEXTS: readonly { value: DiffContext; label: string; lines: number }[] = [
  { value: '0', label: 'Changes only', lines: 0 },
  { value: '3', label: '3 lines', lines: 3 },
  { value: '10', label: '10 lines', lines: 10 },
  { value: '25', label: '25 lines', lines: 25 },
  // git shows the whole file when the context is larger than it.
  { value: 'file', label: 'Whole file', lines: 1_000_000 },
];

export const STATUS_FILTERS = ['added', 'modified', 'deleted', 'renamed'] as const;
export type StatusFilter = (typeof STATUS_FILTERS)[number];

export interface DiffSpec {
  source: DiffSource;
  commit: string;
  from: string;
  to: string;
  mergeBase: boolean;
}

const SOURCES = new Set<string>(DIFF_SOURCES.map((s) => s.value));

export function readDiffParams(params: URLSearchParams): DiffSpec {
  const source = params.get('source') ?? '';
  return {
    source: SOURCES.has(source) ? (source as DiffSource) : 'worktree',
    commit: params.get('commit') ?? '',
    from: params.get('from') ?? '',
    to: params.get('to') ?? '',
    mergeBase: params.get('mb') === '1',
  };
}

export function diffParams(spec: DiffSpec): URLSearchParams {
  const params = new URLSearchParams({ source: spec.source });
  if (spec.source === 'commit' && spec.commit) params.set('commit', spec.commit);
  if (spec.source === 'range') {
    if (spec.from) params.set('from', spec.from);
    if (spec.to) params.set('to', spec.to);
    if (spec.mergeBase) params.set('mb', '1');
  }
  return params;
}

/** The link to the Diff view for a comparison. */
export function fullDiffHref(spec: Partial<DiffSpec> & { source: DiffSource }): string {
  return `/edith/diff?${diffParams({ commit: '', from: '', to: '', mergeBase: false, ...spec }).toString()}`;
}

export function diffFilePath(f: GitDiffFile): string {
  return f.newPath ?? f.oldPath ?? '';
}

export function statusLetter(status: GitDiffFile['status']): string {
  switch (status) {
    case 'added':
      return 'A';
    case 'deleted':
      return 'D';
    case 'renamed':
      return 'R';
    case 'copied':
      return 'C';
    case 'type-changed':
      return 'T';
    default:
      return 'M';
  }
}
