import {
  EDITH_TABS,
  edithTabViews,
  FRIDAY_VIEWS,
  HOMER_VIEWS,
  KAREN_VIEWS,
  WORKSPACES,
  getEngine,
  type DatabaseEngine,
  type EdithTabId,
  type EdithViewId,
  type FridayViewId,
  type HomerViewId,
  type KarenViewId,
  type ModuleId,
  type WorkspaceId,
} from '@jarvis/shared';
import {
  Archive,
  Blocks,
  FileDiff,
  GitCompareArrows,
  FolderTree,
  GitMerge,
  TextSearch,
  FolderGit2,
  GitBranch,
  GitFork,
  GitGraph,
  History,
  ListRestart,
  Activity,
  Braces,
  KeyRound,
  Send,
  Server,
  SquareTerminal,
  type LucideIcon,
  Bug,
} from 'lucide-react';
import { workspacePath } from './paths';
import { WORKSPACE_ICONS } from './workspace-icons';

export const EDITH_BASE_PATH = '/edith';
export const DEFAULT_EDITH_VIEW: EdithViewId = 'changes';

export function edithViewPath(id: EdithViewId): string {
  return `${EDITH_BASE_PATH}/${id}`;
}

export const EDITH_VIEW_ICONS: Record<EdithViewId, LucideIcon> = {
  changes: FileDiff,
  conflicts: GitMerge,
  history: GitGraph,
  branches: GitBranch,
  remotes: GitFork,
  worktrees: FolderGit2,
  stash: Archive,
  rebase: ListRestart,
  reset: History,
  diff: GitCompareArrows,
};

/** Suit-Up, Black Box, Multiverse, Armory. */
export const EDITH_TAB_ICONS: Record<EdithTabId, LucideIcon> = {
  changes: FileDiff,
  history: GitGraph,
  branches: GitFork,
  stash: Archive,
};

export const FRIDAY_BASE_PATH = '/friday';
export const DEFAULT_FRIDAY_VIEW: FridayViewId = 'explorer';

export function fridayViewPath(id: FridayViewId): string {
  return `${FRIDAY_BASE_PATH}/${id}`;
}

export const FRIDAY_VIEW_ICONS: Record<FridayViewId, LucideIcon> = {
  explorer: FolderTree,
  search: TextSearch,
  extensions: Blocks,
  zoho: Server,
  debug: Bug,
};

export const HOMER_BASE_PATH = '/homer';
export const DEFAULT_HOMER_VIEW: HomerViewId = 'keys';

export function homerViewPath(id: HomerViewId): string {
  return `${HOMER_BASE_PATH}/${id}`;
}

export const HOMER_VIEW_ICONS: Record<HomerViewId, LucideIcon> = {
  keys: KeyRound,
  console: SquareTerminal,
  server: Activity,
};

export const KAREN_BASE_PATH = '/karen';
export const DEFAULT_KAREN_VIEW: KarenViewId = 'requests';

export function karenViewPath(id: KarenViewId): string {
  return `${KAREN_BASE_PATH}/${id}`;
}

export const KAREN_VIEW_ICONS: Record<KarenViewId, LucideIcon> = {
  requests: Send,
  environments: Braces,
  history: History,
};

/** One entry of a module's navigation: tabs, command palette, Alt+digit shortcuts. */
export interface ModuleNavItem {
  id: string;
  /** The Stark name, or the plain one when `moduleNav` is asked for plain names. */
  label: string;
  /** The name shown with the Stark theme off. */
  plainLabel: string;
  description: string;
  shortcut: string;
  path: string;
  icon: LucideIcon;
  /** Other paths that also mark this tab as current (an E.D.I.T.H. tab's other views). */
  alsoActiveAt?: readonly string[];
}

export const MODULE_NAV: Record<ModuleId, readonly ModuleNavItem[]> = {
  jarvis: WORKSPACES.map((w) => ({
    id: w.id,
    label: w.label,
    plainLabel: w.plainLabel,
    description: w.description,
    shortcut: w.shortcut,
    path: workspacePath(w.id),
    icon: WORKSPACE_ICONS[w.id],
  })),
  edith: EDITH_TABS.map((t) => ({
    id: t.id,
    label: t.label,
    plainLabel: t.plainLabel,
    description: t.description,
    shortcut: t.shortcut,
    path: edithViewPath(t.id),
    icon: EDITH_TAB_ICONS[t.id],
    alsoActiveAt: edithTabViews(t.id)
      .slice(1)
      .map((v) => edithViewPath(v.id)),
  })),
  friday: FRIDAY_VIEWS.map((v) => ({
    id: v.id,
    label: v.starkLabel,
    plainLabel: v.label,
    description: v.description,
    shortcut: v.shortcut,
    path: fridayViewPath(v.id),
    icon: FRIDAY_VIEW_ICONS[v.id],
  })),
  homer: HOMER_VIEWS.map((v) => ({
    id: v.id,
    label: v.starkLabel,
    plainLabel: v.label,
    description: v.description,
    shortcut: v.shortcut,
    path: homerViewPath(v.id),
    icon: HOMER_VIEW_ICONS[v.id],
  })),
  karen: KAREN_VIEWS.map((v) => ({
    id: v.id,
    label: v.starkLabel,
    plainLabel: v.label,
    description: v.description,
    shortcut: v.shortcut,
    path: karenViewPath(v.id),
    icon: KAREN_VIEW_ICONS[v.id],
  })),
};

/** Per-engine names and descriptions for the database tabs (keyspaces on Cassandra, indices on Elasticsearch). */
function engineItem(item: ModuleNavItem, engine: DatabaseEngine): ModuleNavItem {
  const def = getEngine(engine);
  const names = def.tabLabels?.[item.id as WorkspaceId];
  const named = names ? { ...item, label: names.stark, plainLabel: names.plain } : item;
  if (item.id === 'query') {
    if (engine === 'elasticsearch') {
      return {
        ...named,
        description:
          'Discover documents (search, sort, page), or run ES|QL and console requests (GET /index/_search …).',
      };
    }
    const browse = def.editRows
      ? 'Browse and edit table data'
      : def.pagedData
        ? 'Browse table data (read-only)'
        : 'Page through table data or read one partition (read-only)';
    const build = !def.visualQuery
      ? ''
      : def.language === 'CQL'
        ? ', build CQL reads of one table visually'
        : ', build queries visually';
    return { ...named, description: `${browse}${build}, or write ${def.language}.` };
  }
  if (item.id === 'overview') {
    return { ...named, description: `${def.label} server and ${def.databaseNoun} summary.` };
  }
  if (item.id === 'schema') {
    return {
      ...named,
      description: !def.ddlTools
        ? `Browse every ${def.tableNoun} of the ${def.databaseNoun}: its ${def.columnNounPlural}, ${engine === 'elasticsearch' ? 'mappings and settings' : 'keys, indexes and definition'}.`
        : `Browse every object in a ${def.databaseNoun}, change table structure, and create, rename or drop objects.`,
    };
  }
  return named;
}

/**
 * A module's navigation. V.E.R.O.N.I.C.A.'s tabs depend on the active connection's
 * engine (Cassandra has no Holomap); the
 * shortcuts are renumbered so Alt+1…n always follow the tabs on screen. With `stark`
 * false (the Stark theme turned off) every tab carries its plain name.
 */
export function moduleNav(
  module: ModuleId,
  engine: DatabaseEngine | undefined,
  stark = true,
): readonly ModuleNavItem[] {
  const named = (items: readonly ModuleNavItem[]) =>
    stark ? items : items.map((item) => ({ ...item, label: item.plainLabel }));
  if (module !== 'jarvis' || !engine || engine === 'mysql') return named(MODULE_NAV[module]);
  // Every other engine gets its own names and descriptions, and only its tabs.
  const allowed = getEngine(engine).workspaces;
  return named(
    MODULE_NAV.jarvis
      .filter((item) => (allowed as readonly string[]).includes(item.id))
      .map((item, index) => ({ ...engineItem(item, engine), shortcut: String(index + 1) })),
  );
}

/** Where a module opens when switched to. */
export const MODULE_HOME: Record<ModuleId, string> = {
  jarvis: MODULE_NAV.jarvis[0]!.path,
  edith: edithViewPath(DEFAULT_EDITH_VIEW),
  friday: fridayViewPath(DEFAULT_FRIDAY_VIEW),
  homer: homerViewPath(DEFAULT_HOMER_VIEW),
  karen: karenViewPath(DEFAULT_KAREN_VIEW),
};

/** The module a path belongs to, or null for suite pages (settings, not found). */
export function moduleOfPath(pathname: string): ModuleId | null {
  if (pathname === EDITH_BASE_PATH || pathname.startsWith(`${EDITH_BASE_PATH}/`)) return 'edith';
  if (pathname === FRIDAY_BASE_PATH || pathname.startsWith(`${FRIDAY_BASE_PATH}/`)) return 'friday';
  if (pathname === HOMER_BASE_PATH || pathname.startsWith(`${HOMER_BASE_PATH}/`)) return 'homer';
  if (pathname === KAREN_BASE_PATH || pathname.startsWith(`${KAREN_BASE_PATH}/`)) return 'karen';
  if (
    MODULE_NAV.jarvis.some((item) => pathname === item.path || pathname.startsWith(`${item.path}/`))
  )
    return 'jarvis';
  return null;
}
