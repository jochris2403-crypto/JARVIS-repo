import { describe, expect, it } from 'vitest';
import type { ColumnInfo, DatabaseSchema, TableInfo } from '@jarvis/shared';
import { Readable } from 'node:stream';
import { pgLiteral } from '../db/postgres.js';
import { formatter, sqlInsert } from './export.service.js';
import { PgPlanner, pgDisplayFor, pgSqlFor, toPgParam } from './pg-row-changes.js';

function column(name: string, dataType: string, extra: Partial<ColumnInfo> = {}): ColumnInfo {
  return {
    name,
    position: 0,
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
    ...extra,
  };
}

function table(name: string, columns: ColumnInfo[], primaryKey: string[]): TableInfo {
  return {
    name,
    type: 'table',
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
    primaryKey,
    indexes: primaryKey.length
      ? [
          {
            name: `${name}_pkey`,
            unique: true,
            primary: true,
            type: 'BTREE',
            columns: primaryKey.map((n) => ({ name: n, subPart: null })),
          },
        ]
      : [],
    foreignKeys: [],
    checks: [],
  };
}

const items = table(
  'odd "items"',
  [
    column('id', 'integer', {
      nullable: false,
      autoIncrement: true,
      extra: 'GENERATED ALWAYS AS IDENTITY',
    }),
    column('name', 'text', { nullable: false }),
    column('flag', 'boolean'),
    column('raw', 'bytea'),
    column('total', 'numeric', { generated: true, extra: 'GENERATED ALWAYS AS (…) STORED' }),
    column('tags', 'text[]'),
  ],
  ['id'],
);
const pair = table(
  'pair',
  [column('a', 'integer', { nullable: false }), column('b', 'text', { nullable: false })],
  ['a', 'b'],
);
const child = {
  ...table('child', [column('id', 'integer'), column('item_id', 'integer')], ['id']),
  foreignKeys: [
    {
      name: 'child_item_fk',
      columns: ['item_id'],
      referencedSchema: 'my schema',
      referencedTable: 'odd "items"',
      referencedColumns: ['id'],
      onUpdate: 'NO ACTION',
      onDelete: 'CASCADE',
    },
  ],
};
const schema: DatabaseSchema = {
  database: 'my schema',
  tables: [items, pair, child],
  relationships: [],
  routines: [],
  triggers: [],
  loadedAt: '',
};

const planner = (t: TableInfo) => new PgPlanner(schema, t, 'my schema');

describe('PostgreSQL row change planning', () => {
  it('quotes the schema-qualified table and numbers parameters', () => {
    const plan = planner(items).plan(
      { kind: 'insert', id: 'i', values: { name: "it's", flag: 1, tags: '{a,"b c"}' } },
      0,
    );
    expect(pgSqlFor(plan.statement)).toBe(
      `INSERT INTO "my schema"."odd ""items""" ("name", "flag", "tags") VALUES ($1, $2, $3) RETURNING "id"`,
    );
    expect(plan.statement.params).toEqual(["it's", true, '{a,"b c"}']);
    expect(pgDisplayFor(plan.statement)).toBe(
      `INSERT INTO "my schema"."odd ""items""" ("name", "flag", "tags") VALUES ('it''s', TRUE, '{a,"b c"}') RETURNING "id"`,
    );
  });

  it('inserts DEFAULT VALUES when nothing is given, and keeps DEFAULT a keyword', () => {
    const empty = planner(pair).plan({ kind: 'insert', id: 'i', values: {} }, 0);
    expect(pgSqlFor(empty.statement)).toBe('INSERT INTO "my schema"."pair" DEFAULT VALUES');
    expect(empty.warnings).toHaveLength(2);
    const withDefault = planner(items).plan(
      { kind: 'insert', id: 'i', values: { id: { default: true }, name: 'x' } },
      0,
    );
    expect(pgSqlFor(withDefault.statement)).toContain('VALUES (DEFAULT, $1)');
  });

  it('updates without LIMIT, numbering SET values before the key', () => {
    const plan = planner(pair).plan(
      {
        kind: 'update',
        id: 'u',
        keys: [
          { a: 1, b: 'x' },
          { a: 2, b: 'y' },
        ],
        values: { b: 'z' },
      },
      0,
    );
    expect(pgSqlFor(plan.statement)).toBe(
      'UPDATE "my schema"."pair" SET "b" = $1 WHERE ("a", "b") IN (($2, $3), ($4, $5))',
    );
    expect(plan.statement.params).toEqual(['z', 1, 'x', 2, 'y']);
    expect(pgSqlFor(plan.lockCount!)).toBe(
      'SELECT COUNT(*) FROM (SELECT 1 FROM "my schema"."pair" WHERE ("a", "b") IN (($1, $2), ($3, $4)) FOR UPDATE) AS locked',
    );
    expect(plan.requestedRows).toBe(2);
  });

  it('counts rows reached through foreign keys on delete', () => {
    const plan = planner(items).plan({ kind: 'delete', id: 'd', keys: [{ id: 7 }] }, 0);
    expect(pgSqlFor(plan.statement)).toBe(
      'DELETE FROM "my schema"."odd ""items""" WHERE "id" IN ($1)',
    );
    expect(plan.cascades).toHaveLength(1);
    expect(pgSqlFor(plan.cascades[0]!.count)).toBe(
      'SELECT COUNT(*) FROM "my schema"."child" WHERE "item_id" IN (SELECT "id" FROM "my schema"."odd ""items""" WHERE "id" IN ($1))',
    );
    expect(plan.cascades[0]!.action).toBe('CASCADE');
  });

  it('refuses generated and GENERATED ALWAYS identity columns, and binary for non-bytea', () => {
    expect(() =>
      planner(items).plan({ kind: 'insert', id: 'i', values: { name: 'a', total: '1' } }, 0),
    ).toThrow(/generated column/);
    expect(() =>
      planner(items).plan({ kind: 'update', id: 'u', keys: [{ id: 1 }], values: { id: 5 } }, 0),
    ).toThrow(/GENERATED ALWAYS/);
    expect(() =>
      planner(items).plan({ kind: 'insert', id: 'i', values: { name: { hex: '00' } } }, 0),
    ).toThrow(/not a bytea column/);
    expect(() =>
      planner(items).plan({ kind: 'insert', id: 'i', values: { name: null } }, 0),
    ).toThrow(/cannot be NULL/);
  });

  it('refuses tables without a primary key or unique key (never ctid)', () => {
    const loose = table('loose', [column('a', 'integer')], []);
    expect(() =>
      new PgPlanner(schema, loose, 'my schema').plan(
        { kind: 'delete', id: 'd', keys: [{ a: 1 }] },
        0,
      ),
    ).toThrow(/no primary key/);
  });

  it('maps write values to parameters by column type', () => {
    const flag = column('flag', 'boolean');
    expect(toPgParam(flag, 1)).toBe(true);
    expect(toPgParam(flag, 0)).toBe(false);
    expect(toPgParam(flag, true)).toBe(true);
    expect(toPgParam(column('n', 'integer'), true)).toBe(1);
    expect(toPgParam(column('d', 'numeric'), '12345678901234567890.123')).toBe(
      '12345678901234567890.123',
    );
    expect(toPgParam(column('r', 'bytea'), { hex: '00ff' })).toEqual(Buffer.from([0, 255]));
    expect(toPgParam(column('j', 'jsonb'), '{"a": 1}')).toBe('{"a": 1}');
    expect(toPgParam(column('t', 'timestamptz'), null)).toBeNull();
  });

  it('shows long and binary values shortened in the readable statement', () => {
    const plan = planner(items).plan(
      { kind: 'insert', id: 'i', values: { name: 'x'.repeat(300), raw: { hex: 'ab'.repeat(40) } } },
      0,
    );
    const shown = pgDisplayFor(plan.statement);
    expect(shown).toContain(`'${'x'.repeat(200)}'… /* 300 characters */`);
    expect(shown).toContain(`'\\x${'ab'.repeat(32)}…'::bytea /* 40 bytes */`);
  });
});

describe('pgLiteral', () => {
  it('escapes quotes, and uses E-strings for backslashes', () => {
    expect(pgLiteral("it's")).toBe(`'it''s'`);
    expect(pgLiteral('C:\\path')).toBe(`E'C:\\\\path'`);
    expect(pgLiteral("a\\'b")).toBe(`E'a\\\\''b'`);
    expect(pgLiteral('line\nbreak')).toBe(`'line\nbreak'`);
  });

  it('writes NULL, booleans, numbers, special floats and bytea', () => {
    expect(pgLiteral(null)).toBe('NULL');
    expect(pgLiteral(true)).toBe('TRUE');
    expect(pgLiteral(false)).toBe('FALSE');
    expect(pgLiteral(-12.5)).toBe('-12.5');
    expect(pgLiteral(Number.NaN)).toBe(`'NaN'`);
    expect(pgLiteral(Number.POSITIVE_INFINITY)).toBe(`'Infinity'`);
    expect(pgLiteral(Number.NEGATIVE_INFINITY)).toBe(`'-Infinity'`);
    expect(pgLiteral(Buffer.from([0xde, 0xad]))).toBe(`'\\xdead'::bytea`);
    expect(pgLiteral({ a: "b'" })).toBe(`'{"a":"b''"}'`);
  });
});

describe('SQL export', () => {
  const target = { table: '"s"."t"', columns: ['"id"', null, '"name"'], overriding: true };

  it('writes one INSERT per row, leaving out generated columns', () => {
    expect(sqlInsert(target, [1, 'computed', "it's"])).toBe(
      `INSERT INTO "s"."t" ("id", "name") OVERRIDING SYSTEM VALUE VALUES (1, 'it''s');\n`,
    );
    expect(sqlInsert({ ...target, columns: [null], overriding: false }, [1])).toBe(
      'INSERT INTO "s"."t" DEFAULT VALUES;\n',
    );
  });

  it('keeps a table name with line breaks inside the header comment', async () => {
    const chunks: string[] = [];
    const out = Readable.from([[1, null, 'x']]).pipe(
      formatter('sql', ['id', 'total', 'name'], {
        insert: target,
        source: 'Rows of "s"."t\nDROP TABLE x; --"',
      }),
    );
    for await (const chunk of out) chunks.push(String(chunk));
    const lines = chunks.join('').split('\n');
    expect(lines[0]).toMatch(/^-- Rows of "s"\."t DROP TABLE x; --", exported by STARK/);
    expect(lines[1]).toBe('BEGIN;');
    expect(lines.at(-2)).toBe('COMMIT;');
    expect(lines.filter((l) => l.startsWith('DROP'))).toEqual([]);
  });
});
