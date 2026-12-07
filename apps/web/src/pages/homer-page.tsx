import { isHomerViewId } from '@jarvis/shared';
import { Suspense } from 'react';
import { useParams } from 'react-router';
import { HomerWorkspace } from '@/app/lazy-workspaces';
import { WorkspaceErrorBoundary } from '@/components/layout/workspace-error-boundary';
import { Spinner } from '@/components/ui/spinner';
import { NotFoundPage } from './not-found-page';
import { names } from '@/lib/names';

/** Routes `/homer/:view` to H.O.M.E.R.. */
export function HomerPage() {
  const { view = '' } = useParams();
  if (!isHomerViewId(view)) return <NotFoundPage />;
  return (
    <WorkspaceErrorBoundary key="homer">
      <Suspense
        fallback={
          <div className="flex h-full items-center justify-center gap-2 text-xs text-fg-muted">
            <Spinner /> Loading {names().module('homer')}…
          </div>
        }
      >
        <HomerWorkspace view={view} />
      </Suspense>
    </WorkspaceErrorBoundary>
  );
}
