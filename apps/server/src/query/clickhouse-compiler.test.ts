import type { ColumnInfo, DatabaseSchema, QuerySpec, TableInfo } from '@jarvis/shared';
import { querySpecSchema } from '@jarvis/shared';
import { describe, expect, it } from 'vitest';
import { compileClickHouseQuery } from './clickhouse-compiler.js';

function column(name: string, dataType = 'String'): ColumnInfo {
  return {
    name,
    position: 1,
    dataType,
    columnType: dataType,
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

function table(name: string, columns: ColumnInfo[]): TableInfo {
  return {
    name,
    type: 'table',
    engine: 'MergeTree',
    rowEstimate: 0,
    dataBytes: 0,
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

const schema: DatabaseSchema = {
  database: 'web',
  tables: [
    table('hits', [
      column('id', 'UInt64'),
      column('url'),
      column('amount', 'Decimal'),
      column('payload'),
    ]),
  ],
  relationships: [],
  routines: [],
  triggers: [],
  loadedAt: '',
};

const col = (name: string) => ({ table: 'hits', column: name });

function spec(overrides: Partial<QuerySpec> = {}): QuerySpec {
  return querySpecSchema.parse({
    distinct: false,
    from: { table: 'hits', alias: 'hits' },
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
}

const where = (
  rules: { left: { table: string; column: string }; operator: string; value: unknown }[],
) =>
  ({
    kind: 'group',
    op: 'and',
    items: rules.map((r) => ({
      kind: 'condition',
      left: { kind: 'column', column: r.left },
      operator: r.operator,
      right: { kind: 'value', value: r.value },
    })),
  }) as unknown as QuerySpec['where'];

describe('compileClickHouseQuery', () => {
  it('quotes with backticks and inlines values, so what runs is what is shown', () => {
    const compiled = compileClickHouseQuery(
      spec({
        where: where([
          { left: col('url'), operator: 'eq', value: "it's" },
          { left: col('id'), operator: 'gt', value: 5 },
        ]),
      }),
      schema,
    );
    expect(compiled.params).toEqual([]);
    expect(compiled.sql).toBe(compiled.displaySql);
    expect(compiled.sql).toContain('FROM `web`.`hits`');
    expect(compiled.sql).toContain("`hits`.`url` = 'it\\'s'");
    expect(compiled.sql).toContain('`hits`.`id` > 5');
    expect(compiled.sql).not.toContain('?');
  });

  it('spells LIKE escapes with backslashes and regular expressions with match()', () => {
    const { sql } = compileClickHouseQuery(
      spec({
        where: where([
          { left: col('url'), operator: 'contains', value: '50%_off' },
          { left: col('url'), operator: 'regexp', value: '^https?://' },
        ]),
      }),
      schema,
    );
    expect(sql).toContain("LIKE '%50\\\\%\\\\_off%'");
    expect(sql).not.toContain('ESCAPE');
    expect(sql).toContain("match(`hits`.`url`, '^https?://')");
  });

  it('refuses an invalid row limit', () => {
    expect(() => compileClickHouseQuery(spec(), schema, { limit: 0 })).toThrow(/row limit/);
  });
});
