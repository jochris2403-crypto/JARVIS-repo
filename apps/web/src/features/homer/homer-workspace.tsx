import { type HomerViewId } from '@jarvis/shared';
import { DatabaseZap, Plus, RefreshCw } from 'lucide-react';
import { useEffect, type ComponentType } from 'react';
import { HOMER_VIEW_ICONS } from '@/app/modules';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Spinner } from '@/components/ui/spinner';
import { ConsoleView } from './console-view';
import { selectActiveConnection, selectDb, useHomerStore } from './homer-store';
import { KeysView } from './keys-view';
import { ServerView } from './server-view';
import { useNames } from '@/lib/names';

const VIEWS: Record<HomerViewId, ComponentType> = {
  keys: KeysView,
  console: ConsoleView,
  server: ServerView,
};

/** H.O.M.E.R. — the Redis module. Needs a saved Redis connection. */
export function HomerWorkspace({ view }: { view: HomerViewId }) {
  const loaded = useHomerStore((s) => s.loaded);
  const loadError = useHomerStore((s) => s.loadError);
  const connections = useHomerStore((s) => s.connections);
  const active = useHomerStore(selectActiveConnection);
  const db = useHomerStore(selectDb);
  const load = useHomerStore((s) => s.load);
  const openDialog = useHomerStore((s) => s.openDialog);
  const n = useNames();
  const Icon = HOMER_VIEW_ICONS[view];
  const View = VIEWS[view];

  useEffect(() => {
    if (!loaded) void load();
  }, [loaded, load]);

  let body;
  if (!loaded) {
    body = (
      <div className="flex h-full items-center justify-center gap-2 text-xs text-fg-muted">
        <Spinner /> {n.stark ? 'Waking up H.O.M.E.R.…' : 'Loading Redis connections…'}
      </div>
    );
  } else if (loadError) {
    body = (
      <EmptyState
        icon={DatabaseZap}
        title="Could not load Redis connections"
        description={loadError}
        actions={
          <Button size="sm" onClick={() => void load()}>
            <RefreshCw /> Retry
          </Button>
        }
      />
    );
  } else if (connections.length > 0 && !active) {
    body = (
      <EmptyState
        size="lg"
        icon={DatabaseZap}
        title="Pick a Redis connection"
        description={`Choose a connection from the list on the left to connect to it. ${n.stark ? 'H.O.M.E.R. does not connect' : 'Nothing connects'} on its own.`}
        actions={
          <Button onClick={() => openDialog({ mode: 'create' })}>
            <Plus /> Add Redis connection
          </Button>
        }
      />
    );
  } else if (connections.length === 0 || !active) {
    body = (
      <EmptyState
        size="lg"
        icon={DatabaseZap}
        title={n.module('homer')}
        description={
          n.stark
            ? 'Hashes, objects, memory, expiry and records: add a Redis server and H.O.M.E.R. will browse its keys, edit every data type, run commands and watch the server.'
            : 'Add a Redis server to browse its keys, edit every data type, run commands and watch the server.'
        }
        actions={
          <Button variant="primary" onClick={() => openDialog({ mode: 'create' })}>
            <Plus /> Add Redis connection
          </Button>
        }
      />
    );
  } else {
    body = <View key={`${active.id}:${view === 'server' ? '' : db}`} />;
  }

  return (
    <div className="relative flex h-full flex-col bg-bg">
      <h1 className="sr-only">
        <Icon /> {n.module('homer')}: {view}
      </h1>
      <div className="min-h-0 flex-1">{body}</div>
    </div>
  );
}
