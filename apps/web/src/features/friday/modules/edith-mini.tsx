import type { GitActionResult, GitJob, GitLog, GitStatus, GitStatusEntry } from '@jarvis/shared';
import {
  ArrowDown,
  ArrowDownToLine,
  ArrowUp,
  ArrowUpFromLine,
  ExternalLink,
  GitBranch,
  Minus,
  Plus,
  RefreshCw,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import {
  addRepo,
  commit,
  fetchLog,
  fetchNestedRepos,
  fetchStatus,
  stagePaths,
  startFetch,
  startPull,
  startPush,
  unstagePaths,
  type RepoTarget,
} from '@/api/git';
import { edithViewPath } from '@/app/modules';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { Tooltip } from '@/components/ui/tooltip';
import { errorMessage } from '@/lib/errors';
import { notify } from '@/lib/notify';
import { cn, formatRelativeTime, modKeyLabel } from '@/lib/utils';
import { keyOf, useEdithStore } from '../../edith/edith-store';
import { CODE_LABEL, CODE_TONE, groupStatus, shortSha, splitPath } from '../../edith/model';
import { useFridayStore } from '../friday-store';
import { MiniFrame, MiniNote, MiniSection } from './mini-ui';

const TONE: Record<string, string> = {
  success: 'text-success',
  warning: 'text-warning',
  danger: 'text-danger',
  accent: 'text-accent',
  neutral: 'text-fg-muted',
};

/** How often the panel rereads the picked repository's status while it is on screen (as F.R.I.D.A.Y.). */
const POLL_MS = 4000;
/** The repository picked in the panel, per F.R.I.D.A.Y. folder. */
const PICK_KEY = 'stark.friday.edithPanel';

/** A repository the panel can show. */
interface Choice {
  path: string;
  label: string;
  /** Its id in E.D.I.T.H.'s list; a repository found inside the folder may not be there yet. */
  repoId: string | null;
}

/** Repositories being added to E.D.I.T.H.'s list, so each is added once. */
const adding = new Set<string>();

function readPicks(): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(PICK_KEY) ?? '{}') as Record<string, string>;
  } catch {
    return {};
  }
}

function writePick(folderId: string, path: string): Record<string, string> {
  const all = { ...readPicks(), [folderId]: path };
  try {
    localStorage.setItem(PICK_KEY, JSON.stringify(all));
  } catch {
    /* Storage full or off: the pick lasts for this page only. */
  }
  return all;
}

/**
 * E.D.I.T.H. in F.R.I.D.A.Y.: any repository — the open folder, one inside it or another
 * in E.D.I.T.H.'s list — with its branch, fetch / pull / push, changes (stage, unstage,
 * open), a commit and the last commits. Everything acts on the repository picked here,
 * never on whatever else is open. History, branches, stash and discarding stay in E.D.I.T.H.
 */
export default function EdithMini() {
  const folderId = useEdithStore((s) => s.fridayRepoId);
  const repos = useEdithStore((s) => s.repos);
  const folder = repos.find((r) => r.id === folderId);
  // The repositories inside the open folder (a workspace of several projects), per folder.
  const [found, setFound] = useState<{ folderId: string; list: Choice[] } | null>(null);
  const nested = useMemo(
    () => (!folderId ? [] : found?.folderId === folderId ? found.list : null),
    [folderId, found],
  );
  const [picks, setPicks] = useState<Record<string, string>>(readPicks);
  const picked = folderId ? (picks[folderId] ?? null) : null;

  useEffect(() => {
    if (!folderId) return;
    let live = true;
    fetchNestedRepos(folderId)
      .then((list) => list.map((n) => ({ path: n.path, label: n.path, repoId: n.repoId })))
      .catch(() => [] as Choice[])
      .then((list) => {
        if (live) setFound({ folderId, list });
      });
    return () => {
      live = false;
    };
  }, [folderId]);

  const choices = useMemo(() => {
    const inside: Choice[] = [];
    if (folder?.git)
      inside.push({ path: folder.path, label: `${folder.name} (this folder)`, repoId: folder.id });
    for (const n of nested ?? []) {
      const rel =
        folder && n.path.startsWith(`${folder.path}/`)
          ? n.path.slice(folder.path.length + 1)
          : n.path;
      // A nested repository already in the list carries its id from the list.
      const id = n.repoId ?? repos.find((r) => r.path === n.path)?.id ?? null;
      inside.push({ path: n.path, label: rel, repoId: id });
    }
    const seen = new Set(inside.map((c) => c.path));
    const others = repos
      .filter((r) => r.git && r.available && !seen.has(r.path))
      .map((r) => ({ path: r.path, label: r.name, repoId: r.id }));
    return { inside, others };
  }, [folder, nested, repos]);

  const all = [...choices.inside, ...choices.others];
  // The last pick, else the folder itself, else the first repository inside it.
  const current =
    all.find((c) => c.path === picked) ??
    (nested !== null ? (choices.inside[0] ?? null) : folder?.git ? choices.inside[0] : null);

  // A repository found inside the folder joins E.D.I.T.H.'s list when it is shown.
  const toAdd = current && !current.repoId ? current.path : null;
  useEffect(() => {
    if (!toAdd || adding.has(toAdd)) return;
    adding.add(toAdd);
    addRepo({ path: toAdd, init: false })
      .then((repo) => useEdithStore.getState().repoAdded(repo, { select: false }))
      .catch((error) =>
        notify('error', 'Could not open the repository', { description: errorMessage(error) }),
      )
      .finally(() => adding.delete(toAdd));
  }, [toAdd]);

  if (!folderId) return <MiniNote>Open a folder first.</MiniNote>;

  const picker = (
    <Select
      value={current?.path ?? ''}
      onChange={(e) => setPicks(writePick(folderId, e.target.value))}
      aria-label="Repository"
      className="w-44 min-w-0 text-2xs [&>button]:h-6"
      disabled={all.length === 0}
    >
      <option value="" disabled>
        {nested === null
          ? 'Looking for repositories…'
          : all.length
            ? 'Pick a repository'
            : 'No repositories'}
      </option>
      {choices.inside.length > 0 && (
        <optgroup label="In this folder">
          {choices.inside.map((c) => (
            <option key={c.path} value={c.path}>
              {c.label}
            </option>
          ))}
        </optgroup>
      )}
      {choices.others.length > 0 && (
        <optgroup label="Other repositories">
          {choices.others.map((c) => (
            <option key={c.path} value={c.path}>
              {c.label}
            </option>
          ))}
        </optgroup>
      )}
    </Select>
  );

  if (!current) {
    return (
      <MiniFrame bar={picker}>
        <MiniNote>
          {nested === null
            ? 'Looking for repositories…'
            : 'This folder has no Git and none inside it. Pick another repository, or start one in E.D.I.T.H.'}
        </MiniNote>
      </MiniFrame>
    );
  }
  if (!current.repoId) {
    return (
      <MiniFrame bar={picker}>
        <MiniNote>Opening {current.label}…</MiniNote>
      </MiniFrame>
    );
  }
  // Paths in the repository, as F.R.I.D.A.Y. opens them: relative to its folder.
  const base = folder?.path;
  const prefix =
    base && current.path === base
      ? ''
      : base && current.path.startsWith(`${base}/`)
        ? `${current.path.slice(base.length + 1)}/`
        : null;
  return <RepoMini key={current.repoId} picker={picker} repoId={current.repoId} prefix={prefix} />;
}

function RepoMini({
  picker,
  repoId,
  prefix,
}: {
  picker: ReactNode;
  repoId: string;
  /** Where its files are in F.R.I.D.A.Y.'s folder; null when they are not in it. */
  prefix: string | null;
}) {
  const navigate = useNavigate();
  const target = useMemo<RepoTarget>(() => ({ repoId, worktree: null }), [repoId]);
  const version = useEdithStore((s) => s.version);
  const isFolder = useEdithStore((s) => s.fridayRepoId === target.repoId);
  const [own, setStatus] = useState<GitStatus | null>(null);
  // F.R.I.D.A.Y. already keeps its folder's status fresh: use that one when it is this repository.
  const folderStatus = useEdithStore((s) =>
    s.fridayRepoId === repoId && s.statusKey === keyOf(target) ? s.status : null,
  );
  const status = folderStatus ?? own;
  const probe = useRef<HTMLSpanElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [log, setLog] = useState<GitLog | null>(null);
  const [logError, setLogError] = useState<string | null>(null);
  const [busy, setBusy] = useState(0);
  const [jobs, setJobs] = useState(0);
  const [message, setMessage] = useState('');
  const [nonce, setNonce] = useState(0);
  const reload = useCallback(() => setNonce((n) => n + 1), []);
  const idle = useRef(true);
  const followsFolder = useRef(false);
  useEffect(() => {
    idle.current = busy === 0;
    followsFolder.current = folderStatus !== null;
  }, [busy, folderStatus]);

  // Read it now, after any Git command anywhere (the store's version), on focus and every few seconds.
  useEffect(() => {
    const controller = new AbortController();
    fetchStatus(target, controller.signal)
      .then((next) => {
        setStatus(next);
        setError(null);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(errorMessage(e));
      });
    return () => controller.abort();
  }, [target, version, nonce]);
  useEffect(() => {
    const tick = () => {
      // Not while folded, hidden or busy, nor when F.R.I.D.A.Y.'s own reads cover it.
      const folded = !!probe.current?.closest('[data-folded]');
      if (
        document.visibilityState === 'visible' &&
        idle.current &&
        !folded &&
        !followsFolder.current
      )
        reload();
    };
    const id = window.setInterval(tick, POLL_MS);
    window.addEventListener('focus', tick);
    return () => {
      window.clearInterval(id);
      window.removeEventListener('focus', tick);
    };
  }, [reload]);

  const head = status?.head;
  useEffect(() => {
    const controller = new AbortController();
    fetchLog(target, { limit: 5 }, controller.signal)
      .then((l) => {
        setLog(l);
        setLogError(null);
      })
      .catch((e) => !controller.signal.aborted && setLogError(errorMessage(e)));
    return () => controller.abort();
  }, [target, head]);

  /** Whatever F.R.I.D.A.Y. shows of the folder (gutter, explorer badges) follows a change here. */
  const tellFolder = () => {
    if (!isFolder) return;
    useEdithStore.setState((s) => ({ version: s.version + 1 }));
    void useEdithStore.getState().refreshStatus({ quiet: true });
  };

  const act = async (
    command: (t: RepoTarget) => Promise<GitActionResult>,
    success?: string,
  ): Promise<boolean> => {
    setBusy((b) => b + 1);
    try {
      const result = await command(target);
      setStatus(result.status);
      if (result.stopped) notify('warning', 'Git stopped: finish it in E.D.I.T.H.');
      else if (success) notify('success', success);
      return true;
    } catch (e) {
      notify('error', 'Git refused', { description: errorMessage(e) });
      reload();
      return false;
    } finally {
      setBusy((b) => b - 1);
      tellFolder();
    }
  };

  const job = async (start: (t: RepoTarget) => Promise<GitJob>) => {
    setJobs((j) => j + 1);
    try {
      await useEdithStore.getState().trackJob(await start(target));
    } catch (e) {
      notify('error', 'Git refused', { description: errorMessage(e) });
    } finally {
      setJobs((j) => j - 1);
      reload();
      tellFolder();
    }
  };

  const openInEdith = () => {
    useEdithStore.getState().selectFor('edith', target.repoId);
    void navigate(edithViewPath('changes'));
  };

  if (!status) {
    return (
      <MiniFrame bar={picker}>
        {error ? (
          <MiniNote tone="danger">{error}</MiniNote>
        ) : (
          <MiniNote>Reading the status…</MiniNote>
        )}
      </MiniFrame>
    );
  }
  const groups = groupStatus(status);
  const changes = [...groups.unstaged, ...groups.untracked];
  const staged = groups.staged.length;
  const inOperation = status.operation && status.operation !== 'bisect';
  const canCommit =
    busy === 0 &&
    !inOperation &&
    message.trim().length > 0 &&
    (staged > 0 || groups.unstaged.length > 0);

  const doCommit = async () => {
    if (!canCommit) return;
    // Nothing staged: commit every tracked change, as VS Code's "commit all".
    const ok = await act(
      (t) => commit(t, { message: message.trim(), all: staged === 0 }),
      `Committed to ${status.branch ?? 'HEAD'}`,
    );
    if (ok) setMessage('');
  };

  const bar = (
    <>
      <span ref={probe} hidden />
      {picker}
      <GitBranch className="size-3.5 shrink-0 text-fg-muted" />
      <span
        className="min-w-0 truncate font-medium text-fg"
        aria-label="Branch"
        title={status.upstream ?? undefined}
      >
        {status.branch ?? `detached at ${shortSha(status.head)}`}
      </span>
      {(status.ahead > 0 || status.behind > 0) && (
        <span
          className="flex items-center gap-0.5 text-2xs text-fg-muted tabular-nums"
          aria-label={`${status.ahead} ahead, ${status.behind} behind`}
        >
          <ArrowUp className="size-3" />
          {status.ahead}
          <ArrowDown className="size-3" />
          {status.behind}
        </span>
      )}
      <div className="ml-auto flex items-center">
        <Tooltip content="Fetch from every remote">
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label="Fetch"
            loading={jobs > 0}
            onClick={() => void job((t) => startFetch(t, {}))}
          >
            <RefreshCw />
          </Button>
        </Tooltip>
        <Tooltip content="Pull (fast-forward only)">
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label="Pull"
            disabled={!status.upstream}
            onClick={() => void job((t) => startPull(t, { mode: 'ff-only' }))}
          >
            <ArrowDownToLine />
          </Button>
        </Tooltip>
        <Tooltip
          content={status.upstream ? `Push to ${status.upstream}` : 'Push and set the upstream'}
        >
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label="Push"
            disabled={!status.branch}
            onClick={() => void job((t) => startPush(t, { setUpstream: !status.upstream }))}
          >
            <ArrowUpFromLine />
          </Button>
        </Tooltip>
        <Tooltip content="Open in E.D.I.T.H.">
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label="Open in E.D.I.T.H."
            onClick={openInEdith}
          >
            <ExternalLink />
          </Button>
        </Tooltip>
      </div>
    </>
  );

  const row = (e: GitStatusEntry, isStaged: boolean, conflict?: boolean) => (
    <FileRow
      key={e.path}
      entry={e}
      staged={isStaged}
      conflict={conflict}
      busy={busy > 0}
      prefix={prefix}
      onToggle={() =>
        void act((t) => (isStaged ? unstagePaths : stagePaths)(t, { paths: [e.path] }))
      }
    />
  );

  return (
    <MiniFrame bar={bar}>
      <form
        className="flex gap-1 px-2 py-1.5"
        onSubmit={(e) => {
          e.preventDefault();
          void doCommit();
        }}
      >
        <Input
          aria-label="Commit message"
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
              e.preventDefault();
              void doCommit();
            }
          }}
          placeholder={`Message (${modKeyLabel}Enter to commit${staged ? '' : ' all'})`}
          disabled={!!inOperation}
          className="h-7 min-w-0 flex-1 text-xs"
        />
        <Button size="xs" type="submit" variant="primary" disabled={!canCommit}>
          {staged ? 'Commit' : 'Commit all'}
        </Button>
      </form>
      {inOperation && (
        <MiniNote tone="danger">
          A {status.operation} is in progress: finish it in E.D.I.T.H.
        </MiniNote>
      )}
      {groups.conflicts.length > 0 && (
        <MiniSection title="Conflicts" count={groups.conflicts.length}>
          <ul>{groups.conflicts.map((e) => row(e, false, true))}</ul>
        </MiniSection>
      )}
      {staged > 0 && (
        <MiniSection
          title="Staged"
          count={staged}
          actions={
            <Tooltip content="Unstage all">
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label="Unstage all"
                disabled={busy > 0}
                onClick={() => void act((t) => unstagePaths(t, { all: true }))}
              >
                <Minus />
              </Button>
            </Tooltip>
          }
        >
          <ul aria-label="Staged changes">{groups.staged.map((e) => row(e, true))}</ul>
        </MiniSection>
      )}
      <MiniSection
        title="Changes"
        count={changes.length}
        actions={
          changes.length > 0 && (
            <Tooltip content="Stage all">
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label="Stage all"
                disabled={busy > 0}
                onClick={() => void act((t) => stagePaths(t, { all: true }))}
              >
                <Plus />
              </Button>
            </Tooltip>
          )
        }
      >
        {changes.length === 0 ? (
          <MiniNote>No changes.</MiniNote>
        ) : (
          <ul aria-label="Changes">{changes.map((e) => row(e, false))}</ul>
        )}
      </MiniSection>
      <MiniSection title="Recent commits" defaultOpen={false}>
        {logError ? (
          <MiniNote tone="danger">{logError}</MiniNote>
        ) : !log ? (
          <MiniNote>Loading…</MiniNote>
        ) : log.commits.length === 0 ? (
          <MiniNote>No commits yet.</MiniNote>
        ) : (
          <ul aria-label="Recent commits" className="pb-1">
            {log.commits.map((c) => (
              <li
                key={c.hash}
                className="flex min-h-6 items-center gap-2 px-3"
                title={`${c.subject}\n${c.authorName}`}
              >
                <span className="shrink-0 font-mono text-2xs text-fg-subtle">
                  {shortSha(c.hash)}
                </span>
                <span className="min-w-0 flex-1 truncate">{c.subject}</span>
                <span className="shrink-0 text-2xs text-fg-subtle">
                  {formatRelativeTime(Date.parse(c.authorDate))}
                </span>
              </li>
            ))}
          </ul>
        )}
      </MiniSection>
    </MiniFrame>
  );
}

function FileRow({
  entry,
  staged,
  conflict,
  busy,
  prefix,
  onToggle,
}: {
  entry: GitStatusEntry;
  staged: boolean;
  conflict?: boolean;
  busy: boolean;
  prefix: string | null;
  onToggle: () => void;
}) {
  const code = conflict
    ? 'U'
    : entry.kind === 'untracked'
      ? '?'
      : staged
        ? entry.index
        : entry.worktree;
  const { dir, name } = splitPath(entry.path);
  const deleted = code === 'D';
  // A repository outside F.R.I.D.A.Y.'s folder: its files open in E.D.I.T.H., not here.
  const openable = !deleted && prefix !== null;
  return (
    <li className="group flex h-6 items-center gap-1.5 pr-1 pl-3 hover:bg-surface-hover">
      <button
        type="button"
        disabled={!openable}
        title={
          deleted
            ? `${entry.path} (deleted)`
            : openable
              ? `Open ${entry.path}`
              : `${entry.path} (outside this folder)`
        }
        onClick={() => void useFridayStore.getState().open(`${prefix ?? ''}${entry.path}`)}
        className={cn(
          'flex min-w-0 flex-1 items-center gap-1.5 text-left disabled:cursor-default',
          deleted && 'line-through opacity-70',
        )}
      >
        <span className="truncate">{name}</span>
        {dir && <span className="truncate text-2xs text-fg-subtle">{dir}</span>}
      </button>
      {!conflict && (
        <Tooltip content={staged ? 'Unstage' : 'Stage'}>
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={`${staged ? 'Unstage' : 'Stage'} ${entry.path}`}
            disabled={busy}
            className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
            onClick={onToggle}
          >
            {staged ? <Minus /> : <Plus />}
          </Button>
        </Tooltip>
      )}
      <span
        className={cn('w-3 shrink-0 text-center font-mono text-2xs', TONE[CODE_TONE[code]])}
        title={CODE_LABEL[code]}
      >
        {code === '?' ? 'U' : code}
      </span>
    </li>
  );
}
