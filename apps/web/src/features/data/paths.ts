import { CONDITION_OPERATORS, type ConditionOperator } from '@jarvis/shared';
import { TABLE_PARAM, WORKSHOP_MODE_PARAM, workspacePath } from '@/app/paths';

export const DATA_TABLE_PARAM = TABLE_PARAM;
/** Filters handed over in the URL (from foreign-key navigation), as JSON. */
export const DATA_WHERE_PARAM = 'where';

export interface LinkFilter {
  column: string;
  operator: Extract<ConditionOperator, 'eq' | 'isNull'>;
  value: string;
}

/**
 * `/query?mode=browse&table=…&where=[…]`: the Workshop in Browse mode on a table. The
 * link survives reloads and back/forward.
 */
export function dataPath(table: string | null, where: LinkFilter[] = []): string {
  const params = new URLSearchParams();
  params.set(WORKSHOP_MODE_PARAM, 'browse');
  if (table) params.set(DATA_TABLE_PARAM, table);
  if (table && where.length > 0) params.set(DATA_WHERE_PARAM, JSON.stringify(where));
  const query = params.toString();
  return `${workspacePath('query')}?${query}`;
}

/** Reads `where` defensively: it comes from a URL anyone can edit. */
export function parseWhere(value: string | null): LinkFilter[] {
  if (!value) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .flatMap((item: unknown) => {
        if (typeof item !== 'object' || item === null) return [];
        const { column, operator, value: v } = item as Record<string, unknown>;
        if (typeof column !== 'string' || typeof v !== 'string') return [];
        if (operator !== 'eq' && operator !== 'isNull') return [];
        if (!(CONDITION_OPERATORS as readonly string[]).includes(operator)) return [];
        return [{ column, operator, value: v } satisfies LinkFilter];
      })
      .slice(0, 16);
  } catch {
    return [];
  }
}
