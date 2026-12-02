import { isFridayViewId } from '@jarvis/shared';
import { Suspense } from 'react';
import { useParams } from 'react-router';
import { FridayWorkspace } from '@/app/lazy-workspaces';
import { WorkspaceErrorBoundary } from '@/components/layout/workspace-error-boundary';
import { Spinner } from '@/components/ui/spinner';
import { NotFoundPage } from './not-found-page';

/** Routes `/friday/:view` to the code editor. It works on E.D.I.T.H.'s repositories. */
export function FridayPage() {
  const { view = '' } = useParams();
  if (!isFridayViewId(view)) return <NotFoundPage />;
  return (
    <WorkspaceErrorBoundary key="friday">
      <Suspense
        fallback={
          <div className="flex h-full items-center justify-center gap-2 text-xs text-fg-muted">
            <Spinner /> Loading F.R.I.D.A.Y.…
          </div>
        }
      >
        <FridayWorkspace view={view} />
      </Suspense>
    </WorkspaceErrorBoundary>
  );
}
