import { isEdithViewId } from '@jarvis/shared';
import { Suspense } from 'react';
import { useParams } from 'react-router';
import { EdithWorkspace } from '@/app/lazy-workspaces';
import { WorkspaceErrorBoundary } from '@/components/layout/workspace-error-boundary';
import { Spinner } from '@/components/ui/spinner';
import { NotFoundPage } from './not-found-page';

/** Routes `/edith/:view` to the Git module. It needs a repository, not a MySQL connection. */
export function EdithPage() {
  const { view = '' } = useParams();
  if (!isEdithViewId(view)) return <NotFoundPage />;
  return (
    <WorkspaceErrorBoundary key="edith">
      <Suspense
        fallback={
          <div className="flex h-full items-center justify-center gap-2 text-xs text-fg-muted">
            <Spinner /> Loading E.D.I.T.H.…
          </div>
        }
      >
        <EdithWorkspace view={view} />
      </Suspense>
    </WorkspaceErrorBoundary>
  );
}
