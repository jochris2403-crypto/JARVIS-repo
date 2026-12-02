import { getModule, type EdithViewId } from '@jarvis/shared';
import { type ComponentType } from 'react';
import { EDITH_VIEW_ICONS } from '@/app/modules';
import { BranchesView } from './branches-view';
import { ChangesView } from './changes-view';
import { ConflictsView } from './conflicts-view';
import { useEdithStore } from './edith-store';
import { HistoryView } from './history-view';
import { JobTray } from './job-tray';
import { OperationBanner } from './operation-banner';
import { RebaseView } from './rebase-view';
import { RemotesView } from './remotes-view';
import { RepoGate } from './repo-gate';
import { ResetView } from './reset-view';
import { StashView } from './stash-view';
import { WorktreesView } from './worktrees-view';

const VIEWS: Record<EdithViewId, ComponentType> = {
  changes: ChangesView,
  conflicts: ConflictsView,
  history: HistoryView,
  branches: BranchesView,
  remotes: RemotesView,
  worktrees: WorktreesView,
  stash: StashView,
  rebase: RebaseView,
  reset: ResetView,
};

/** E.D.I.T.H. — the Git module. Needs a repository, not a MySQL connection. */
export function EdithWorkspace({ view }: { view: EdithViewId }) {
  return (
    <RepoGate module="edith">
      <EdithViews view={view} />
    </RepoGate>
  );
}

function EdithViews({ view }: { view: EdithViewId }) {
  const statusError = useEdithStore((s) => (s.status ? null : s.statusError));
  const edith = getModule('edith');
  const View = VIEWS[view];
  const Icon = EDITH_VIEW_ICONS[view];
  return (
    <div className="relative flex h-full flex-col bg-bg">
      <h1 className="sr-only">
        <Icon /> {edith.name}: {view}
      </h1>
      <OperationBanner />
      {statusError && (
        <p
          role="alert"
          className="border-b border-danger/40 bg-danger-muted px-3 py-1.5 text-xs text-danger"
        >
          {statusError}
        </p>
      )}
      <div className="min-h-0 flex-1">
        <View />
      </div>
      <JobTray />
    </div>
  );
}
