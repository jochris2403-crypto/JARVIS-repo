import type {
  ColumnInfo,
  CqlIndexDescription,
  CqlRelation,
  CqlSelector,
  DatabaseSchema,
  QuerySpec,
  TableInfo,
} from '@jarvis/shared';
import { querySpecSchema } from '@jarvis/shared';
import { describe, expect, it } from 'vitest';
import type { AppError } from '../errors/app-error.js';
import { compileCqlQuery } from './cql-compiler.js';

function column(name: string, type: string, extra = ''): ColumnInfo {
  return {
    name,
    position: 1,
    dataType: type.replace(/<.*$/, ''),
    columnType: type,
    nullable: extra === '' || extra === 'STATIC',
    defaultValue: null,
    isPrimaryKey: extra === 'PARTITION KEY' || extra.startsWith('CLUSTERING'),
    autoIncrement: false,
    generated: false,
    extra,
    comment: '',
    charMaxLength: null,
    numericPrecision: null,
    numericScale: null,
  };
}

function table(name: string, columns: ColumnInfo[], type: 'table' | 'view' = 'table'): TableInfo {
  return {
    name,
    type,
    engine: null,
    rowEstimate: null,
    dataBytes: null,
    indexBytes: null,
    collation: null,
    comment: '',
    createdAt: null,
    updatedAt: null,
    autoIncrement: null,
    columns,
    primaryKey: [],
    indexes: [],
    foreignKeys: [],
    checks: [],
  };
}

/** PRIMARY KEY ((a, b), c, d) WITH CLUSTERING ORDER BY (c ASC, d DESC). */
const schema: DatabaseSchema = {
  database: 'ks',
  tables: [
    table('t', [
      column('a', 'int', 'PARTITION KEY'),
      column('b', 'text', 'PARTITION KEY'),
      column('c', 'int', 'CLUSTERING ASC'),
      column('d', 'timestamp', 'CLUSTERING DESC'),
      column('s', 'int', 'STATIC'),
      column('attrs', 'map<text, int>'),
      column('blobby', 'blob'),
      column('fl', 'frozen<list<int>>'),
      column('id', 'uuid'),
      column('name', 'text'),
      column('tags', 'set<text>'),
      column('v', 'int'),
      column('w', 'text'),
      column('x', 'bigint'),
      column('y', 'int'),
    ]),
    table('one', [column('k', 'text', 'PARTITION KEY'), column('n', 'int')]),
    table(
      't_by_v',
      [
        column('v', 'int', 'PARTITION KEY'),
        column('a', 'int', 'CLUSTERING ASC'),
        column('b', 'text', 'CLUSTERING ASC'),
      ],
      'view',
    ),
  ],
  relationships: [],
  routines: [],
  triggers: [],
  loadedAt: '',
};

const indexes: CqlIndexDescription[] = [
  { name: 't_v', table: 't', column: 'v', target: 'value', className: null },
  { name: 't_x', table: 't', column: 'x', target: 'value', className: null },
  { name: 't_w', table: 't', column: 'w', target: 'value', className: 'StorageAttachedIndex' },
  { name: 't_y', table: 't', column: 'y', target: 'value', className: 'StorageAttachedIndex' },
  { name: 't_tags', table: 't', column: 'tags', target: 'values', className: null },
  { name: 't_attrs', table: 't', column: 'attrs', target: 'keys', className: null },
];

type Spec = Partial<QuerySpec>;
const col = (column: string) => ({ table: 't', column });
const pick = (column: string, alias?: string) => ({
  kind: 'column' as const,
  column: col(column),
  ...(alias ? { alias } : {}),
});
const r = (column: string | null, operator: CqlRelation['operator'], value: unknown): CqlRelation =>
  (operator === 'in'
    ? { column, operator, values: value }
    : { column, operator, value }) as CqlRelation;
const key = [r('a', 'eq', 1), r('b', 'eq', 'k')];

function spec(overrides: Spec = {}, cql: QuerySpec['cql'] = {}): QuerySpec {
  return querySpecSchema.parse({
    distinct: false,
    from: { table: 't', alias: 't' },
    joins: [],
    select: [],
    where: null,
    groupBy: [],
    having: null,
    orderBy: [],
    limit: 100,
    offset: 0,
    cql,
    ...overrides,
  });
}
const compile = (overrides: Spec = {}, cql: QuerySpec['cql'] = {}) =>
  compileCqlQuery(spec(overrides, cql), schema, indexes);
const refusal = (overrides: Spec = {}, cql: QuerySpec['cql'] = {}) => {
  try {
    compile(overrides, cql);
  } catch (error) {
    const e = error as AppError;
    return { code: e.code, message: e.message };
  }
  throw new Error('expected the spec to be refused');
};
const sorted = (...order: [string, 'asc' | 'desc'][]) =>
  order.map(([c, direction]) => ({ expr: { kind: 'column' as const, column: col(c) }, direction }));

describe('compileCqlQuery: statement shape', () => {
  it('reads the whole table with SELECT * and qualified, quoted names', () => {
    const out = compile();
    expect(out.sql).toBe('SELECT\n  *\nFROM "ks"."t"');
    expect(out.params).toEqual([]);
    expect(out.pageSize).toBe(100);
  });

  it('selects columns with aliases, binds values as ? and shows them inline', () => {
    const out = compile({ select: [pick('a'), pick('name', 'Who')] }, { where: key });
    expect(out.sql).toBe(
      'SELECT\n  "a",\n  "name" AS "Who"\nFROM "ks"."t"\nWHERE "a" = ?\n  AND "b" = ?',
    );
    expect(out.displaySql).toContain(`WHERE "a" = 1\n  AND "b" = 'k'`);
    expect(out.params).toEqual([1, 'k']);
    expect(out.values).toEqual([1, 'k']);
  });

  it('types values per column (bigint as Long, uuid, timestamp, blob)', () => {
    const out = compile(
      {},
      {
        where: [
          ...key,
          r('c', 'eq', '3'),
          r('d', 'gt', '2026-01-02T03:04:05Z'),
          r('x', 'eq', '9007199254740993'),
          r('id', 'eq', '0b5a1e7a-3c4d-4e5f-8a9b-0c1d2e3f4a5b'),
          r('blobby', 'eq', '0xCAFE'),
        ],
        allowFiltering: true,
      },
    );
    expect(out.values[2]).toBe(3);
    expect(out.values[3]).toEqual(new Date('2026-01-02T03:04:05Z'));
    expect(String(out.values[4])).toBe('9007199254740993');
    expect(String(out.values[5])).toBe('0b5a1e7a-3c4d-4e5f-8a9b-0c1d2e3f4a5b');
    expect(Buffer.isBuffer(out.values[6])).toBe(true);
    expect(out.displaySql).toContain(`"d" > '2026-01-02T03:04:05.000Z'`);
    expect(out.displaySql).toContain('"x" = 9007199254740993');
    expect(out.displaySql).toContain('"id" = 0b5a1e7a-3c4d-4e5f-8a9b-0c1d2e3f4a5b');
    expect(out.displaySql).toContain('"blobby" = 0xcafe');
  });

  it('escapes string literals by doubling quotes in the display text', () => {
    const out = compile({}, { where: [r('a', 'eq', 1), r('b', 'eq', "it's 'x'")] });
    expect(out.displaySql).toContain(`"b" = 'it''s ''x'''`);
    expect(out.sql).not.toContain('it');
    expect(out.values[1]).toBe("it's 'x'");
  });

  it('refuses values that do not fit the column type, naming the column', () => {
    expect(refusal({}, { where: [r('a', 'eq', 'one'), r('b', 'eq', 'k')] })).toEqual({
      code: 'BAD_REQUEST',
      message: expect.stringMatching(/^a: “one” is not a valid int/),
    });
    expect(
      refusal({}, { where: [...key, r('blobby', 'eq', 'cafe')], allowFiltering: true }).message,
    ).toMatch(/blobby.*0x/);
  });

  it('writes IN lists with one placeholder per value', () => {
    const out = compile({}, { where: [r('a', 'in', [1, 2]), r('b', 'eq', 'k')] });
    expect(out.sql).toContain('"a" IN (?, ?)');
    expect(out.displaySql).toContain('"a" IN (1, 2)');
    expect(out.params).toEqual([1, 2, 'k']);
  });

  it('adds PER PARTITION LIMIT, LIMIT and ALLOW FILTERING in CQL order', () => {
    const out = compile({}, { perPartitionLimit: 2, limit: 50, allowFiltering: true });
    expect(out.sql).toBe(
      'SELECT\n  *\nFROM "ks"."t"\nPER PARTITION LIMIT 2\nLIMIT 50\nALLOW FILTERING',
    );
  });

  it('uses the spec limit as the page size, not as a CQL LIMIT (so pages continue)', () => {
    const out = compile({ limit: 25 });
    expect(out.pageSize).toBe(25);
    expect(out.sql).not.toContain('LIMIT');
  });

  it('reads materialized views like tables', () => {
    const out = compileCqlQuery(
      spec({ from: { table: 't_by_v', alias: 'm' } }, { where: [r('v', 'eq', 1)] }),
      schema,
      [],
    );
    expect(out.sql).toBe('SELECT\n  *\nFROM "ks"."t_by_v"\nWHERE "v" = ?');
  });

  it('translates a plain AND-only WHERE group into relations', () => {
    const out = compile({
      where: {
        kind: 'group',
        op: 'and',
        items: [
          {
            kind: 'condition',
            left: { kind: 'column', column: col('a') },
            operator: 'eq',
            right: { kind: 'value', value: 1 },
          },
          {
            kind: 'condition',
            left: { kind: 'column', column: col('b') },
            operator: 'eq',
            right: { kind: 'value', value: 'k' },
          },
          {
            kind: 'condition',
            left: { kind: 'column', column: col('c') },
            operator: 'between',
            range: [1, 5],
          },
        ],
      },
    });
    expect(out.sql).toContain('"c" >= ?\n  AND "c" <= ?');
  });
});

describe('compileCqlQuery: what CQL does not have', () => {
  it('refuses joins, WITH, UNION, HAVING, OFFSET and computed expressions', () => {
    expect(
      refusal({ joins: [{ type: 'inner', table: 'one', alias: 'o', on: [] }] }).message,
    ).toMatch(/no joins/);
    expect(refusal({ with: [{ name: 'q', query: spec() }] }).message).toMatch(/WITH/);
    expect(refusal({ union: [{ all: true, query: spec() }] }).message).toMatch(/UNION/);
    expect(refusal({ having: { kind: 'group', op: 'and', items: [] } }).message).toMatch(/HAVING/);
    expect(refusal({ offset: 10 }).message).toMatch(/pageState instead of OFFSET/);
    expect(
      refusal({
        select: [
          {
            kind: 'expression',
            alias: 'x',
            expr: {
              kind: 'function',
              fn: 'UPPER',
              args: [{ kind: 'column', column: col('name') }],
            },
          },
        ],
      }).message,
    ).toMatch(/no computed expressions/);
  });

  it('refuses OR, NOT, LIKE, IS NULL and column-to-column comparisons', () => {
    const cond = (operator: string, extra: object = { right: { kind: 'value', value: 1 } }) => ({
      kind: 'condition' as const,
      left: { kind: 'column' as const, column: col('v') },
      operator,
      ...extra,
    });
    const where = (op: 'and' | 'or', ...items: object[]) =>
      ({ where: { kind: 'group', op, items } }) as Spec;
    expect(refusal(where('or', cond('eq'), cond('eq'))).message).toMatch(/no OR/);
    expect(refusal(where('and', cond('neq'))).message).toMatch(/no NOT, !=/);
    expect(
      refusal(where('and', cond('like', { right: { kind: 'value', value: 'a%' } }))).message,
    ).toMatch(/no LIKE/);
    expect(refusal(where('and', cond('isNull', {}))).message).toMatch(/IS NULL/);
    expect(
      refusal(where('and', cond('eq', { right: { kind: 'column', column: col('x') } }))).message,
    ).toMatch(/not with other columns/);
  });

  it('refuses unknown tables and columns', () => {
    expect(refusal({ from: { table: 'nope', alias: 't' } })).toMatchObject({
      code: 'VALIDATION_FAILED',
    });
    expect(refusal({ select: [pick('nope')] }).message).toMatch(/Unknown column/);
  });
});

describe('compileCqlQuery: partition key', () => {
  it('needs every partition-key column for a key read, or ALLOW FILTERING', () => {
    const { message } = refusal({}, { where: [r('a', 'eq', 1)] });
    expect(message).toMatch(/partition key is incomplete: also give b/);
    expect(message).toMatch(/ALLOW FILTERING/);
    expect(compile({}, { where: [r('a', 'eq', 1)], allowFiltering: true }).sql).toMatch(
      /ALLOW FILTERING$/,
    );
  });

  it('accepts IN on partition-key columns', () => {
    expect(() =>
      compile({}, { where: [r('a', 'in', [1, 2]), r('b', 'in', ['k', 'j'])] }),
    ).not.toThrow();
  });

  it('needs ALLOW FILTERING for a range on a partition-key column', () => {
    expect(refusal({}, { where: [r('a', 'gt', 1), r('b', 'eq', 'k')] }).message).toMatch(
      /a: a range on a partition-key column/,
    );
  });

  it('reads token ranges without filtering, but not mixed with the key columns', () => {
    const out = compile({}, { where: [r(null, 'gt', '-100'), r(null, 'lte', 500)] });
    expect(out.sql).toContain('token("a", "b") > ?\n  AND token("a", "b") <= ?');
    expect(String(out.values[0])).toBe('-100');
    expect(refusal({}, { where: [r(null, 'gt', 0), ...key] }).message).toMatch(
      /either with token\(\) or with its columns/,
    );
    expect(refusal({}, { where: [r(null, 'in', [1])] }).message).toMatch(/token\(\) takes/);
  });
});

describe('compileCqlQuery: clustering columns', () => {
  it('accepts = / IN on a prefix and then one range', () => {
    expect(() => compile({}, { where: [...key, r('c', 'gt', 0), r('c', 'lt', 5)] })).not.toThrow();
    expect(() =>
      compile({}, { where: [...key, r('c', 'in', [0, 1]), r('d', 'gt', '2026-01-01')] }),
    ).not.toThrow();
  });

  it('refuses a skipped clustering column without ALLOW FILTERING', () => {
    expect(refusal({}, { where: [...key, r('d', 'eq', '2026-01-01')] }).message).toMatch(
      /d cannot be restricted while c \(before it\) is not/,
    );
  });

  it('refuses a restriction after a range', () => {
    expect(
      refusal({}, { where: [...key, r('c', 'gt', 0), r('d', 'eq', '2026-01-01')] }).message,
    ).toMatch(/d comes after c, which has a range/);
  });

  it('needs the whole partition key for clustering restrictions', () => {
    expect(refusal({}, { where: [r('c', 'eq', 1)] }).message).toMatch(
      /c: clustering columns are read inside known partitions/,
    );
  });

  it('refuses two lower bounds and duplicate equalities', () => {
    expect(refusal({}, { where: [...key, r('c', 'gt', 0), r('c', 'gte', 1)] }).message).toMatch(
      /more than one lower bound/,
    );
    expect(refusal({}, { where: [...key, r('c', 'eq', 0), r('c', 'gt', 1)] }).message).toMatch(
      /restricted more than once/,
    );
  });
});

describe('compileCqlQuery: indexes and ALLOW FILTERING', () => {
  it('uses a legacy secondary index for = only', () => {
    expect(() => compile({}, { where: [r('v', 'eq', 1)] })).not.toThrow();
    expect(refusal({}, { where: [r('v', 'gt', 1)] }).message).toMatch(
      /v: its index cannot answer >/,
    );
  });

  it('uses SAI for = and for ranges on numbers, not on text', () => {
    expect(() => compile({}, { where: [r('y', 'gte', 1)] })).not.toThrow();
    expect(() => compile({}, { where: [r('w', 'eq', 'a')] })).not.toThrow();
    expect(refusal({}, { where: [r('w', 'gt', 'a')] }).message).toMatch(/w: its index/);
  });

  it('combines SAI indexes, but not legacy ones', () => {
    expect(() => compile({}, { where: [r('w', 'eq', 'a'), r('y', 'eq', 1)] })).not.toThrow();
    expect(refusal({}, { where: [r('v', 'eq', 1), r('x', 'eq', 2)] }).message).toMatch(
      /one secondary index per query/,
    );
  });

  it('names an unindexed column and accepts it with ALLOW FILTERING', () => {
    const { message } = refusal({}, { where: [r('name', 'eq', 'Tony')] });
    expect(message).toMatch(/^name is not part of the key and not indexed\. Tick ALLOW FILTERING/);
    expect(compile({}, { where: [r('name', 'eq', 'Tony')], allowFiltering: true }).sql).toMatch(
      /"name" = \?\nALLOW FILTERING$/,
    );
  });

  it('needs ALLOW FILTERING for IN outside the primary key, even when indexed', () => {
    expect(refusal({}, { where: [r('v', 'in', [1, 2])] }).message).toMatch(/v: IN on a column/);
    expect(() =>
      compile({}, { where: [r('v', 'in', [1, 2])], allowFiltering: true }),
    ).not.toThrow();
  });

  it('needs ALLOW FILTERING for static columns without an index', () => {
    expect(refusal({}, { where: [...key, r('s', 'eq', 1)] }).message).toMatch(/^s is not part/);
  });

  it('uses CONTAINS on an indexed set and CONTAINS KEY on a keys() index', () => {
    const tags = compile({}, { where: [r('tags', 'contains', 'red')] });
    expect(tags.sql).toContain('"tags" CONTAINS ?');
    expect(tags.values).toEqual(['red']);
    expect(compile({}, { where: [r('attrs', 'containsKey', 'm')] }).sql).toContain(
      '"attrs" CONTAINS KEY ?',
    );
    // Two legacy indexes in one query: Cassandra filters the second.
    expect(
      refusal({}, { where: [r('tags', 'contains', 'red'), r('attrs', 'containsKey', 'm')] })
        .message,
    ).toMatch(/attrs, tags: Cassandra uses one secondary index per query/);
  });

  it('types CONTAINS by the element and refuses other operators on collections', () => {
    // attrs has a keys() index only: CONTAINS (values) needs filtering; the value is an int.
    expect(refusal({}, { where: [r('attrs', 'contains', 1)] }).message).toMatch(/attrs/);
    const out = compile({}, { where: [r('attrs', 'contains', '7')], allowFiltering: true });
    expect(out.values).toEqual([7]);
    expect(refusal({}, { where: [r('tags', 'eq', 'x')], allowFiltering: true }).message).toMatch(
      /tags is a collection: compare it with CONTAINS/,
    );
    expect(refusal({}, { where: [r('v', 'contains', 1)], allowFiltering: true }).message).toMatch(
      /cannot use CONTAINS/,
    );
    expect(refusal({}, { where: [r('fl', 'eq', '[1]')], allowFiltering: true }).message).toMatch(
      /cannot compare frozen<list<int>>/,
    );
  });
});

describe('compileCqlQuery: SELECT', () => {
  it('selects DISTINCT partition keys, optionally with static columns', () => {
    const out = compile({ distinct: true, select: [pick('a'), pick('b'), pick('s')] });
    expect(out.sql).toBe('SELECT DISTINCT\n  "a",\n  "b",\n  "s"\nFROM "ks"."t"');
  });

  it('refuses DISTINCT without the whole partition key or with other columns', () => {
    expect(refusal({ distinct: true, select: [pick('a')] }).message).toMatch(
      /select every partition-key column \(b\)/,
    );
    expect(refusal({ distinct: true, select: [pick('a'), pick('b'), pick('c')] }).message).toMatch(
      /only static columns/,
    );
    expect(
      refusal(
        { distinct: true, select: [pick('a'), pick('b')] },
        { where: [r('v', 'eq', 1)], allowFiltering: true },
      ).message,
    ).toMatch(/filter only on partition-key and static columns/);
  });

  it('aggregates with COUNT(*), COUNT, MIN, MAX, SUM and AVG', () => {
    const agg = (fn: string, column: string | null, alias?: string) => ({
      kind: 'aggregate' as const,
      aggregate: { fn, column: column ? col(column) : null, distinct: false },
      ...(alias ? { alias } : {}),
    });
    const out = compile({
      select: [
        agg('COUNT', null, 'n'),
        agg('COUNT', 'v'),
        agg('MIN', 'v'),
        agg('MAX', 'd'),
        agg('SUM', 'x'),
        agg('AVG', 'y'),
      ] as QuerySpec['select'],
    });
    expect(out.sql).toBe(
      'SELECT\n  COUNT(*) AS "n",\n  COUNT("v"),\n  MIN("v"),\n  MAX("d"),\n  SUM("x"),\n  AVG("y")\nFROM "ks"."t"',
    );
    expect(
      refusal({ select: [agg('GROUP_CONCAT', 'name')] as QuerySpec['select'] }).message,
    ).toMatch(/Cassandra has no GROUP_CONCAT/);
    expect(refusal({ select: [agg('SUM', 'name')] as QuerySpec['select'] }).message).toMatch(
      /text is not a number/,
    );
    expect(
      refusal({
        select: [
          { kind: 'aggregate', aggregate: { fn: 'COUNT', column: col('v'), distinct: true } },
        ],
      }).message,
    ).toMatch(/does not support COUNT\(DISTINCT/);
    expect(
      refusal({ select: [pick('name'), agg('COUNT', null)] as QuerySpec['select'] }).message,
    ).toMatch(/Without GROUP BY an aggregate returns one row/);
  });

  it('adds WRITETIME, TTL, token and CAST selectors after the columns', () => {
    const selectors: CqlSelector[] = [
      { fn: 'writetime', column: 'v', alias: 'written' },
      { fn: 'ttl', column: 's' },
      { fn: 'token' },
      { fn: 'cast', column: 'v', as: 'text', alias: 'v_text' },
    ];
    const out = compile({ select: [pick('a')] }, { selectors });
    expect(out.sql).toBe(
      'SELECT\n  "a",\n  WRITETIME("v") AS "written",\n  TTL("s"),\n  token("a", "b"),\n  CAST("v" AS text) AS "v_text"\nFROM "ks"."t"',
    );
  });

  it('refuses WRITETIME/TTL on key columns and collections', () => {
    expect(refusal({}, { selectors: [{ fn: 'writetime', column: 'c' }] }).message).toMatch(
      /primary-key columns have no write time/,
    );
    expect(refusal({}, { selectors: [{ fn: 'ttl', column: 'tags' }] }).message).toMatch(
      /collections hold one write time per element/,
    );
    expect(
      refusal({}, { selectors: [{ fn: 'cast', column: 'tags', as: 'text' }] }).message,
    ).toMatch(/only plain values/);
  });
});

describe('compileCqlQuery: GROUP BY', () => {
  const count = {
    kind: 'aggregate' as const,
    aggregate: { fn: 'COUNT' as const, column: null, distinct: false },
  };
  it('groups by a primary-key prefix', () => {
    const out = compile({
      select: [pick('a'), pick('b'), count],
      groupBy: [col('a'), col('b'), col('c')],
    });
    expect(out.sql).toContain('GROUP BY "a", "b", "c"');
  });

  it('may skip columns fixed with =', () => {
    expect(() =>
      compile({ select: [pick('c'), count], groupBy: [col('c')] }, { where: key }),
    ).not.toThrow();
  });

  it('refuses part of the partition key or columns out of order', () => {
    expect(refusal({ select: [pick('a'), count], groupBy: [col('a')] }).message).toMatch(
      /Group by the whole partition key \(a, b\)/,
    );
    expect(
      refusal({ select: [pick('a'), pick('b'), count], groupBy: [col('a'), col('b'), col('d')] })
        .message,
    ).toMatch(/GROUP BY follows the primary key in order/);
    expect(refusal({ select: [count], groupBy: [col('v')] }).message).toMatch(
      /follows the primary key/,
    );
  });
});

describe('compileCqlQuery: ORDER BY', () => {
  it('sorts clustering columns as declared or all reversed', () => {
    expect(compile({ orderBy: sorted(['c', 'asc'], ['d', 'desc']) }, { where: key }).sql).toContain(
      'ORDER BY "c" ASC, "d" DESC',
    );
    expect(() =>
      compile({ orderBy: sorted(['c', 'desc'], ['d', 'asc']) }, { where: key }),
    ).not.toThrow();
    expect(() => compile({ orderBy: sorted(['c', 'desc']) }, { where: key })).not.toThrow();
  });

  it('refuses mixed directions, skipped columns and non-clustering columns', () => {
    expect(
      refusal({ orderBy: sorted(['c', 'asc'], ['d', 'asc']) }, { where: key }).message,
    ).toMatch(/Sort every column as declared \(c ASC, d DESC\) or every column reversed/);
    expect(refusal({ orderBy: sorted(['d', 'desc']) }, { where: key }).message).toMatch(
      /in declared order: c/,
    );
    expect(refusal({ orderBy: sorted(['v', 'asc']) }, { where: key }).message).toMatch(
      /Only clustering columns can be sorted/,
    );
  });

  it('needs the partition key restricted with =, without an indexed filter', () => {
    expect(refusal({ orderBy: sorted(['c', 'asc']) }).message).toMatch(
      /Sorting works inside partitions/,
    );
    expect(
      refusal(
        { orderBy: sorted(['c', 'asc']) },
        { where: [r('a', 'in', [1, 2]), r('b', 'eq', 'k')] },
      ).message,
    ).toMatch(/cannot page a sorted read of several partitions/);
    expect(
      refusal({ orderBy: sorted(['c', 'asc']) }, { where: [...key, r('w', 'eq', 'x')] }).message,
    ).toMatch(/cannot be combined with an indexed filter \(w\)/);
  });
});

describe('compileCqlQuery: PER PARTITION LIMIT', () => {
  it('is refused with DISTINCT', () => {
    expect(
      refusal({ distinct: true, select: [pick('a'), pick('b')] }, { perPartitionLimit: 1 }).message,
    ).toMatch(/PER PARTITION LIMIT cannot be used with SELECT DISTINCT/);
  });
});
