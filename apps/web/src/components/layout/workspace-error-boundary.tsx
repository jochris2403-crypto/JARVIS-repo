import { CircleAlert, RefreshCw } from 'lucide-react';
import { Component, type ErrorInfo, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';

interface Props {
  children: ReactNode;
}

interface State {
  error: Error | null;
}

/**
 * Catches a workspace that fails to render — most often its code chunk failing to
 * download (offline, or a new deployment replaced the files) — and offers a reload
 * instead of a blank screen. Keyed by workspace in the caller, so switching
 * workspace clears it.
 */
export class WorkspaceErrorBoundary extends Component<Props, State> {
  override state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('Workspace failed to render', error, info.componentStack);
  }

  override render(): ReactNode {
    const { error } = this.state;
    if (!error) return this.props.children;
    const chunk = /dynamically imported module|Loading chunk|Importing a module script/i.test(
      error.message,
    );
    return (
      <div className="flex h-full items-center justify-center p-6">
        <EmptyState
          icon={CircleAlert}
          title={chunk ? 'This workspace could not be loaded' : 'This workspace hit an error'}
          description={
            chunk
              ? 'Its code did not download — check that the JARVIS server is running, then reload.'
              : error.message || 'Something went wrong while showing this workspace.'
          }
          actions={
            <Button onClick={() => window.location.reload()}>
              <RefreshCw /> Reload JARVIS
            </Button>
          }
        />
      </div>
    );
  }
}
