import { APP_TAGLINE } from './app.js';

/**
 * The modules of the S.T.A.R.K. suite. Each is a set of views with its own
 * sidebar, top-bar context and shortcuts; the shell switches between them.
 */
export const MODULES = [
  {
    id: 'jarvis',
    name: 'J.A.R.V.I.S.',
    shortName: 'JARVIS',
    tagline: APP_TAGLINE,
    description: 'Visual MySQL exploration and management.',
  },
  {
    id: 'edith',
    name: 'E.D.I.T.H.',
    shortName: 'EDITH',
    tagline: 'Every Diff, Index, Tree & History',
    description: 'Interactive Git version-control playground.',
  },
  {
    id: 'friday',
    name: 'F.R.I.D.A.Y.',
    shortName: 'FRIDAY',
    tagline: 'Find, Read, Inspect, Develop — All Yours',
    description: 'Code editor for your repositories: files, search and conflict resolution.',
  },
] as const;

export type ModuleId = (typeof MODULES)[number]['id'];
export type ModuleDefinition = (typeof MODULES)[number];

export function getModule(id: ModuleId): ModuleDefinition {
  const found = MODULES.find((m) => m.id === id);
  if (!found) throw new Error(`Unknown module: ${id}`);
  return found;
}

/** The views of E.D.I.T.H., the Git module. Routed at `/edith/<id>`. */
export const EDITH_VIEWS = [
  {
    id: 'changes',
    label: 'Changes',
    description: 'Working-tree status: stage, unstage, discard and commit.',
    shortcut: '1',
  },
  {
    id: 'conflicts',
    label: 'Conflicts',
    description:
      'Files with merge conflicts: jump to each conflict, accept a side or edit, mark resolved.',
    shortcut: '2',
  },
  {
    id: 'history',
    label: 'History',
    description: 'Commit graph across branches: cherry-pick, revert and reset.',
    shortcut: '3',
  },
  {
    id: 'branches',
    label: 'Branches',
    description: 'Create, switch, merge, rename and delete branches and tags.',
    shortcut: '4',
  },
  {
    id: 'remotes',
    label: 'Remotes',
    description: 'Fetch, pull and push; add and edit remotes.',
    shortcut: '5',
  },
  {
    id: 'worktrees',
    label: 'Worktrees',
    description: 'Check out several branches side by side.',
    shortcut: '6',
  },
  {
    id: 'stash',
    label: 'Stash',
    description: 'Shelve work in progress and bring it back later.',
    shortcut: '7',
  },
  {
    id: 'rebase',
    label: 'Interactive Rebase',
    description: 'Reorder, reword, squash, edit and drop commits.',
    shortcut: '8',
  },
  {
    id: 'reset',
    label: 'Reset',
    description: 'Move the branch back to an earlier commit (soft, mixed or hard), with a backup.',
    shortcut: '9',
  },
] as const;

export type EdithViewId = (typeof EDITH_VIEWS)[number]['id'];
export type EdithViewDefinition = (typeof EDITH_VIEWS)[number];

export const EDITH_VIEW_IDS = EDITH_VIEWS.map((v) => v.id) as readonly EdithViewId[];

export function isEdithViewId(value: string): value is EdithViewId {
  return (EDITH_VIEW_IDS as readonly string[]).includes(value);
}

/** The views of F.R.I.D.A.Y., the code editor. Each picks the side panel; the editor stays. Routed at `/friday/<id>`. */
export const FRIDAY_VIEWS = [
  {
    id: 'explorer',
    label: 'Explorer',
    description: 'Browse, open, create, rename and delete files.',
    shortcut: '1',
  },
  {
    id: 'search',
    label: 'Search',
    description: 'Find text in every file of the repository.',
    shortcut: '2',
  },
  {
    id: 'extensions',
    label: 'Extensions',
    description: 'Formatters and editor add-ons: enable the ones you want.',
    shortcut: '3',
  },
] as const;

export type FridayViewId = (typeof FRIDAY_VIEWS)[number]['id'];

export const FRIDAY_VIEW_IDS = FRIDAY_VIEWS.map((v) => v.id) as readonly FridayViewId[];

export function isFridayViewId(value: string): value is FridayViewId {
  return (FRIDAY_VIEW_IDS as readonly string[]).includes(value);
}
