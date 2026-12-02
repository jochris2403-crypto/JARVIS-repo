import { lazy, Suspense } from 'react';
import { Spinner } from '@/components/ui/spinner';

// The conflict editor brings CodeMirror with it: loaded only when this tab opens.
const ConflictsWorkspace = lazy(() =>
  import('../friday/conflicts-workspace').then((m) => ({ default: m.ConflictsWorkspace })),
);

/** Conflicted files and a full editor to resolve them. */
export function ConflictsView() {
  return (
    <Suspense
      fallback={
        <div className="flex h-full items-center justify-center gap-2 text-xs text-fg-muted">
          <Spinner className="size-3.5" /> Loading the conflict editor…
        </div>
      }
    >
      <ConflictsWorkspace />
    </Suspense>
  );
}
