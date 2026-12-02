import { describe, expect, it } from 'vitest';
import { DEMO_SCHEMA } from '@/test/fake-api';
import {
  ALL_KINDS,
  buildTree,
  columnKeys,
  flattenVisible,
  parseObjectKey,
  routineSignature,
  tableRelationships,
  type ObjectKind,
  type TreeFilter,
  type TreeNode,
} from './tree-model';

const filter = (overrides: Partial<TreeFilter> = {}): TreeFilter => ({
  query: '',
  kinds: ALL_KINDS,
  searchColumns: true,
  ...overrides,
});

const child = (node: TreeNode | undefined, id: string) => node?.children?.find((c) => c.id === id);
const labels = (node: TreeNode | undefined) => node?.children?.map((c) => c.label);

describe('buildTree', () => {
  it('builds the database hierarchy of PROMPT.md §6', () => {
    const { root, objectCount } = buildTree(DEMO_SCHEMA, filter());
    expect(root.label).toBe('shop');
    expect(labels(root)).toEqual(['Tables', 'Views', 'Stored procedures', 'Functions', 'Triggers']);
    expect(labels(child(root, 'g:table'))).toEqual(['customers', 'orders']);
    expect(objectCount).toBe(6);

    const orders = child(child(root, 'g:table'), 'table:orders');
    expect(labels(orders)).toEqual([
      'Columns',
      'Indexes',
      'Constraints',
      'Relationships',
      'Triggers',
    ]);
    // Primary key, the foreign key and the check.
    expect(labels(child(orders, 'table:orders/s:constraints'))).toEqual([
      'PRIMARY',
      'fk_order_customer',
      'chk_order_total',
    ]);
    // A view has columns only.
    expect(labels(child(child(root, 'g:view'), 'view:recent_orders'))).toEqual(['Columns']);
  });

  it('lists relationships in both directions with navigation targets', () => {
    const { root } = buildTree(DEMO_SCHEMA, filter());
    const tables = child(root, 'g:table');
    const customersRel = child(child(tables, 'table:customers'), 'table:customers/s:relationships');
    expect(customersRel?.children).toEqual([
      expect.objectContaining({
        label: 'orders',
        detail: '← child · customer_id',
        target: { kind: 'table', name: 'orders' },
      }),
    ]);
    const ordersRel = child(child(tables, 'table:orders'), 'table:orders/s:relationships');
    expect(ordersRel?.children?.[0]).toMatchObject({
      label: 'customers',
      detail: '→ parent · customer_id',
    });
  });

  it('shows routine parameters', () => {
    const { root } = buildTree(DEMO_SCHEMA, filter());
    const procedure = child(child(root, 'g:procedure'), 'procedure:close_order');
    expect(child(procedure, 'procedure:close_order/s:parameters')?.children).toEqual([
      expect.objectContaining({ label: 'order_id', detail: 'in int unsigned' }),
      expect.objectContaining({ label: 'closed', detail: 'out tinyint(1)' }),
    ]);
  });

  it('searches object names case-insensitively and reveals the groups', () => {
    const { root, revealed, objectCount } = buildTree(DEMO_SCHEMA, filter({ query: 'ORDER' }));
    expect(labels(root)).toEqual(['Tables', 'Views', 'Stored procedures', 'Functions', 'Triggers']);
    expect(labels(child(root, 'g:table'))).toEqual(['orders']);
    expect(child(child(root, 'g:table'), 'table:orders')?.match).toBe(true);
    expect(objectCount).toBe(5);
    expect(revealed.has('g:table')).toBe(true);
    // A name match is not expanded on its own.
    expect(revealed.has('table:orders')).toBe(false);
  });

  it('finds tables through their columns and reveals just those columns', () => {
    const { root, revealed } = buildTree(DEMO_SCHEMA, filter({ query: 'country' }));
    expect(labels(root)).toEqual(['Tables']);
    const customers = child(child(root, 'g:table'), 'table:customers');
    expect(customers?.match).toBeUndefined();
    expect(labels(customers)).toEqual(['Columns']);
    expect(labels(child(customers, 'table:customers/s:columns'))).toEqual(['country']);
    expect([...revealed]).toEqual(
      expect.arrayContaining(['g:table', 'table:customers', 'table:customers/s:columns']),
    );
  });

  it('can restrict search to object names', () => {
    const { root } = buildTree(DEMO_SCHEMA, filter({ query: 'country', searchColumns: false }));
    expect(root.children).toEqual([]);
  });

  it('filters by object kind', () => {
    const kinds = new Set<ObjectKind>(['view', 'trigger']);
    const { root } = buildTree(DEMO_SCHEMA, filter({ kinds }));
    expect(labels(root)).toEqual(['Views', 'Triggers']);
  });

  it('keeps empty groups visible (with no children) when not searching', () => {
    const { root } = buildTree({ ...DEMO_SCHEMA, routines: [], triggers: [] }, filter());
    expect(child(root, 'g:function')).toMatchObject({ detail: '0', children: [] });
  });
});

describe('flattenVisible', () => {
  it('lists only open branches, with levels and positions', () => {
    const { root } = buildTree(DEMO_SCHEMA, filter());
    const open = new Set(['db', 'g:table']);
    const rows = flattenVisible([root], (id) => open.has(id));
    expect(rows.map((r) => [r.node.label, r.level])).toEqual([
      ['shop', 1],
      ['Tables', 2],
      ['customers', 3],
      ['orders', 3],
      ['Views', 2],
      ['Stored procedures', 2],
      ['Functions', 2],
      ['Triggers', 2],
    ]);
    expect(rows[3]).toMatchObject({ posInSet: 2, setSize: 2, parentId: 'g:table' });
  });
});

describe('helpers', () => {
  it('marks key columns', () => {
    const orders = DEMO_SCHEMA.tables.find((t) => t.name === 'orders')!;
    const keys = columnKeys(orders);
    expect(keys.get('id')).toEqual(['PK']);
    expect(keys.get('customer_id')).toEqual(['FK', 'IDX']);
    expect(keys.get('total')).toBeUndefined();
  });

  it('treats only single-column unique indexes as making a column unique', () => {
    const table = {
      ...DEMO_SCHEMA.tables[0]!,
      indexes: [
        {
          name: 'u1',
          unique: true,
          primary: false,
          type: 'BTREE',
          columns: [{ name: 'name', subPart: null }],
        },
        {
          name: 'u2',
          unique: true,
          primary: false,
          type: 'BTREE',
          columns: [
            { name: 'name', subPart: null },
            { name: 'country', subPart: null },
          ],
        },
      ],
    };
    const keys = columnKeys(table);
    expect(keys.get('name')).toEqual(['UQ']);
    expect(keys.get('country')).toEqual(['IDX']);
  });

  it('separates incoming and outgoing relationships; self-references count once', () => {
    expect(tableRelationships(DEMO_SCHEMA, 'customers')).toMatchObject({
      outgoing: [],
      incoming: [{ fromTable: 'orders' }],
    });
    const self = {
      ...DEMO_SCHEMA,
      relationships: [{ ...DEMO_SCHEMA.relationships[0]!, fromTable: 'customers' }],
    };
    const { outgoing, incoming } = tableRelationships(self, 'customers');
    expect([outgoing.length, incoming.length]).toEqual([1, 0]);
  });

  it('parses object keys on the first colon only', () => {
    expect(parseObjectKey('table:a:b c')).toEqual({ kind: 'table', name: 'a:b c' });
    expect(parseObjectKey('sequence:x')).toBeNull();
    expect(parseObjectKey('table:')).toBeNull();
    expect(parseObjectKey(null)).toBeNull();
  });

  it('formats routine signatures', () => {
    expect(routineSignature(DEMO_SCHEMA.routines[0]!)).toBe(
      'close_order(IN order_id int unsigned, OUT closed tinyint(1))',
    );
    expect(routineSignature(DEMO_SCHEMA.routines[1]!)).toBe(
      'order_tax(amount decimal(10,2)) → decimal(10,2)',
    );
  });
});
