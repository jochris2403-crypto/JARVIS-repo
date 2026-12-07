import { isKarenViewId } from '@jarvis/shared';
import { Suspense } from 'react';
import { useParams } from 'react-router';
import { KarenWorkspace } from '@/app/lazy-workspaces';
import { WorkspaceErrorBoundary } from '@/components/layout/workspace-error-boundary';
import { Spinner } from '@/components/ui/spinner';
import { NotFoundPage } from './not-found-page';
import { names } from '@/lib/names';

/** Routes `/karen/:view` to K.A.R.E.N.. */
export function KarenPage() {
  const { view = '' } = useParams();
  if (!isKarenViewId(view)) return <NotFoundPage />;
  return (
    <WorkspaceErrorBoundary key="karen">
      <Suspense
        fallback={
          <div className="flex h-full items-center justify-center gap-2 text-xs text-fg-muted">
            <Spinner /> Loading {names().module('karen')}…
          </div>
        }
      >
        <KarenWorkspace view={view} />
      </Suspense>
    </WorkspaceErrorBoundary>
  );
}
