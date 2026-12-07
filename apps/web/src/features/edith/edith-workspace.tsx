import { edithTabOf, edithTabViews, type EdithViewId } from '@jarvis/shared';
import { type ComponentType } from 'react';
import { useNavigate } from 'react-router';
import { EDITH_VIEW_ICONS, edithViewPath } from '@/app/modules';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { useNames } from '@/lib/names';
import { BranchesView } from './branches-view';
import { ChangesView } from './changes-view';
import { ConflictsView } from './conflicts-view';
import { useActiveStatus, useEdithStore } from './edith-store';
import { HistoryView } from './history-view';
import { FullDiffView } from './full-diff-view';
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
  diff: FullDiffView,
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
  const n = useNames();
  const View = VIEWS[view];
  return (
    <div className="relative flex h-full flex-col bg-bg">
      <h1 className="sr-only">
        {n.module('edith')}: {n.edithTab(edithTabOf(view))}
      </h1>
      <ViewSwitch view={view} />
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

/**
 * The views of the current tab (Changes / Conflicts, History / Diff / Reset / Interactive
 * Rebase, Branches / Remotes / Worktrees). Conflicts is offered only while there are
 * conflicted files, or when it is already open. A tab with one view has no switch.
 */
function ViewSwitch({ view }: { view: EdithViewId }) {
  const navigate = useNavigate();
  const n = useNames();
  const conflicts = useActiveStatus()?.entries.filter((e) => e.kind === 'conflict').length ?? 0;
  const tab = edithTabOf(view);
  const views = edithTabViews(tab).filter(
    (v) => v.id !== 'conflicts' || conflicts > 0 || view === 'conflicts',
  );
  if (views.length < 2) return null;
  return (
    <div className="flex shrink-0 items-center gap-2 border-b border-border bg-surface px-3 py-1.5">
      <SegmentedControl
        aria-label={`${n.edithTab(tab)} views`}
        value={view}
        onChange={(next) => void navigate(edithViewPath(next))}
        options={views.map((v) => ({
          value: v.id,
          label: v.id === 'conflicts' && conflicts > 0 ? `${v.label} (${conflicts})` : v.label,
          icon: EDITH_VIEW_ICONS[v.id],
        }))}
      />
    </div>
  );
}
