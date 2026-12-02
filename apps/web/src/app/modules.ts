import {
  EDITH_VIEWS,
  FRIDAY_VIEWS,
  WORKSPACES,
  type EdithViewId,
  type FridayViewId,
  type ModuleId,
} from '@jarvis/shared';
import {
  Archive,
  Blocks,
  FileDiff,
  FolderTree,
  GitMerge,
  TextSearch,
  FolderGit2,
  GitBranch,
  GitFork,
  GitGraph,
  History,
  ListRestart,
  type LucideIcon,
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
};

/** One entry of a module's navigation: tabs, command palette, Alt+digit shortcuts. */
export interface ModuleNavItem {
  id: string;
  label: string;
  description: string;
  shortcut: string;
  path: string;
  icon: LucideIcon;
}

export const MODULE_NAV: Record<ModuleId, readonly ModuleNavItem[]> = {
  jarvis: WORKSPACES.map((w) => ({
    id: w.id,
    label: w.label,
    description: w.description,
    shortcut: w.shortcut,
    path: workspacePath(w.id),
    icon: WORKSPACE_ICONS[w.id],
  })),
  edith: EDITH_VIEWS.map((v) => ({
    id: v.id,
    label: v.label,
    description: v.description,
    shortcut: v.shortcut,
    path: edithViewPath(v.id),
    icon: EDITH_VIEW_ICONS[v.id],
  })),
  friday: FRIDAY_VIEWS.map((v) => ({
    id: v.id,
    label: v.label,
    description: v.description,
    shortcut: v.shortcut,
    path: fridayViewPath(v.id),
    icon: FRIDAY_VIEW_ICONS[v.id],
  })),
};

/** Where a module opens when switched to. */
export const MODULE_HOME: Record<ModuleId, string> = {
  jarvis: MODULE_NAV.jarvis[0]!.path,
  edith: edithViewPath(DEFAULT_EDITH_VIEW),
  friday: fridayViewPath(DEFAULT_FRIDAY_VIEW),
};

/** The module a path belongs to, or null for suite pages (settings, not found). */
export function moduleOfPath(pathname: string): ModuleId | null {
  if (pathname === EDITH_BASE_PATH || pathname.startsWith(`${EDITH_BASE_PATH}/`)) return 'edith';
  if (pathname === FRIDAY_BASE_PATH || pathname.startsWith(`${FRIDAY_BASE_PATH}/`)) return 'friday';
  if (
    MODULE_NAV.jarvis.some((item) => pathname === item.path || pathname.startsWith(`${item.path}/`))
  )
    return 'jarvis';
  return null;
}
