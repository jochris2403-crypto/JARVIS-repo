import type { QueryResult, QuerySpec } from '@jarvis/shared';
import { describe, expect, it } from 'vitest';
import { DEMO_SCHEMA } from '@/test/fake-api';
import { changeCount, diffResults, keyColumns } from './live';

const result = (rows: QueryResult['rows']): QueryResult => ({
  sql: '',
  displaySql: '',
  columns: [
    { name: 'id', table: 'c', dataType: 'int', numeric: true },
    { name: 'name', table: 'c', dataType: 'varchar', numeric: false },
  ],
  rows,
  rowCount: rows.length,
  durationMs: 1,
  limit: 100,
  offset: 0,
});

const spec = (overrides: Partial<QuerySpec> = {}): QuerySpec => ({
  distinct: false,
  from: { table: 'customers', alias: 'c' },
  joins: [],
  select: [],
  where: null,
  groupBy: [],
  having: null,
  orderBy: [],
  limit: 100,
  offset: 0,
  ...overrides,
});

describe('live result diff', () => {
  it('matches rows by primary key, so inserts and deletes do not mark everything changed', () => {
    const before = result([
      [1, 'Ada'],
      [2, 'Bob'],
      [3, 'Cy'],
    ]);
    const after = result([
      [0, 'New'], // inserted first
      [1, 'Ada'],
      [3, 'Cyrus'], // changed; row 2 deleted
    ]);
    const keys = keyColumns(after, spec(), DEMO_SCHEMA);
    expect(keys).toEqual([0]);
    const changes = diffResults(before, after, keys);
    expect([...changes.added]).toEqual([0]);
    expect([...changes.cells]).toEqual(['2:1']);
    expect(changes.removed).toBe(1);
    expect(changes.matchedBy).toBe('key');
    expect(changeCount(changes)).toBe(3);
  });

  it('falls back to positions without the key, or with joins or grouping', () => {
    const withoutKey = {
      ...result([['Ada']]),
      columns: [{ name: 'name', table: 'c', dataType: 'varchar', numeric: false }],
    };
    expect(keyColumns(withoutKey, spec(), DEMO_SCHEMA)).toBeNull();
    const joined = spec({ joins: [{ type: 'inner', table: 'orders', alias: 'o', on: [] }] });
    expect(keyColumns(result([]), joined, DEMO_SCHEMA)).toBeNull();
    expect(
      keyColumns(result([]), spec({ groupBy: [{ table: 'c', column: 'name' }] }), DEMO_SCHEMA),
    ).toBeNull();

    const changes = diffResults(
      result([
        [1, 'Ada'],
        [2, 'Bob'],
      ]),
      result([[1, 'Ada']]),
      null,
    );
    expect(changes).toMatchObject({ removed: 1, matchedBy: 'position' });
    expect(changes.cells.size).toBe(0);
  });

  it('reports nothing for identical results, including binary and NULL cells', () => {
    const rows: QueryResult['rows'] = [
      [1, null],
      [2, { binary: 'ff', bytes: 1 }],
    ];
    expect(changeCount(diffResults(result(rows), result(structuredClone(rows)), [0]))).toBe(0);
  });
});
