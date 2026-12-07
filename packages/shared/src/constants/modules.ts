/**
 * The modules of the S.T.A.R.K. suite. Each is a set of views with its own
 * sidebar, top-bar context and shortcuts; the shell switches between them.
 * Listed in display order; F.R.I.D.A.Y. comes first and is where the app opens.
 * `name` and `shortName` are the Stark names; `plainName` is shown instead when the
 * user turns the Stark theme off in Settings.
 */
export const MODULES = [
  {
    id: 'friday',
    name: 'F.R.I.D.A.Y.',
    shortName: 'FRIDAY',
    plainName: 'Code',
    tagline: 'Find, Read, Inspect, Develop — All Yours',
    description: 'Code editor for your repositories: files, search and conflict resolution.',
  },
  {
    id: 'edith',
    name: 'E.D.I.T.H.',
    shortName: 'EDITH',
    plainName: 'Git',
    tagline: 'Every Diff, Index, Tree & History',
    description: 'Interactive Git version-control playground.',
  },
  {
    // The id (and the /jarvis URLs) predate the rename; only the visible name changed.
    id: 'jarvis',
    name: 'V.E.R.O.N.I.C.A.',
    shortName: 'VERONICA',
    plainName: 'Database',
    tagline: 'Views, Entities, Rows, Objects, Nodes, Indexes, Clusters & Analytics',
    description: 'Database explorer for MySQL, PostgreSQL and Cassandra.',
  },
  {
    id: 'homer',
    name: 'H.O.M.E.R.',
    shortName: 'HOMER',
    plainName: 'Redis',
    tagline: 'Hashes, Objects, Memory, Expiry & Records',
    description:
      'Redis browser: keys and values of every type, a command console and server stats.',
  },
  {
    id: 'karen',
    name: 'K.A.R.E.N.',
    shortName: 'KAREN',
    plainName: 'API',
    tagline: 'Keys, Auth, Requests, Environments & Networking',
    description:
      'API playground: build, send and test HTTP requests, with environments and history.',
  },
] as const;

export type ModuleId = (typeof MODULES)[number]['id'];
export type ModuleDefinition = (typeof MODULES)[number];

export function getModule(id: ModuleId): ModuleDefinition {
  const found = MODULES.find((m) => m.id === id);
  if (!found) throw new Error(`Unknown module: ${id}`);
  return found;
}

/**
 * The tabs of E.D.I.T.H., the Git module. Each groups one or more views (below) and
 * opens on its first; Alt+1…4 switch between them. Routed at `/edith/<first view>`.
 */
export const EDITH_TABS = [
  {
    id: 'changes',
    label: 'Suit-Up',
    plainLabel: 'Changes',
    description: 'Stage, unstage, discard and commit; resolve merge conflicts.',
    shortcut: '1',
  },
  {
    id: 'history',
    label: 'Black Box',
    plainLabel: 'History',
    description:
      'Commit graph, full diffs, reset and interactive rebase: everything that happened, and rewriting it.',
    shortcut: '2',
  },
  {
    id: 'branches',
    label: 'Multiverse',
    plainLabel: 'Branches',
    description: 'Branches and tags, remotes (fetch, pull, push) and worktrees.',
    shortcut: '3',
  },
  {
    id: 'stash',
    label: 'Armory',
    plainLabel: 'Stash',
    description: 'Stash: shelve work in progress and bring it back later.',
    shortcut: '4',
  },
] as const;

export type EdithTabId = (typeof EDITH_TABS)[number]['id'];

/** The views of E.D.I.T.H., each inside one of its tabs. Routed at `/edith/<id>`. */
export const EDITH_VIEWS = [
  {
    id: 'changes',
    tab: 'changes',
    label: 'Changes',
    description: 'Working-tree status: stage, unstage, discard and commit.',
  },
  {
    id: 'conflicts',
    tab: 'changes',
    label: 'Conflicts',
    description:
      'Files with merge conflicts: jump to each conflict, accept a side or edit, mark resolved.',
  },
  {
    id: 'history',
    tab: 'history',
    label: 'History',
    description: 'Commit graph across branches: cherry-pick, revert and reset.',
  },
  {
    id: 'diff',
    tab: 'history',
    label: 'Diff',
    description:
      'The full diff of the working tree, the staging area, a commit or two revisions, file by file.',
  },
  {
    id: 'reset',
    tab: 'history',
    label: 'Reset',
    description: 'Move the branch back to an earlier commit (soft, mixed or hard), with a backup.',
  },
  {
    id: 'rebase',
    tab: 'history',
    label: 'Interactive Rebase',
    description: 'Reorder, reword, squash, edit and drop commits.',
  },
  {
    id: 'branches',
    tab: 'branches',
    label: 'Branches',
    description: 'Create, switch, merge, rebase, rename and delete branches and tags.',
  },
  {
    id: 'remotes',
    tab: 'branches',
    label: 'Remotes',
    description: 'Fetch, pull and push; add and edit remotes.',
  },
  {
    id: 'worktrees',
    tab: 'branches',
    label: 'Worktrees',
    description: 'Check out several branches side by side.',
  },
  {
    id: 'stash',
    tab: 'stash',
    label: 'Stash',
    description: 'Shelve work in progress and bring it back later.',
  },
] as const;

export type EdithViewId = (typeof EDITH_VIEWS)[number]['id'];
export type EdithViewDefinition = (typeof EDITH_VIEWS)[number];

export const EDITH_VIEW_IDS = EDITH_VIEWS.map((v) => v.id) as readonly EdithViewId[];

export function isEdithViewId(value: string): value is EdithViewId {
  return (EDITH_VIEW_IDS as readonly string[]).includes(value);
}

/** The views inside one E.D.I.T.H. tab, in order; the first is where the tab opens. */
export function edithTabViews(tab: EdithTabId): readonly EdithViewDefinition[] {
  return EDITH_VIEWS.filter((v) => v.tab === tab);
}

/** The tab an E.D.I.T.H. view belongs to. */
export function edithTabOf(view: EdithViewId): EdithTabId {
  return EDITH_VIEWS.find((v) => v.id === view)!.tab;
}

/** The views of F.R.I.D.A.Y., the code editor. Each picks the side panel; the editor stays. Routed at `/friday/<id>`. */
/** `label` is the plain name; `starkLabel` is shown with the Stark theme on. */
export const FRIDAY_VIEWS = [
  {
    id: 'explorer',
    label: 'Explorer',
    starkLabel: 'Blueprints',
    description: 'Browse, open, create, rename and delete files.',
    shortcut: '1',
  },
  {
    id: 'search',
    label: 'Search',
    starkLabel: 'Recon',
    description: 'Find text in every file of the repository.',
    shortcut: '2',
  },
  {
    id: 'extensions',
    label: 'Extensions',
    starkLabel: 'Upgrades',
    description: 'Formatters and editor add-ons: enable the ones you want.',
    shortcut: '3',
  },
  {
    id: 'zoho',
    label: 'Zoho Services',
    starkLabel: 'Zoho Services',
    description: 'Clone Zoho service projects, create deployments, build, run and debug them.',
    shortcut: '4',
  },
  {
    id: 'debug',
    label: 'Run and Debug',
    starkLabel: 'Field Test',
    description: 'Debug JavaScript and Java: breakpoints, call stack, variables, watches.',
    shortcut: '5',
  },
] as const;

export type FridayViewId = (typeof FRIDAY_VIEWS)[number]['id'];

export const FRIDAY_VIEW_IDS = FRIDAY_VIEWS.map((v) => v.id) as readonly FridayViewId[];

export function isFridayViewId(value: string): value is FridayViewId {
  return (FRIDAY_VIEW_IDS as readonly string[]).includes(value);
}

/** The views of H.O.M.E.R., the Redis module. Routed at `/homer/<id>`. */
export const HOMER_VIEWS = [
  {
    id: 'keys',
    label: 'Keys',
    starkLabel: 'Vault',
    description: 'Browse, search, view and edit keys of every type.',
    shortcut: '1',
  },
  {
    id: 'console',
    label: 'Console',
    starkLabel: 'Comms',
    description: 'Run Redis commands, with history and completion.',
    shortcut: '2',
  },
  {
    id: 'server',
    label: 'Server',
    starkLabel: 'Reactor',
    description: 'Version, memory, clients, keyspace, statistics and the slow log.',
    shortcut: '3',
  },
] as const;

export type HomerViewId = (typeof HOMER_VIEWS)[number]['id'];

export const HOMER_VIEW_IDS = HOMER_VIEWS.map((v) => v.id) as readonly HomerViewId[];

export function isHomerViewId(value: string): value is HomerViewId {
  return (HOMER_VIEW_IDS as readonly string[]).includes(value);
}

/** The views of K.A.R.E.N., the API playground. Routed at `/karen/<id>`. */
export const KAREN_VIEWS = [
  {
    id: 'requests',
    label: 'Requests',
    starkLabel: 'Uplink',
    description: 'Build and send HTTP requests: method, URL, params, headers, auth and body.',
    shortcut: '1',
  },
  {
    id: 'environments',
    label: 'Environments',
    starkLabel: 'Sectors',
    description: 'Variables such as {{baseUrl}} and tokens, per environment.',
    shortcut: '2',
  },
  {
    id: 'history',
    label: 'History',
    starkLabel: 'Flight Log',
    description: 'Every request sent, with its response; reopen or save any of them.',
    shortcut: '3',
  },
] as const;

export type KarenViewId = (typeof KAREN_VIEWS)[number]['id'];

export const KAREN_VIEW_IDS = KAREN_VIEWS.map((v) => v.id) as readonly KarenViewId[];

export function isKarenViewId(value: string): value is KarenViewId {
  return (KAREN_VIEW_IDS as readonly string[]).includes(value);
}
