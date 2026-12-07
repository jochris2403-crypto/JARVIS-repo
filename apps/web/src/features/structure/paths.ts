import { ACTION_PARAM, SCHEMA_OBJECT_PARAM, schemaObjectPath } from '@/app/paths';

export const STRUCTURE_ACTION_PARAM = ACTION_PARAM;

/**
 * Table dialogs Schematics opens from a link: `create` a table, or `rename`, `drop`
 * or `truncate` the open one.
 */
export type StructureAction = 'create' | 'rename' | 'drop' | 'truncate';

export function parseStructureAction(value: string | null): StructureAction | null {
  return value === 'create' || value === 'rename' || value === 'drop' || value === 'truncate'
    ? value
    : null;
}

/**
 * A table in Schematics, `/schema?object=table:<name>`; `&action=rename|drop|truncate`
 * opens that dialog for it, and `?action=create` opens the create-table dialog.
 */
export function structurePath(table: string | null, action?: StructureAction): string {
  const base = schemaObjectPath(table ? { kind: 'table', name: table } : null);
  if (!action) return base;
  return `${base}${base.includes('?') ? '&' : '?'}${ACTION_PARAM}=${action}`;
}

/** The table open in Schematics (`?object=table:<name>`), if a table is open. */
export function openTableName(params: URLSearchParams): string | null {
  const object = params.get(SCHEMA_OBJECT_PARAM);
  return object?.startsWith('table:') ? object.slice('table:'.length) : null;
}
