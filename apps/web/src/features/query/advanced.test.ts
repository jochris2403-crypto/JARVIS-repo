import { querySpecSchema } from '@jarvis/shared';
import { describe, expect, it } from 'vitest';
import { DEMO_SCHEMA } from '@/test/fake-api';
import {
  addComputed,
  addCondition,
  addCte,
  addTable,
  addUnion,
  emptyState,
  functionExpr,
  getScope,
  newCorrelation,
  newId,
  removeComputed,
  removeTable,
  renameCte,
  scopeSchema,
  setSubqueryOperator,
  toSpec,
  toggleColumn,
  updateComputed,
  updateCondition,
  updateScope,
  updateSubquery,
  validate,
  type BuilderState,
  type ComputedExpr,
  type ConditionNode,
  type ScopeStep,
} from './model';
import { normalizeBuilderState } from './normalize';

const schema = DEMO_SCHEMA;
const withTables = (...names: string[]): BuilderState =>
  names.reduce((state, name) => addTable(state, schema, name), emptyState());
const messages = (state: BuilderState) => validate(state, schema).map((i) => i.message);
const setExpr = (state: BuilderState, index: number, expr: ComputedExpr) =>
  updateComputed(state, state.computed[index]!.id, (p) => ({ ...p, expr }));
const firstCondition = (state: BuilderState) => state.where.items[0] as ConditionNode;

describe('computed columns', () => {
  it('builds functions from columns, values and earlier computed columns', () => {
    let state = withTables('customers');
    const customers = state.tables[0]!.id;
    state = addComputed(addComputed(state, 'function'), 'arithmetic');
    expect(messages(state)).toEqual([
      'Computed column “computed_1”: choose text (argument 1 of CONCAT).',
      'Computed column “computed_1”: choose text (argument 2 of CONCAT).',
      'Computed column “computed_2”: choose the left operand.',
      'Computed column “computed_2”: choose the right operand.',
    ]);
    const upper = functionExpr('UPPER');
    if (upper.kind !== 'function') throw new Error();
    upper.args[0]!.ref = { kind: 'column', tableId: customers, column: 'name' };
    state = setExpr(state, 0, upper);
    state = setExpr(state, 1, {
      kind: 'arithmetic',
      op: 'multiply',
      left: { kind: 'column', tableId: customers, column: 'id' },
      right: { kind: 'value', value: '10' },
    });
    // Filter on the first computed column: it is inlined, not referred to by alias.
    state = { ...state, where: addCondition(state.where, state.where.id) };
    state = {
      ...state,
      where: updateCondition(state.where, firstCondition(state).id, {
        left: { kind: 'computed', computedId: state.computed[0]!.id },
        value: 'ADA',
      }),
      orderBy: [
        {
          id: newId('o'),
          target: { kind: 'computed', computedId: state.computed[1]!.id },
          direction: 'desc',
        },
      ],
    };
    expect(messages(state)).toEqual([]);
    const spec = toSpec(state);
    expect(querySpecSchema.safeParse(spec).success).toBe(true);
    expect(spec.select).toEqual([
      {
        kind: 'expression',
        alias: 'computed_1',
        expr: {
          kind: 'function',
          fn: 'UPPER',
          args: [{ kind: 'column', column: { table: 'customers', column: 'name' } }],
        },
      },
      {
        kind: 'expression',
        alias: 'computed_2',
        expr: {
          kind: 'arithmetic',
          op: 'multiply',
          left: { kind: 'column', column: { table: 'customers', column: 'id' } },
          right: { kind: 'value', value: '10' },
        },
      },
    ]);
    expect(spec.where!.items[0]).toMatchObject({
      left: { kind: 'expression', expr: { kind: 'function', fn: 'UPPER' } },
      operator: 'eq',
    });
    expect(spec.orderBy).toEqual([
      { expr: { kind: 'output', name: 'computed_2' }, direction: 'desc' },
    ]);
  });

  it('only lets a computed column use the ones above it, and cleans up on removal', () => {
    let state = addComputed(addComputed(withTables('customers'), 'function'), 'function');
    const [first, second] = state.computed;
    state = setExpr(state, 0, {
      kind: 'function',
      fn: 'LOWER',
      args: [{ id: newId('s'), ref: { kind: 'computed', computedId: second!.id } }],
    });
    expect(messages(state)).toContain(
      'Computed column “computed_1”: it can only use computed columns listed above it.',
    );
    state = setExpr(state, 1, {
      kind: 'function',
      fn: 'LOWER',
      args: [{ id: newId('s'), ref: { kind: 'computed', computedId: first!.id } }],
    });
    state = removeComputed(state, first!.id);
    expect(state.computed).toHaveLength(1);
    expect(state.computed[0]!.expr).toMatchObject({ args: [{ ref: null }] });
  });

  it('builds CASE, JSON and window columns, and names what is missing', () => {
    let state = withTables('customers', 'orders');
    const [customers, orders] = state.tables.map((t) => t.id);
    state = addComputed(addComputed(addComputed(state, 'case'), 'json'), 'window');
    expect(messages(state)).toEqual(
      expect.arrayContaining([
        'Computed column “computed_1”, WHEN 1: choose a column.',
        'Computed column “computed_1”: choose the THEN result of WHEN 1.',
        'Computed column “json_value_1”: choose the JSON column.',
        'Computed column “row_number_1”: ROW_NUMBER needs an ORDER BY to rank rows.',
      ]),
    );
    const caseExpr = state.computed[0]!.expr;
    if (caseExpr.kind !== 'case') throw new Error();
    const branch = caseExpr.branches[0]!;
    const when = updateCondition(branch.when, (branch.when.items[0] as ConditionNode).id, {
      left: { kind: 'column', tableId: orders!, column: 'total' },
      operator: 'gt',
      value: '100',
    });
    state = setExpr(state, 0, {
      ...caseExpr,
      branches: [{ ...branch, when, then: { kind: 'value', value: 'big' } }],
      else: { kind: 'value', value: 'small' },
    });
    state = setExpr(state, 1, {
      kind: 'json',
      source: { tableId: customers!, column: 'name' },
      path: '$.address.city',
      unquote: true,
    });
    state = setExpr(state, 2, {
      kind: 'window',
      fn: 'LAG',
      arg: { kind: 'column', tableId: orders!, column: 'total' },
      offset: '2',
      partitionBy: [{ id: newId('s'), ref: { kind: 'column', tableId: customers!, column: 'id' } }],
      orderBy: [
        {
          id: newId('o'),
          target: { kind: 'column', tableId: orders!, column: 'id' },
          direction: 'asc',
        },
      ],
    });
    expect(messages(state)).toEqual([]);
    const spec = toSpec(state);
    expect(querySpecSchema.safeParse(spec).success).toBe(true);
    expect(spec.select.map((s) => (s.kind === 'expression' ? s.expr.kind : s.kind))).toEqual([
      'case',
      'json',
      'window',
    ]);
    expect(spec.select[2]).toMatchObject({
      expr: {
        fn: 'LAG',
        offset: 2,
        partitionBy: [{ kind: 'column' }],
        orderBy: [{ direction: 'asc' }],
      },
    });

    // A window column cannot be used as a filter.
    state = { ...state, where: addCondition(state.where, state.where.id) };
    state = {
      ...state,
      where: updateCondition(state.where, firstCondition(state).id, {
        left: { kind: 'computed', computedId: state.computed[2]!.id },
        value: '1',
      }),
    };
    expect(messages(state).join('\n')).toMatch(
      /uses a window function, which cannot be filtered on/,
    );

    // Removing a table clears what pointed at it.
    const pruned = removeTable(state, orders!);
    expect(pruned.computed[2]!.expr).toMatchObject({ arg: null, orderBy: [{ target: null }] });
  });
});

describe('subqueries', () => {
  const existsState = () => {
    let state = withTables('customers');
    state = { ...state, where: addCondition(state.where, state.where.id) };
    const condition = firstCondition(state);
    state = {
      ...state,
      where: updateCondition(
        state.where,
        condition.id,
        setSubqueryOperator(condition, 'notExists'),
      ),
    };
    return { state, step: { kind: 'subquery', id: condition.id } as ScopeStep };
  };

  it('edits a subquery through its path and links it to the outer query', () => {
    const fixture = existsState();
    const { step } = fixture;
    let { state } = fixture;
    expect(messages(state)).toEqual(['Filter: choose the subquery’s table (Edit subquery).']);
    state = updateScope(state, [step], (q) =>
      addTable(
        q,
        schema,
        'orders',
        state.tables.map((t) => t.alias),
      ),
    );
    const inner = getScope(state, [step])!;
    expect(inner.tables[0]!.alias).toBe('orders');
    state = updateSubquery(state, step.id, (node) => ({
      ...node,
      correlate: [
        newCorrelation({
          innerTableId: inner.tables[0]!.id,
          innerColumn: 'customer_id',
          outerTableId: state.tables[0]!.id,
          outerColumn: 'id',
        }),
      ],
    }));
    expect(messages(state)).toEqual([]);
    const spec = toSpec(state);
    expect(querySpecSchema.safeParse(spec).success).toBe(true);
    expect(spec.where!.items[0]).toEqual({
      kind: 'exists',
      not: true,
      subquery: expect.objectContaining({
        from: { table: 'orders', alias: 'orders' },
        correlate: [
          {
            inner: { table: 'orders', column: 'customer_id' },
            outer: { table: 'customers', column: 'id' },
          },
        ],
      }),
    });

    // Removing the outer table drops the link; removing the inner one too.
    const withoutInner = updateScope(state, [step], (q) => removeTable(q, q.tables[0]!.id));
    expect(firstCondition(withoutInner).subquery!.correlate).toEqual([]);
  });

  it('requires an IN subquery to return exactly one column', () => {
    const fixture = existsState();
    const { step } = fixture;
    let { state } = fixture;
    const condition = firstCondition(state);
    state = {
      ...state,
      where: updateCondition(state.where, condition.id, {
        operator: 'inSubquery',
        left: { kind: 'column', tableId: state.tables[0]!.id, column: 'id' },
      }),
    };
    state = updateScope(state, [step], (q) => addTable(q, schema, 'orders', ['customers']));
    expect(messages(state)).toEqual([
      'Filter: the IN subquery must return exactly one column; it returns 3 (pick one in its Columns step).',
    ]);
    state = updateScope(state, [step], (q) => toggleColumn(q, q.tables[0]!.id, 'customer_id'));
    expect(messages(state)).toEqual([]);
    expect(toSpec(state).where!.items[0]).toMatchObject({
      kind: 'condition',
      operator: 'in',
      subquery: {
        select: [{ kind: 'column', column: { table: 'orders', column: 'customer_id' } }],
      },
    });
  });
});

describe('WITH and UNION', () => {
  it('offers a WITH query as a table and follows renames', () => {
    let state = addCte(emptyState(), schema);
    const cte = state.ctes[0]!;
    expect(cte.name).toBe('cte_1');
    const step: ScopeStep = { kind: 'cte', id: cte.id };
    state = updateScope(state, [step], (q) => addTable(q, schema, 'orders'));
    state = updateScope(state, [step], (q) =>
      toggleColumn(toggleColumn(q, q.tables[0]!.id, 'customer_id'), q.tables[0]!.id, 'total'),
    );
    const visible = scopeSchema(schema, state);
    expect(visible.tables.at(-1)).toMatchObject({
      name: 'cte_1',
      columns: [{ name: 'customer_id' }, { name: 'total' }],
    });
    // A WITH query cannot see itself.
    expect(scopeSchema(schema, state, [step]).tables.some((t) => t.name === 'cte_1')).toBe(false);

    state = addTable(state, visible, 'cte_1');
    state = renameCte(state, cte.id, 'big_orders');
    expect(state.tables[0]!.table).toBe('big_orders');
    expect(messages(state)).toEqual([]);
    const spec = toSpec(state);
    expect(querySpecSchema.safeParse(spec).success).toBe(true);
    expect(spec.from).toEqual({ table: 'big_orders', alias: 'cte_1' });
    expect(spec.with).toEqual([
      expect.objectContaining({
        name: 'big_orders',
        query: expect.objectContaining({ from: { table: 'orders', alias: 'orders' } }),
      }),
    ]);

    expect(messages(renameCte(state, cte.id, 'orders'))).toContain(
      'WITH query “orders”: a table with this name already exists; rename it.',
    );
  });

  it('checks UNION column counts and sorts by output name', () => {
    const base = withTables('customers');
    let state = toggleColumn(
      toggleColumn(base, base.tables[0]!.id, 'id'),
      base.tables[0]!.id,
      'name',
    );
    state = addUnion(state);
    const step: ScopeStep = { kind: 'union', id: state.unions[0]!.id };
    expect(messages(state)).toEqual(['UNION query 2: choose a table.']);
    state = updateScope(state, [step], (q) => addTable(q, schema, 'orders'));
    expect(messages(state)).toEqual([
      'UNION query 2 returns 3 columns but the main query returns 2. Every part of a UNION must return the same number of columns.',
    ]);
    state = updateScope(state, [step], (q) =>
      toggleColumn(toggleColumn(q, q.tables[0]!.id, 'id'), q.tables[0]!.id, 'total'),
    );
    state = {
      ...state,
      columns: state.columns.map((c) => (c.column === 'name' ? { ...c, alias: 'label' } : c)),
      orderBy: [
        {
          id: newId('o'),
          target: { kind: 'column', tableId: state.tables[0]!.id, column: 'name' },
          direction: 'asc',
        },
      ],
    };
    expect(messages(state)).toEqual([]);
    const spec = toSpec(state);
    expect(querySpecSchema.safeParse(spec).success).toBe(true);
    expect(spec.union).toHaveLength(1);
    expect(spec.orderBy).toEqual([{ expr: { kind: 'output', name: 'label' }, direction: 'asc' }]);

    state = {
      ...state,
      orderBy: [
        {
          id: newId('o'),
          target: { kind: 'column', tableId: state.tables[0]!.id, column: 'country' },
          direction: 'asc',
        },
      ],
    };
    expect(messages(state)).toEqual(['With UNION, sort only by columns the main query outputs.']);
  });
});

describe('normalizeBuilderState', () => {
  it('upgrades a state saved before advanced SQL existed, unchanged in meaning', () => {
    const base = withTables('customers', 'orders');
    const modern = toggleColumn(base, base.tables[0]!.id, 'name');
    // What an older build stored: no version, computed, ctes, unions, subquery or jsonPath.
    const legacy = JSON.parse(JSON.stringify(modern)) as Record<string, unknown>;
    delete legacy.version;
    delete legacy.computed;
    delete legacy.ctes;
    delete legacy.unions;
    const upgraded = normalizeBuilderState(legacy);
    expect(upgraded).toMatchObject({ version: 2, computed: [], ctes: [], unions: [] });
    expect(toSpec(upgraded)).toEqual(toSpec(modern));
    expect(normalizeBuilderState(JSON.stringify(modern))).toEqual(modern);
  });

  it('never throws, and fills defaults for partial or damaged input', () => {
    for (const raw of [
      null,
      undefined,
      42,
      'not json',
      [],
      { tables: 'x' },
      { where: { items: [null, 7] } },
    ]) {
      expect(() => normalizeBuilderState(raw)).not.toThrow();
    }
    const partial = normalizeBuilderState({
      tables: [{ id: 'tX', table: 'customers', alias: 'c' }, { table: 'orders' }],
      where: {
        items: [
          {
            kind: 'condition',
            operator: 'bogus',
            left: { kind: 'column', tableId: 'tX', column: 'id' },
          },
        ],
      },
      computed: [
        { alias: 'k', expr: { kind: 'nope' } },
        { alias: 'u', expr: { kind: 'function', fn: 'SLEEP' } },
      ],
      limit: 25,
    });
    expect(partial.tables.map((t) => [t.table, t.alias, t.join?.type ?? null])).toEqual([
      ['customers', 'c', null],
      ['orders', 'orders', 'cross'],
    ]);
    expect(firstCondition(partial)).toMatchObject({
      operator: 'eq',
      subquery: null,
      jsonPath: '',
      values: [],
    });
    expect(partial.computed).toHaveLength(1);
    expect(partial.computed[0]!.expr).toMatchObject({ kind: 'function', fn: 'CONCAT' });
    expect(partial.limit).toBe('25');
  });

  it('reserves loaded ids so new ones never collide', () => {
    const loaded = normalizeBuilderState({
      tables: [{ id: 't999', table: 'customers', alias: 'customers' }],
    });
    const ids = new Set<string>(['t999']);
    for (let i = 0; i < 2000; i++) {
      const id = newId('t');
      expect(ids.has(id)).toBe(false);
      ids.add(id);
    }
    expect(loaded.tables[0]!.id).toBe('t999');
  });
});
