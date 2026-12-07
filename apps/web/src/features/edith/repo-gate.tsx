import {
  CodeXml,
  Download,
  FolderGit2,
  FolderPlus,
  FolderX,
  GitBranch,
  RefreshCw,
  Trash2,
  type LucideIcon,
} from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { addRepo, fetchNestedRepos, removeRepo } from '@/api/git';
import { errorMessage } from '@/lib/errors';
import { notify } from '@/lib/notify';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Spinner } from '@/components/ui/spinner';
import { useSystemStore } from '@/stores/system-store';
import { selectActiveRepo, useEdithStore } from './edith-store';
import { useNames } from '@/lib/names';

const POLL_MS = 4000;

/** Keeps the status fresh while E.D.I.T.H. is on screen: edits made outside show up. */
function useStatusPolling(enabled: boolean) {
  useEffect(() => {
    if (!enabled) return;
    const store = useEdithStore.getState();
    void store.refreshStatus();
    const tick = () => {
      if (document.visibilityState === 'visible')
        void useEdithStore.getState().refreshStatus({ quiet: true });
    };
    const timer = window.setInterval(tick, POLL_MS);
    window.addEventListener('focus', tick);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', tick);
    };
  }, [enabled]);
}

type Copy = { icon: LucideIcon; waking: string; title: string; description: string };

/** The welcome copy: Stark-themed, or plain when the Stark theme is off. */
const COPY: Record<'edith' | 'friday', Record<'stark' | 'plain', Copy>> = {
  edith: {
    stark: {
      icon: GitBranch,
      waking: 'Waking up E.D.I.T.H.…',
      title: 'E.D.I.T.H. — Every Diff, Index, Tree & History',
      description:
        'Peter, meet your new glasses. Point E.D.I.T.H. at a Git repository and every diff, index, tree and history becomes something you can see and touch.',
    },
    plain: {
      icon: GitBranch,
      waking: 'Loading repositories…',
      title: 'Git',
      description:
        'Open a Git repository to see and work with its changes, history, branches and stashes.',
    },
  },
  friday: {
    stark: {
      icon: CodeXml,
      waking: 'Booting F.R.I.D.A.Y.…',
      title: 'F.R.I.D.A.Y. — Find, Read, Inspect, Develop — All Yours',
      description:
        'Boss, there is nothing to work on yet. Open a folder (a repository, a project, or a workspace of several) and F.R.I.D.A.Y. will find, read and edit every file in it with you.',
    },
    plain: {
      icon: CodeXml,
      waking: 'Loading repositories…',
      title: 'Code',
      description: 'Open a folder to browse, search and edit its files.',
    },
  },
};

/**
 * Everything a repository-based module needs before its views can render:
 * git installed, repositories loaded, one chosen and still on disk; keeps the
 * status fresh while on screen.
 */
export function RepoGate({
  module,
  children,
}: {
  module: 'edith' | 'friday';
  children: ReactNode;
}) {
  const online = useSystemStore((s) => s.apiStatus === 'online');
  const info = useEdithStore((s) => s.info);
  const reposStatus = useEdithStore((s) => s.reposStatus);
  const repos = useEdithStore((s) => s.repos);
  const repo = useEdithStore(selectActiveRepo);
  const activeRepoId = useEdithStore((s) => s.activeRepoId);
  const openDialog = useEdithStore((s) => s.openRepoDialog);

  useEffect(() => {
    if (!online) return;
    const store = useEdithStore.getState();
    void store.loadInfo();
    void store.loadRepos();
  }, [online]);

  // A plain folder has no git status to poll.
  useStatusPolling(!!repo?.available && repo.git);
  // Re-read status when the repository or worktree changes.
  useEffect(() => {
    if (activeRepoId) void useEdithStore.getState().refreshStatus();
  }, [activeRepoId]);

  const n = useNames();
  const copy = COPY[module][n.stark ? 'stark' : 'plain'];

  if (info && !info.available) {
    return (
      <Centered>
        <EmptyState
          icon={copy.icon}
          title="Git is not installed on the server"
          description={`${n.module(module)} drives the git command of the machine that runs STARK. Install Git there (and make sure it is on the PATH), then reload.`}
        />
      </Centered>
    );
  }
  if (reposStatus === 'idle' || (reposStatus === 'loading' && !repos.length)) {
    return (
      <Centered>
        <span className="flex items-center gap-2 text-xs text-fg-muted">
          <Spinner className="size-3.5" /> {copy.waking}
        </span>
      </Centered>
    );
  }
  if (!repos.length || !repo) {
    return (
      <Centered>
        <EmptyState
          icon={copy.icon}
          title={copy.title}
          description={copy.description}
          actions={
            <div className="flex flex-wrap justify-center gap-2">
              <Button variant="primary" onClick={() => openDialog({ mode: 'add' })}>
                <FolderGit2 /> {module === 'friday' ? 'Open a folder' : 'Open a repository'}
              </Button>
              <Button onClick={() => openDialog({ mode: 'clone' })}>
                <Download /> Clone
              </Button>
              <Button
                variant="ghost"
                onClick={() => openDialog({ mode: module === 'friday' ? 'create' : 'init' })}
              >
                <FolderPlus /> {module === 'friday' ? 'New folder' : 'New repository'}
              </Button>
            </div>
          }
        />
      </Centered>
    );
  }
  if (!repo.available) {
    return (
      <Centered>
        <EmptyState
          icon={FolderX}
          title={`${repo.name} has gone missing`}
          description={`Nothing is at ${repo.path} any more. It may have been moved, renamed or deleted.`}
          actions={
            <div className="flex gap-2">
              <Button onClick={() => void useEdithStore.getState().loadRepos()}>
                <RefreshCw /> Check again
              </Button>
              <Button
                variant="ghost"
                className="text-danger"
                onClick={() =>
                  void removeRepo(repo.id).then(() => useEdithStore.getState().repoRemoved(repo.id))
                }
              >
                <Trash2 /> Remove from list
              </Button>
            </div>
          }
        />
      </Centered>
    );
  }

  // A plain folder opens in F.R.I.D.A.Y.; E.D.I.T.H. has nothing to show there.
  if (module === 'edith' && !repo.git) {
    return (
      <Centered>
        <EmptyState
          icon={GitBranch}
          title="Git not initialized"
          description={
            <>
              <span className="font-mono text-fg">{repo.path}</span> is a plain folder, not a Git
              repository, so there are no changes, history, branches or stashes to show. Choose a
              repository in the top bar, or open one.
            </>
          }
          actions={
            <div className="flex flex-col items-center gap-3">
              <NestedRepos repoId={repo.id} />
              <div className="flex flex-wrap justify-center gap-2">
                <Button variant="primary" onClick={() => openDialog({ mode: 'add' })}>
                  <FolderGit2 /> Open a repository
                </Button>
                <Button onClick={() => openDialog({ mode: 'clone' })}>
                  <Download /> Clone
                </Button>
              </div>
            </div>
          }
        />
      </Centered>
    );
  }

  return <>{children}</>;
}

/** The Git repositories inside a plain folder, each opened in E.D.I.T.H. with one click. */
function NestedRepos({ repoId }: { repoId: string }) {
  const [nested, setNested] = useState<
    { path: string; name: string; repoId: string | null }[] | null
  >(null);
  const [opening, setOpening] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    fetchNestedRepos(repoId).then(
      (list) => live && setNested(list),
      () => live && setNested([]),
    );
    return () => {
      live = false;
    };
  }, [repoId]);
  if (!nested?.length) return null;

  const open = async (item: { path: string; repoId: string | null }) => {
    const store = useEdithStore.getState();
    if (item.repoId && store.repos.some((r) => r.id === item.repoId)) {
      store.select(item.repoId);
      return;
    }
    setOpening(item.path);
    try {
      store.repoAdded(await addRepo({ path: item.path, init: false, create: false }));
    } catch (error) {
      notify('error', 'Could not open the repository', { description: errorMessage(error) });
    } finally {
      setOpening(null);
    }
  };

  return (
    <div className="flex w-full max-w-md flex-col gap-1.5">
      <p className="text-xs text-fg-muted">Git repositories in this folder:</p>
      <ul aria-label="Git repositories in this folder" className="flex flex-col gap-1">
        {nested.map((item) => (
          <li key={item.path}>
            <Button
              className="w-full justify-start"
              loading={opening === item.path}
              onClick={() => void open(item)}
              title={item.path}
            >
              <GitBranch /> Open {item.name}
            </Button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Centered({ children }: { children: React.ReactNode }) {
  return <div className="flex h-full items-center justify-center p-6">{children}</div>;
}
