import {
  EDITH_TABS,
  getEngine,
  getModule,
  type DatabaseEngine,
  getWorkspace,
  type EdithTabId,
  type ModuleId,
  type WorkspaceId,
} from '@jarvis/shared';
import { useConnectionStore } from '@/stores/connection-store';
import { useUiStore } from '@/stores/ui-store';

/**
 * The names the interface shows for modules and tabs. With the Stark theme on (the
 * default) they are the Marvel names (F.R.I.D.A.Y., Schematics, Suit-Up…); turned off in
 * Settings, plain ones (Code, Schema, Changes…). The suite itself stays S.T.A.R.K.
 */
export interface Names {
  stark: boolean;
  /** Full module name: "E.D.I.T.H." or "Git". */
  module: (id: ModuleId) => string;
  /** Compact module name, for the module bar: "EDITH" or "Git". */
  short: (id: ModuleId) => string;
  /** A V.E.R.O.N.I.C.A. tab: "Workshop" or "Query". */
  workspace: (id: WorkspaceId) => string;
  /** An E.D.I.T.H. tab: "Black Box" or "History". */
  edithTab: (id: EdithTabId) => string;
  /** Who acts, in sentences like "… forgets this repository": "E.D.I.T.H." or "STARK". */
  actor: (id: ModuleId) => string;
}

export function namesFor(stark: boolean, engine?: DatabaseEngine): Names {
  // Some engines name a tab their own way (Elasticsearch: "Mappings", "Search").
  const own = engine ? getEngine(engine).tabLabels : undefined;
  return {
    stark,
    module: (id) => (stark ? getModule(id).name : getModule(id).plainName),
    short: (id) => (stark ? getModule(id).shortName : getModule(id).plainName),
    workspace: (id) => {
      const label = own?.[id];
      if (label) return stark ? label.stark : label.plain;
      return stark ? getWorkspace(id).label : getWorkspace(id).plainLabel;
    },
    actor: (id) => (stark ? getModule(id).name : 'STARK'),
    edithTab: (id) => {
      const tab = EDITH_TABS.find((t) => t.id === id)!;
      return stark ? tab.label : tab.plainLabel;
    },
  };
}

const cache = new Map<string, Names>();

/** The names for a theme and the active connection's engine (built once each). */
function cached(stark: boolean, engine: DatabaseEngine | undefined): Names {
  const key = `${stark}:${engine ?? ''}`;
  let found = cache.get(key);
  if (!found) {
    found = namesFor(stark, engine);
    cache.set(key, found);
  }
  return found;
}

const activeEngineOf = (s: ReturnType<typeof useConnectionStore.getState>) =>
  s.profiles.find((p) => p.id === s.activeId)?.engine;

/** The current names, outside React (toasts, terminal banners, command labels). */
export function names(): Names {
  return cached(useUiStore.getState().starkTheme, activeEngineOf(useConnectionStore.getState()));
}

/** The current names; re-renders when the Stark theme is toggled or the engine changes. */
export function useNames(): Names {
  const stark = useUiStore((s) => s.starkTheme);
  const engine = useConnectionStore(activeEngineOf);
  return cached(stark, engine);
}
