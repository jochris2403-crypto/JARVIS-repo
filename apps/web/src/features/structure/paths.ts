import { workspacePath } from '@/app/paths';

export const STRUCTURE_TABLE_PARAM = 'table';
export const STRUCTURE_ACTION_PARAM = 'action';

/** Dialogs that can be opened from a link (the Database Management workspace links here). */
export type StructureAction = 'create' | 'rename' | 'drop';

export function parseStructureAction(value: string | null): StructureAction | null {
  return value === 'create' || value === 'rename' || value === 'drop' ? value : null;
}

/**
 * `/structure?table=<name>` selects a table; `&action=rename|drop` opens that dialog
 * for it, and `?action=create` opens the create-table dialog.
 */
export function structurePath(table: string | null, action?: StructureAction): string {
  const params = new URLSearchParams();
  if (table) params.set(STRUCTURE_TABLE_PARAM, table);
  if (action) params.set(STRUCTURE_ACTION_PARAM, action);
  const query = params.toString();
  return `${workspacePath('structure')}${query ? `?${query}` : ''}`;
}
