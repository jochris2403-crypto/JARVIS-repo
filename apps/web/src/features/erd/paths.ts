import { workspacePath } from '@/app/paths';

export const RELATIONSHIPS_TABLE_PARAM = 'table';
export const RELATIONSHIPS_VIEW_PARAM = 'view';

/**
 * `/relationships` lists the tables; `?table=<name>` shows one table and what it is
 * related to; `?view=diagram` draws the whole database.
 */
export function relationshipsPath(table: string | null, view?: 'diagram'): string {
  const params = new URLSearchParams();
  if (table) params.set(RELATIONSHIPS_TABLE_PARAM, table);
  if (view) params.set(RELATIONSHIPS_VIEW_PARAM, view);
  const query = params.toString();
  return `${workspacePath('relationships')}${query ? `?${query}` : ''}`;
}
