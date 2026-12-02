import { querySpecSchema, type ColumnInfo, type TableInfo } from '@jarvis/shared';
import { describe, expect, it } from 'vitest';
import { DEMO_SCHEMA } from '@/test/fake-api';
import {
  buildWhere,
  columnCategory,
  countSpec,
  exportSpec,
  fetchedColumns,
  isSearchable,
  operatorsFor,
  orderFor,
  pageSpec,
  parseQuickFilter,
  recordSpec,
  rowKey,
  type DataView,
} from './spec';

const orders = DEMO_SCHEMA.tables.find((t) => t.name === 'orders')!;
const view = DEMO_SCHEMA.tables.find((t) => t.name === 'recent_orders')!;

function columnOf(name: string, columnType: string): ColumnInfo {
  return {
    name,
    position: 1,
    dataType: columnType.replace(/[ (].*/, ''),
    columnType,
    nullable: true,
    defaultValue: null,
    isPrimaryKey: false,
    autoIncrement: false,
    generated: false,
    extra: '',
    comment: '',
    charMaxLength: null,
    numericPrecision: null,
    numericScale: null,
  };
}

const dataView = (overrides: Partial<DataView> = {}): DataView => ({
  columns: orders.columns.map((c) => c.name),
  sort: [],
  search: '',
  columnFilters: {},
  filters: { op: 'and', rules: [] },
  page: 0,
  pageSize: 100,
  ...overrides,
});

/** Every spec must pass the server's own validation. */
const valid = <T>(spec: T) => {
  querySpecSchema.parse(spec);
  return spec;
};

describe('page spec', () => {
  it('pages with the primary key as a tie-breaker for stable order', () => {
    const spec = valid(
      pageSpec(
        orders,
        dataView({ sort: [{ column: 'total', direction: 'desc' }], page: 2, pageSize: 50 }),
      ),
    );
    expect(spec.from).toEqual({ table: 'orders', alias: 't' });
    expect(spec.orderBy).toEqual([
      { expr: { kind: 'column', column: { table: 't', column: 'total' } }, direction: 'desc' },
      { expr: { kind: 'column', column: { table: 't', column: 'id' } }, direction: 'asc' },
    ]);
    expect([spec.limit, spec.offset]).toEqual([50, 100]);
  });

  it('does not repeat the key when the user already sorts by it', () => {
    expect(orderFor(orders, [{ column: 'id', direction: 'desc' }])).toHaveLength(1);
  });

  it('fetches the visible columns plus the primary key', () => {
    expect(fetchedColumns(orders, ['total'])).toEqual(['total', 'id']);
    expect(fetchedColumns(orders, ['nope'])).toEqual(['id']);
    // A view has no key: still select something when everything is hidden.
    expect(fetchedColumns(view, [])).toEqual(['id']);
  });

  it('caps the page at the server limit', () => {
    expect(pageSpec(orders, dataView({ pageSize: 5000 })).limit).toBe(1000);
  });
});

describe('filters', () => {
  it('searches every searchable column with literal text matching', () => {
    const { where } = buildWhere(orders, dataView({ search: 'a_b%' }));
    expect(where).toEqual({
      kind: 'group',
      op: 'and',
      items: [
        {
          kind: 'group',
          op: 'or',
          items: ['id', 'customer_id', 'total'].map((column) => ({
            kind: 'condition',
            left: { kind: 'column', column: { table: 't', column } },
            operator: 'contains',
            right: { kind: 'value', value: 'a_b%' },
          })),
        },
      ],
    });
  });

  it('skips binary, JSON and spatial columns in search and chunks wide tables', () => {
    const columns = [
      ...Array.from({ length: 250 }, (_, i) => columnOf(`c${i}`, 'varchar(10)')),
      columnOf('photo', 'blob'),
      columnOf('meta', 'json'),
      columnOf('place', 'point'),
    ];
    const wide: TableInfo = { ...orders, name: 'wide', columns, primaryKey: [] };
    const spec = valid(pageSpec(wide, { ...dataView(), columns: ['c0'], search: 'x' }));
    const search = spec.where!.items[0] as { items: { items: unknown[] }[] };
    expect(search.items).toHaveLength(3); // 100 + 100 + 50
    expect(search.items.map((g) => g.items.length)).toEqual([100, 100, 50]);
    expect(isSearchable(columnOf('photo', 'blob'))).toBe(false);
  });

  it('parses header quick filters by column type', () => {
    const number = orders.columns.find((c) => c.name === 'total')!;
    const text = columnOf('name', 'varchar(80)');
    expect(parseQuickFilter(number, '12')).toMatchObject({ operator: 'eq', value: '12' });
    expect(parseQuickFilter(number, '>= 5')).toMatchObject({ operator: 'gte', value: '5' });
    expect(parseQuickFilter(number, '1..9')).toMatchObject({
      operator: 'between',
      value: '1',
      value2: '9',
    });
    expect(parseQuickFilter(text, 'ann')).toMatchObject({ operator: 'contains', value: 'ann' });
    expect(parseQuickFilter(text, 'a..b')).toMatchObject({ operator: 'contains', value: 'a..b' });
    expect(parseQuickFilter(text, 'NULL')).toMatchObject({ operator: 'isNull' });
    expect(parseQuickFilter(text, '!null')).toMatchObject({ operator: 'isNotNull' });
    expect(parseQuickFilter(text, '  ')).toBeNull();
  });

  it('rejects non-numbers for numeric columns instead of letting MySQL compare them as 0', () => {
    const { where, issues } = buildWhere(orders, dataView({ columnFilters: { total: 'abc' } }));
    expect(where).toBeNull();
    expect(issues).toEqual([{ source: 'column:total', message: 'total: “abc” is not a number' }]);
  });

  it('keeps big integers and decimals as text so no digit is lost', () => {
    const { where } = buildWhere(orders, dataView({ columnFilters: { id: '9007199254740993' } }));
    expect(where?.items[0]).toMatchObject({ right: { value: '9007199254740993' } });
  });

  it('combines search, header filters and filter rules with AND; rules can be OR', () => {
    const spec = valid(
      pageSpec(
        orders,
        dataView({
          search: 'x',
          columnFilters: { total: '>10' },
          filters: {
            op: 'or',
            rules: [
              {
                id: 'r1',
                column: 'customer_id',
                operator: 'in',
                value: '',
                value2: '',
                list: '1, 2\n3',
              },
              { id: 'r2', column: 'total', operator: 'between', value: '1', value2: '5', list: '' },
              { id: 'r3', column: 'total', operator: 'eq', value: '', value2: '', list: '' },
            ],
          },
        }),
      ),
    );
    expect(spec.where!.items).toHaveLength(3);
    expect(spec.where!.items[2]).toMatchObject({
      op: 'or',
      items: [
        { operator: 'in', values: ['1', '2', '3'] },
        { operator: 'between', range: ['1', '5'] },
      ],
    });
    expect(
      buildWhere(
        orders,
        dataView({
          filters: {
            op: 'and',
            rules: [{ id: 'r3', column: 'total', operator: 'eq', value: '', value2: '', list: '' }],
          },
        }),
      ).issues,
    ).toEqual([{ source: 'r3', message: 'total: enter a value' }]);
  });

  it('offers operators that fit the column type', () => {
    expect(operatorsFor(columnOf('name', 'varchar(10)'))[0]).toBe('contains');
    expect(operatorsFor({ dataType: 'int', nullable: false })).not.toContain('isNull');
    expect(operatorsFor(columnOf('photo', 'blob'))).toEqual(['isNull', 'isNotNull']);
    expect(columnCategory({ dataType: 'datetime' })).toBe('temporal');
  });
});

describe('count, record and export specs', () => {
  it('counts with the same filter and no order', () => {
    const spec = valid(
      countSpec(orders, dataView({ search: 'x', sort: [{ column: 'total', direction: 'asc' }] })),
    );
    expect(spec.select).toEqual([
      {
        kind: 'aggregate',
        aggregate: { fn: 'COUNT', column: null, distinct: false },
        alias: 'rows',
      },
    ]);
    expect(spec.orderBy).toEqual([]);
    expect(spec.where).not.toBeNull();
  });

  it('reads one full record by primary key', () => {
    const spec = valid(recordSpec(orders, { id: 7 }));
    expect(spec.select).toHaveLength(3);
    expect(spec.where).toMatchObject({ items: [{ operator: 'eq', right: { value: 7 } }] });
    expect(spec.limit).toBe(1);
  });

  it('exports visible columns; "selected" adds the rows by key', () => {
    const v = dataView({ columns: ['total', 'customer_id'], search: 'x' });
    const all = valid(exportSpec(orders, v, 'all'));
    expect(all.select.map((s) => (s.kind === 'column' ? s.column.column : '')).join()).toBe(
      'total,customer_id',
    );
    expect(all.offset).toBe(0);
    // Exactly the selected rows: the current search does not narrow them.
    const selected = valid(exportSpec(orders, v, 'selected', [{ id: 1 }, { id: 2 }]));
    expect(selected.where).toMatchObject({ op: 'or', items: [{ op: 'and' }, { op: 'and' }] });
    expect(JSON.stringify(selected.where)).not.toContain('contains');
    // Never "everything" by accident.
    expect(() => exportSpec(orders, v, 'selected', [])).toThrow(/No rows/);
  });

  it('identifies rows by their key values', () => {
    expect(rowKey(orders, ['total', 'id'], [5, 3])).toEqual({ id: 3 });
    expect(rowKey(view, ['id'], [1])).toBeNull();
    // A binary key arrives as a preview and cannot address the row.
    expect(rowKey(orders, ['id'], [{ binary: '00ff', bytes: 16 }])).toBeNull();
  });
});
