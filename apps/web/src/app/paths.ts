import type { WorkspaceId } from '@jarvis/shared';
import type { ObjectRef, SectionId } from '@/features/explorer/tree-model';

export const SETTINGS_PATH = '/settings';
export const DEFAULT_WORKSPACE: WorkspaceId = 'overview';

export function workspacePath(id: WorkspaceId): string {
  return `/${id}`;
}

/** Query parameters of the Schema Explorer: the open object and its details tab. */
export const SCHEMA_OBJECT_PARAM = 'object';
export const SCHEMA_TAB_PARAM = 'tab';

export type SchemaTab = SectionId | 'definition';

/** Deep link to an object in the Schema Explorer, e.g. `/schema?object=table%3AOrders&tab=columns`. */
export function schemaObjectPath(ref: ObjectRef | null, tab?: SchemaTab): string {
  const params = new URLSearchParams();
  if (ref) params.set(SCHEMA_OBJECT_PARAM, `${ref.kind}:${ref.name}`);
  if (ref && tab) params.set(SCHEMA_TAB_PARAM, tab);
  const query = params.toString();
  return `${workspacePath('schema')}${query ? `?${query}` : ''}`;
}
