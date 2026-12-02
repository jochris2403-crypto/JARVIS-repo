import { getModule } from '@jarvis/shared';
import {
  CodeXml,
  Download,
  FolderGit2,
  FolderPlus,
  FolderX,
  Glasses,
  RefreshCw,
  Trash2,
  type LucideIcon,
} from 'lucide-react';
import { useEffect, type ReactNode } from 'react';
import { removeRepo } from '@/api/git';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Spinner } from '@/components/ui/spinner';
import { useSystemStore } from '@/stores/system-store';
import { selectActiveRepo, useEdithStore } from './edith-store';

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

const COPY: Record<'edith' | 'friday', { icon: LucideIcon; waking: string; description: string }> =
  {
    edith: {
      icon: Glasses,
      waking: 'Waking up E.D.I.T.H.…',
      description:
        'Peter, meet your new glasses. Point E.D.I.T.H. at a Git repository and every diff, index, tree and history becomes something you can see and touch.',
    },
    friday: {
      icon: CodeXml,
      waking: 'Booting F.R.I.D.A.Y.…',
      description:
        'Boss, there is nothing to work on yet. Open a Git repository and F.R.I.D.A.Y. will find, read and edit every file in it with you.',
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

  useStatusPolling(!!repo?.available);
  // Re-read status when the repository or worktree changes.
  useEffect(() => {
    if (activeRepoId) void useEdithStore.getState().refreshStatus();
  }, [activeRepoId]);

  const mod = getModule(module);
  const copy = COPY[module];

  if (info && !info.available) {
    return (
      <Centered>
        <EmptyState
          icon={copy.icon}
          title="Git is not installed on the server"
          description={`${mod.name} drives the git command of the machine that runs STARK. Install Git there (and make sure it is on the PATH), then reload.`}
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
          title={`${mod.name} — ${mod.tagline}`}
          description={copy.description}
          actions={
            <div className="flex flex-wrap justify-center gap-2">
              <Button variant="primary" onClick={() => openDialog({ mode: 'add' })}>
                <FolderGit2 /> Open a repository
              </Button>
              <Button onClick={() => openDialog({ mode: 'clone' })}>
                <Download /> Clone
              </Button>
              <Button variant="ghost" onClick={() => openDialog({ mode: 'init' })}>
                <FolderPlus /> New repository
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

  return <>{children}</>;
}

function Centered({ children }: { children: React.ReactNode }) {
  return <div className="flex h-full items-center justify-center p-6">{children}</div>;
}
