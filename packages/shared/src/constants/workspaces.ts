/**
 * The JARVIS workspaces (PROMPT.md §4). Each workspace is a top-level working area
 * reachable from the workspace bar, the sidebar and the command palette. `label` is the
 * Stark name; `plainLabel` is shown when the Stark theme is turned off in Settings.
 */
export const WORKSPACES = [
  {
    id: 'overview',
    label: 'Overview',
    plainLabel: 'Overview',
    description: 'Server health, size and relationship summary.',
    shortcut: '1',
    requiresConnection: true,
  },
  {
    // Schema Explorer, Table Structure and Database Management in one place.
    id: 'schema',
    label: 'Schematics',
    plainLabel: 'Schema',
    description: 'Browse every object, change table structure, and create, rename or drop objects.',
    shortcut: '2',
    requiresConnection: true,
  },
  {
    id: 'relationships',
    label: 'Holomap',
    plainLabel: 'Diagram',
    description: 'Interactive entity-relationship diagram.',
    shortcut: '3',
    requiresConnection: true,
  },
  {
    // Data Explorer and Query Builder in one place: Browse, Build and SQL modes.
    id: 'query',
    label: 'Workshop',
    plainLabel: 'Query',
    description: 'Browse and edit table data, build queries visually, or write SQL.',
    shortcut: '4',
    requiresConnection: true,
  },
] as const;

export type WorkspaceId = (typeof WORKSPACES)[number]['id'];
export type WorkspaceDefinition = (typeof WORKSPACES)[number];

export const WORKSPACE_IDS = WORKSPACES.map((w) => w.id) as readonly WorkspaceId[];

export function isWorkspaceId(value: string): value is WorkspaceId {
  return (WORKSPACE_IDS as readonly string[]).includes(value);
}

export function getWorkspace(id: WorkspaceId): WorkspaceDefinition {
  const workspace = WORKSPACES.find((w) => w.id === id);
  if (!workspace) throw new Error(`Unknown workspace: ${id}`);
  return workspace;
}
