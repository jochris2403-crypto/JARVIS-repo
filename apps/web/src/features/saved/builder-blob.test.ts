import { describe, expect, it } from 'vitest';
import { addTable, emptyState, newId } from '@/features/query/model';
import { DEMO_SCHEMA } from '@/test/fake-api';
import { BUILDER_BLOB_VERSION, restoreBuilderState, toBuilderBlob } from './builder-blob';

describe('builder state blobs', () => {
  it('round-trips with fresh ids and references that follow them', () => {
    const state = addTable(emptyState(), DEMO_SCHEMA, 'customers');
    const tableId = state.tables[0]!.id;
    const withColumn = {
      ...state,
      columns: [{ id: 'c999', tableId, column: 'name', alias: '' }],
    };
    const blob = JSON.parse(JSON.stringify(toBuilderBlob(withColumn))) as ReturnType<
      typeof toBuilderBlob
    >;
    const restored = restoreBuilderState(blob)!;
    expect(restored.tables.map((t) => t.table)).toEqual(['customers']);
    expect(restored.tables[0]!.id).not.toBe(tableId);
    expect(restored.columns[0]!.tableId).toBe(restored.tables[0]!.id);
    // Ids handed out later never clash with restored ones.
    const later = newId(restored.tables[0]!.id.charAt(0));
    expect(later).not.toBe(restored.tables[0]!.id);
  });

  it('fills in fields the stored state does not have, at every level', () => {
    // A condition saved before subqueries and JSON paths existed.
    const restored = restoreBuilderState({
      version: BUILDER_BLOB_VERSION,
      state: {
        tables: [{ id: 't1', table: 'orders', alias: 'orders', join: null }],
        where: {
          kind: 'group',
          id: 'g1',
          op: 'and',
          items: [
            {
              kind: 'condition',
              id: 'w1',
              left: { kind: 'column', tableId: 't1', column: 'total' },
              operator: 'gt',
              value: '10',
            },
          ],
        },
        futureOption: { enabled: true },
      },
    })!;
    expect(restored.limit).toBe(emptyState().limit);
    const [condition] = restored.where.items;
    expect(condition).toMatchObject({
      kind: 'condition',
      operator: 'gt',
      value: '10',
      subquery: null,
      jsonPath: '',
      values: [],
    });
    // The left operand still points at the (renumbered) table.
    expect(condition).toMatchObject({ left: { tableId: restored.tables[0]!.id } });
    // Fields the builder does not know are not carried along.
    expect('futureOption' in restored).toBe(false);
  });

  it('rejects other versions and shapes it cannot use', () => {
    const tables = [{ id: 't1', table: 'orders', alias: 'orders', join: null }];
    expect(restoreBuilderState(null)).toBeNull();
    expect(restoreBuilderState({ version: 99, state: { tables } })).toBeNull();
    expect(restoreBuilderState({ version: 1, state: { tables: [] } })).toBeNull();
    expect(restoreBuilderState({ version: 1, state: { tables, where: 'x' } })).toBeNull();
    expect(restoreBuilderState({ version: 1, state: 'nope' })).toBeNull();
  });
});
