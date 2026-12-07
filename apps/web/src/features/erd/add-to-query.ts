import type { DatabaseSchema } from '@jarvis/shared';
import { addTable } from '@/features/query/model';
import { useConnectionStore } from '@/stores/connection-store';
import { useQueryStore } from '@/stores/query-store';
import { useSqlStore } from '@/stores/sql-store';
import { joinOrder, type ErdRelationship } from './graph';

/**
 * Adds tables to the query draft in an order the builder can join and switches it to
 * the visual builder. The caller then opens the Query workspace.
 */
export function addTablesToQuery(
  schema: DatabaseSchema,
  relationships: readonly ErdRelationship[],
  tables: readonly string[],
): void {
  const { activeId } = useConnectionStore.getState();
  const query = useQueryStore.getState();
  query.ensureContext(`${activeId}:${schema.database}`);
  const present = new Set(useQueryStore.getState().builder.tables.map((t) => t.table));
  const additions = joinOrder(relationships, [...tables]).filter((name) => !present.has(name));
  query.update((builder) =>
    additions.reduce((state, name) => addTable(state, schema, name), builder),
  );
  useSqlStore.getState().setMode('visual');
}
