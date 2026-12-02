import type {
  GitBranch,
  GitCommit,
  GitCommitFile,
  GitDiffFile,
  GitDiffHunk,
  GitDiffLine,
  GitRefDecoration,
  GitRemote,
  GitRemoteBranch,
  GitStash,
  GitStatusCode,
  GitStatusEntry,
  GitTag,
  GitWorktree,
} from '@jarvis/shared';

// ── status --porcelain=v2 -z --branch --show-stash ─────────────────────────

export interface ParsedStatus {
  branch: string | null;
  head: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  stashCount: number;
  entries: GitStatusEntry[];
}

const STATUS_CODES = new Set(['.', 'M', 'T', 'A', 'D', 'R', 'C', 'U', '?', '!']);
const code = (c: string | undefined): GitStatusCode =>
  (c && STATUS_CODES.has(c) ? c : '.') as GitStatusCode;

export function parseStatus(raw: string): ParsedStatus {
  const result: ParsedStatus = {
    branch: null,
    head: null,
    upstream: null,
    ahead: 0,
    behind: 0,
    stashCount: 0,
    entries: [],
  };
  const fields = raw.split('\0');
  for (let i = 0; i < fields.length; i++) {
    const field = fields[i]!;
    if (!field) continue;
    if (field.startsWith('# ')) {
      const [, key, ...rest] = field.split(' ');
      const value = rest.join(' ');
      if (key === 'branch.oid') result.head = value === '(initial)' ? null : value;
      else if (key === 'branch.head') result.branch = value === '(detached)' ? null : value;
      else if (key === 'branch.upstream') result.upstream = value;
      else if (key === 'branch.ab') {
        const m = /^\+(\d+) -(\d+)$/.exec(value);
        if (m) {
          result.ahead = Number(m[1]);
          result.behind = Number(m[2]);
        }
      } else if (key === 'stash') result.stashCount = Number(value) || 0;
      continue;
    }
    const type = field[0];
    if (type === '1') {
      // 1 XY sub mH mI mW hH hI path
      const parts = field.split(' ');
      const xy = parts[1] ?? '..';
      result.entries.push({
        path: parts.slice(8).join(' '),
        origPath: null,
        kind: 'tracked',
        index: code(xy[0]),
        worktree: code(xy[1]),
        conflict: null,
        submodule: (parts[2] ?? 'N').startsWith('S'),
      });
    } else if (type === '2') {
      // 2 XY sub mH mI mW hH hI Xscore path \0 origPath
      const parts = field.split(' ');
      const xy = parts[1] ?? '..';
      const origPath = fields[++i] ?? null;
      result.entries.push({
        path: parts.slice(9).join(' '),
        origPath,
        kind: 'tracked',
        index: code(xy[0]),
        worktree: code(xy[1]),
        conflict: null,
        submodule: (parts[2] ?? 'N').startsWith('S'),
      });
    } else if (type === 'u') {
      // u XY sub m1 m2 m3 mW h1 h2 h3 path
      const parts = field.split(' ');
      const xy = parts[1] ?? 'UU';
      result.entries.push({
        path: parts.slice(10).join(' '),
        origPath: null,
        kind: 'conflict',
        index: 'U',
        worktree: 'U',
        conflict: xy,
        submodule: (parts[2] ?? 'N').startsWith('S'),
      });
    } else if (type === '?') {
      result.entries.push({
        path: field.slice(2),
        origPath: null,
        kind: 'untracked',
        index: '?',
        worktree: '?',
        conflict: null,
        submodule: false,
      });
    }
  }
  return result;
}

// ── log ─────────────────────────────────────────────────────────────────────

const RS = '\x1e';
const US = '\x1f';

/** `--format` that `parseLog` reads; records start with RS, fields split by US. */
export const LOG_FORMAT = ['%H', '%P', '%an', '%ae', '%aI', '%cn', '%cI', '%D', '%s', '%b']
  .join('%x1f')
  .replace(/^/, '%x1e');

export function parseDecorations(raw: string): GitRefDecoration[] {
  if (!raw.trim()) return [];
  const refs: GitRefDecoration[] = [];
  for (const part of raw.split(', ')) {
    const item = part.trim();
    if (!item) continue;
    if (item.startsWith('HEAD -> ')) {
      refs.push({ name: 'HEAD', kind: 'head' });
      refs.push(classifyRef(item.slice(8)));
    } else if (item === 'HEAD') {
      refs.push({ name: 'HEAD', kind: 'head' });
    } else if (item.startsWith('tag: ')) {
      refs.push(classifyRef(item.slice(5)));
    } else {
      refs.push(classifyRef(item));
    }
  }
  return refs;
}

function classifyRef(full: string): GitRefDecoration {
  if (full.startsWith('refs/heads/')) return { name: full.slice(11), kind: 'branch' };
  if (full.startsWith('refs/remotes/')) {
    const name = full.slice(13);
    return { name, kind: 'remote' };
  }
  if (full.startsWith('refs/tags/')) return { name: full.slice(10), kind: 'tag' };
  if (full === 'refs/stash') return { name: 'stash', kind: 'stash' };
  return { name: full, kind: 'other' };
}

export function parseLog(raw: string): GitCommit[] {
  const commits: GitCommit[] = [];
  for (const record of raw.split(RS)) {
    if (!record.trim()) continue;
    const f = record.split(US);
    const hash = f[0]?.trim() ?? '';
    if (!/^[0-9a-f]{4,64}$/.test(hash)) continue;
    commits.push({
      hash,
      parents: (f[1] ?? '').split(' ').filter(Boolean),
      authorName: f[2] ?? '',
      authorEmail: f[3] ?? '',
      authorDate: f[4] ?? '',
      committerName: f[5] ?? '',
      committerDate: f[6] ?? '',
      refs: parseDecorations(f[7] ?? ''),
      subject: f[8] ?? '',
      body: (f.slice(9).join(US) ?? '').replace(/\s+$/, ''),
    });
  }
  return commits;
}

// ── for-each-ref ────────────────────────────────────────────────────────────

/** Fields read by `parseRefs`, NUL-separated, one record per RS. */
export const REF_FORMAT = [
  '%(refname)',
  '%(objectname)',
  '%(*objectname)',
  '%(upstream:short)',
  '%(upstream:track,nobracket)',
  '%(HEAD)',
  '%(worktreepath)',
  '%(contents:subject)',
  '%(creatordate:iso-strict)',
  '%(objecttype)',
]
  .join('%00')
  .concat('%1e');

export interface ParsedRefs {
  branches: GitBranch[];
  remoteBranches: GitRemoteBranch[];
  tags: GitTag[];
}

export function parseRefs(raw: string, currentWorktree: string): ParsedRefs {
  const out: ParsedRefs = { branches: [], remoteBranches: [], tags: [] };
  for (const record of raw.split(RS)) {
    const line = record.replace(/^\n/, '');
    if (!line) continue;
    const [
      ref = '',
      hash = '',
      peeled = '',
      upstream = '',
      track = '',
      head = '',
      worktree = '',
      subject = '',
      date = '',
      type = '',
    ] = line.split('\0');
    if (ref.startsWith('refs/heads/')) {
      const ahead = /ahead (\d+)/.exec(track);
      const behind = /behind (\d+)/.exec(track);
      out.branches.push({
        name: ref.slice(11),
        head: head === '*',
        hash,
        upstream: upstream || null,
        upstreamGone: track === 'gone',
        ahead: ahead ? Number(ahead[1]) : 0,
        behind: behind ? Number(behind[1]) : 0,
        subject,
        date,
        worktreePath: worktree && worktree !== currentWorktree ? worktree : null,
      });
    } else if (ref.startsWith('refs/remotes/')) {
      const name = ref.slice(13);
      if (name.endsWith('/HEAD')) continue;
      const slash = name.indexOf('/');
      out.remoteBranches.push({
        name,
        remote: slash > 0 ? name.slice(0, slash) : name,
        branch: slash > 0 ? name.slice(slash + 1) : name,
        hash,
        subject,
        date,
      });
    } else if (ref.startsWith('refs/tags/')) {
      out.tags.push({
        name: ref.slice(10),
        hash: peeled || hash,
        annotated: type === 'tag',
        subject,
        date,
      });
    }
  }
  return out;
}

// ── worktree list --porcelain -z ────────────────────────────────────────────

export function parseWorktrees(raw: string): GitWorktree[] {
  const worktrees: GitWorktree[] = [];
  let current: GitWorktree | null = null;
  for (const field of raw.split('\0')) {
    if (!field) {
      if (current) worktrees.push(current);
      current = null;
      continue;
    }
    if (field.startsWith('worktree ')) {
      if (current) worktrees.push(current);
      current = {
        path: field.slice(9),
        head: null,
        branch: null,
        main: worktrees.length === 0,
        bare: false,
        detached: false,
        locked: false,
        lockReason: null,
        prunable: false,
      };
      continue;
    }
    if (!current) continue;
    if (field.startsWith('HEAD ')) current.head = field.slice(5);
    else if (field.startsWith('branch '))
      current.branch = field.slice(7).replace(/^refs\/heads\//, '');
    else if (field === 'bare') current.bare = true;
    else if (field === 'detached') current.detached = true;
    else if (field === 'locked' || field.startsWith('locked ')) {
      current.locked = true;
      current.lockReason = field.length > 7 ? field.slice(7) : null;
    } else if (field === 'prunable' || field.startsWith('prunable ')) current.prunable = true;
  }
  if (current) worktrees.push(current);
  return worktrees;
}

// ── stash list ──────────────────────────────────────────────────────────────

export const STASH_FORMAT = '%gd%x1f%H%x1f%gs%x1f%cI%x1e';

export function parseStashes(raw: string): GitStash[] {
  const stashes: GitStash[] = [];
  for (const record of raw.split(RS)) {
    const line = record.replace(/^\n/, '');
    if (!line) continue;
    const [ref = '', hash = '', subject = '', date = ''] = line.split(US);
    const m = /\{(\d+)\}/.exec(ref);
    if (!m) continue;
    // "WIP on main: abc123 subject" or "On main: message"
    const b = /^(?:WIP on|On) ([^:]+):/.exec(subject);
    stashes.push({
      index: Number(m[1]),
      ref,
      hash,
      message: subject,
      date,
      branch: b && b[1] !== '(no branch)' ? b[1]! : null,
    });
  }
  return stashes;
}

// ── remotes (git remote -v) ─────────────────────────────────────────────────

export function parseRemotes(raw: string): GitRemote[] {
  const byName = new Map<string, GitRemote>();
  for (const line of raw.split('\n')) {
    const m = /^(\S+)\t(.+) \((fetch|push)\)$/.exec(line);
    if (!m) continue;
    const [, name, url, kind] = m as unknown as [string, string, string, string];
    const remote = byName.get(name) ?? { name, fetchUrl: '', pushUrl: '' };
    if (kind === 'fetch') remote.fetchUrl = url;
    else remote.pushUrl = url;
    byName.set(name, remote);
  }
  return [...byName.values()].map((r) => ({ ...r, pushUrl: r.pushUrl || r.fetchUrl }));
}

// ── diff-tree / show: changed files ─────────────────────────────────────────

/** Merges `--name-status -z` and `--numstat -z` output of the same diff. */
export function parseChangedFiles(nameStatus: string, numstat: string): GitCommitFile[] {
  const files: GitCommitFile[] = [];
  const ns = nameStatus.split('\0');
  for (let i = 0; i < ns.length; i++) {
    const status = ns[i];
    if (!status) continue;
    if (status[0] === 'R' || status[0] === 'C') {
      const origPath = ns[++i] ?? '';
      const path = ns[++i] ?? '';
      files.push({ path, origPath, status: status[0], additions: null, deletions: null });
    } else {
      const path = ns[++i] ?? '';
      files.push({ path, origPath: null, status: status[0]!, additions: null, deletions: null });
    }
  }
  const counts = new Map<string, [number | null, number | null]>();
  const nm = numstat.split('\0');
  for (let i = 0; i < nm.length; i++) {
    const entry = nm[i];
    if (!entry) continue;
    const m = /^(-|\d+)\t(-|\d+)\t(.*)$/.exec(entry);
    if (!m) continue;
    const add = m[1] === '-' ? null : Number(m[1]);
    const del = m[2] === '-' ? null : Number(m[2]);
    let path = m[3]!;
    if (path === '') {
      i++; // old path
      path = nm[++i] ?? '';
    }
    counts.set(path, [add, del]);
  }
  return files.map((f) => {
    const c = counts.get(f.path);
    return c ? { ...f, additions: c[0], deletions: c[1] } : f;
  });
}

// ── unified diff ────────────────────────────────────────────────────────────

/** Undoes git's C-style quoting of unusual paths (`"a\tb"`). */
export function unquotePath(raw: string): string {
  if (!raw.startsWith('"') || !raw.endsWith('"')) return raw;
  const body = raw.slice(1, -1);
  const bytes: number[] = [];
  for (let i = 0; i < body.length; i++) {
    const ch = body[i]!;
    if (ch !== '\\') {
      bytes.push(...Buffer.from(ch, 'utf8'));
      continue;
    }
    const next = body[++i];
    if (next === undefined) break;
    if (/[0-7]/.test(next)) {
      const oct = body.slice(i, i + 3);
      bytes.push(parseInt(oct, 8));
      i += 2;
      continue;
    }
    const map: Record<string, string> = {
      n: '\n',
      t: '\t',
      '"': '"',
      '\\': '\\',
      a: '\x07',
      b: '\b',
      f: '\f',
      r: '\r',
      v: '\v',
    };
    bytes.push(...Buffer.from(map[next] ?? next, 'utf8'));
  }
  return Buffer.from(bytes).toString('utf8');
}

function stripPrefix(path: string): string | null {
  const p = unquotePath(path.trim());
  if (p === '/dev/null') return null;
  return p.replace(/^[ab]\//, '');
}

const HUNK_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

export function parseDiff(raw: string): GitDiffFile[] {
  const files: GitDiffFile[] = [];
  const lines = raw.split('\n');
  let file: GitDiffFile | null = null;
  let hunk: GitDiffHunk | null = null;
  let oldNo = 0;
  let newNo = 0;

  const finish = () => {
    if (file) files.push(file);
    file = null;
    hunk = null;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.startsWith('diff --git ')) {
      finish();
      // Paths from the header are a fallback; ---/+++ and rename lines are exact.
      const m = /^diff --git (?:"?a\/)(.+?)"? (?:"?b\/)(.+?)"?$/.exec(line);
      file = {
        oldPath: m ? m[1]! : null,
        newPath: m ? m[2]! : null,
        status: 'modified',
        binary: false,
        headerLines: [line],
        hunks: [],
        additions: 0,
        deletions: 0,
      };
      continue;
    }
    if (!file) continue;
    const f: GitDiffFile = file;
    if (!hunk) {
      if (line.startsWith('@@')) {
        // fall through to hunk handling below
      } else {
        if (line === '' && i === lines.length - 1) continue;
        f.headerLines.push(line);
        if (line.startsWith('new file mode')) f.status = 'added';
        else if (line.startsWith('deleted file mode')) f.status = 'deleted';
        else if (line.startsWith('rename from ')) {
          f.status = 'renamed';
          f.oldPath = unquotePath(line.slice(12));
        } else if (line.startsWith('rename to ')) f.newPath = unquotePath(line.slice(10));
        else if (line.startsWith('copy from ')) {
          f.status = 'copied';
          f.oldPath = unquotePath(line.slice(10));
        } else if (line.startsWith('copy to ')) f.newPath = unquotePath(line.slice(8));
        else if (line.startsWith('old mode') || line.startsWith('new mode')) {
          if (f.status === 'modified') f.status = 'modified';
        } else if (line.startsWith('Binary files ') || line === 'GIT binary patch') f.binary = true;
        else if (line.startsWith('--- ')) {
          const p = stripPrefix(line.slice(4));
          f.oldPath = p;
          if (p === null) f.status = 'added';
        } else if (line.startsWith('+++ ')) {
          const p = stripPrefix(line.slice(4));
          f.newPath = p;
          if (p === null) f.status = 'deleted';
        }
        continue;
      }
    }
    const m = HUNK_RE.exec(line);
    if (m) {
      hunk = {
        header: line,
        oldStart: Number(m[1]),
        oldLines: m[2] === undefined ? 1 : Number(m[2]),
        newStart: Number(m[3]),
        newLines: m[4] === undefined ? 1 : Number(m[4]),
        lines: [],
      };
      f.hunks.push(hunk);
      oldNo = hunk.oldStart;
      newNo = hunk.newStart;
      continue;
    }
    if (!hunk) continue;
    const h: GitDiffHunk = hunk;
    const prefix = line[0];
    const content = line.slice(1);
    let entry: GitDiffLine | null = null;
    if (prefix === '+') {
      entry = { type: 'add', content, oldNumber: null, newNumber: newNo++ };
      f.additions++;
    } else if (prefix === '-') {
      entry = { type: 'del', content, oldNumber: oldNo++, newNumber: null };
      f.deletions++;
    } else if (prefix === ' ') {
      entry = { type: 'context', content, oldNumber: oldNo++, newNumber: newNo++ };
    } else if (prefix === '\\') {
      entry = { type: 'note', content: line, oldNumber: null, newNumber: null };
    } else if (line === '' && i === lines.length - 1) {
      continue;
    } else if (line === '') {
      // An empty context line whose leading space was stripped by an editor.
      entry = { type: 'context', content: '', oldNumber: oldNo++, newNumber: newNo++ };
    }
    if (entry) h.lines.push(entry);
  }
  finish();
  return files;
}
