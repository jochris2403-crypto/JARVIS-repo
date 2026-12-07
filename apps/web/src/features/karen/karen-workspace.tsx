import { type KarenViewId } from '@jarvis/shared';
import { RefreshCw, Send } from 'lucide-react';
import { useEffect, type ComponentType } from 'react';
import { KAREN_VIEW_ICONS } from '@/app/modules';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { EnvironmentsView } from './environments-view';
import { HistoryView } from './history-view';
import { useKarenStore } from './karen-store';
import { RequestsView } from './requests-view';
import { useNames } from '@/lib/names';

const VIEWS: Record<KarenViewId, ComponentType> = {
  requests: RequestsView,
  environments: EnvironmentsView,
  history: HistoryView,
};

/** K.A.R.E.N. — the API playground. */
export function KarenWorkspace({ view }: { view: KarenViewId }) {
  const loadAll = useKarenStore((s) => s.loadAll);
  const loadError = useKarenStore((s) => s.loadError);
  const loaded = useKarenStore((s) => s.environments !== null);
  const n = useNames();
  const Icon = KAREN_VIEW_ICONS[view];
  const View = VIEWS[view];

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  return (
    <div className="relative flex h-full flex-col bg-bg">
      <h1 className="sr-only">
        <Icon /> {n.module('karen')}: {view}
      </h1>
      {loadError && !loaded ? (
        <EmptyState
          icon={Send}
          title={`${n.module('karen')} could not load`}
          description={loadError}
          actions={
            <Button size="sm" onClick={() => void loadAll()}>
              <RefreshCw /> Retry
            </Button>
          }
        />
      ) : (
        <div className="min-h-0 flex-1">
          <View />
        </div>
      )}
    </div>
  );
}
