import type { BuilderStateBlob, QueryModeName } from '@jarvis/shared';
import { useConnectionStore } from '@/stores/connection-store';
import { useQueryStore } from '@/stores/query-store';
import { useSqlStore } from '@/stores/sql-store';
import { toBuilderBlob } from './builder-blob';
import { names } from '@/lib/names';

export interface CurrentQuery {
  connectionId: string;
  database: string;
  mode: QueryModeName;
  sql: string;
  builder: BuilderStateBlob | null;
  /** A short default name, e.g. the first table. */
  suggestedName: string;
}

/**
 * The query on screen in the Workshop, ready to save — or a reason it cannot be
 * saved yet. Visual queries keep their builder state plus the last generated SQL.
 */
export function currentQuery(): CurrentQuery | { problem: string } {
  const { activeId, activeDatabase } = useConnectionStore.getState();
  if (!activeId || !activeDatabase) return { problem: 'Open a connection first.' };
  const { mode, text } = useSqlStore.getState();
  if (mode === 'browse')
    return {
      problem: `Switch the ${names().workspace('query')} to Build or SQL to save a query.`,
    };
  if (mode === 'sql') {
    const sql = text.trim();
    if (!sql) return { problem: 'Type a statement in the editor first.' };
    const firstLine = sql.split('\n')[0]!.trim();
    return {
      connectionId: activeId,
      database: activeDatabase,
      mode,
      sql,
      builder: null,
      suggestedName: firstLine.length > 60 ? `${firstLine.slice(0, 57)}…` : firstLine,
    };
  }
  const { builder, compiled, contextKey } = useQueryStore.getState();
  if (builder.tables.length === 0 || contextKey !== `${activeId}:${activeDatabase}`) {
    return { problem: 'Choose a table in the builder first.' };
  }
  const tables = builder.tables.map((t) => t.table);
  return {
    connectionId: activeId,
    database: activeDatabase,
    mode,
    sql: compiled?.displaySql ?? '',
    builder: toBuilderBlob(builder),
    suggestedName: tables.length > 1 ? `${tables[0]} with ${tables.length - 1} more` : tables[0]!,
  };
}
