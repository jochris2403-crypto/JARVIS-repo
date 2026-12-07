import type { WorkspaceId } from '@jarvis/shared';
import type { ObjectRef, SectionId } from '@/features/explorer/tree-model';

export const SETTINGS_PATH = '/settings';
export const DEFAULT_WORKSPACE: WorkspaceId = 'overview';

export function workspacePath(id: WorkspaceId): string {
  return `/${id}`;
}

/** Query parameters of Schematics: the open object and its details tab. */
export const SCHEMA_OBJECT_PARAM = 'object';
export const SCHEMA_TAB_PARAM = 'tab';

/** A details tab: a tree section, or one of a table's structure tabs. */
export type SchemaTab = SectionId | 'definition' | 'foreign-keys' | 'checks' | 'structure';

/** Deep link to an object in Schematics, e.g. `/schema?object=table%3AOrders&tab=columns`. */
export function schemaObjectPath(ref: ObjectRef | null, tab?: SchemaTab): string {
  const params = new URLSearchParams();
  if (ref) params.set(SCHEMA_OBJECT_PARAM, `${ref.kind}:${ref.name}`);
  if (ref && tab) params.set(SCHEMA_TAB_PARAM, tab);
  const query = params.toString();
  return `${workspacePath('schema')}${query ? `?${query}` : ''}`;
}

/** Query parameter that switches the Workshop to a mode when a link opens it. */
export const WORKSHOP_MODE_PARAM = 'mode';
/** The open table (Workshop Browse mode) or the table an action applies to (Schematics). */
export const TABLE_PARAM = 'table';
/** A table-level dialog Schematics opens from a link: create, rename, drop, truncate. */
export const ACTION_PARAM = 'action';

/**
 * Where a link to a tab that was merged away now goes:
 * - `/data?table=…&where=…` → the Workshop in Browse mode;
 * - `/structure?table=…&action=…` → the table (and dialog) in Schematics;
 * - `/manage` → Schematics.
 */
export function legacyWorkspaceRedirect(pathname: string, search: string): string {
  const params = new URLSearchParams(search);
  if (pathname === '/data') {
    params.set(WORKSHOP_MODE_PARAM, 'browse');
    return `${workspacePath('query')}?${params.toString()}`;
  }
  if (pathname === '/structure') {
    const table = params.get(TABLE_PARAM);
    const next = new URLSearchParams();
    if (table) next.set(SCHEMA_OBJECT_PARAM, `table:${table}`);
    const action = params.get(ACTION_PARAM);
    if (action) next.set(ACTION_PARAM, action);
    const query = next.toString();
    return `${workspacePath('schema')}${query ? `?${query}` : ''}`;
  }
  return workspacePath('schema');
}
