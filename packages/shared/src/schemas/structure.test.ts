import { describe, expect, it } from 'vitest';
import type { ColumnInfo } from './database-schema.js';
import {
  columnDefinitionFromInfo,
  dataTypeIssue,
  formatDataType,
  parseColumnType,
  structureChangeSchema,
  type DataType,
} from './structure.js';

const type = (over: Partial<DataType>): DataType => ({
  name: 'INT',
  length: null,
  scale: null,
  unsigned: false,
  zerofill: false,
  values: [],
  ...over,
});

const info = (over: Partial<ColumnInfo>): ColumnInfo => ({
  name: 'c',
  position: 1,
  dataType: 'int',
  columnType: 'int',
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
  ...over,
});

describe('parseColumnType', () => {
  it.each([
    ['int', type({})],
    ['int unsigned', type({ unsigned: true })],
    ['int(5) unsigned zerofill', type({ length: 5, unsigned: true, zerofill: true })],
    ['tinyint(1)', type({ name: 'TINYINT', length: 1 })],
    ['decimal(10,2) unsigned', type({ name: 'DECIMAL', length: 10, scale: 2, unsigned: true })],
    ['varchar(80)', type({ name: 'VARCHAR', length: 80 })],
    ['datetime(3)', type({ name: 'DATETIME', length: 3 })],
    ['geomcollection', type({ name: 'GEOMETRYCOLLECTION' })],
    ["enum('a','it''s','b\\\\c')", type({ name: 'ENUM', values: ['a', "it's", 'b\\c'] })],
    ["set('x','y,z')", null],
  ])('reads %s', (input, expected) => {
    expect(parseColumnType(input)).toEqual(expected);
  });

  it('refuses types it does not write', () => {
    expect(parseColumnType('vector(3)')).toBeNull();
    expect(parseColumnType('varchar(abc)')).toBeNull();
    expect(parseColumnType('varchar')).toBeNull();
  });
});

describe('dataTypeIssue', () => {
  it('checks parameters against the catalogue', () => {
    expect(dataTypeIssue(type({ name: 'VARCHAR' }))).toMatch(/needs a length/);
    expect(dataTypeIssue(type({ name: 'TEXT', length: 4 }))).toMatch(/no size/);
    expect(dataTypeIssue(type({ name: 'DECIMAL', length: 5, scale: 6 }))).toMatch(/larger/);
    expect(dataTypeIssue(type({ name: 'DATE', unsigned: true }))).toMatch(/UNSIGNED/);
    expect(dataTypeIssue(type({ name: 'ENUM' }))).toMatch(/at least one/);
    expect(dataTypeIssue(type({ name: 'ENUM', values: ['a', 'A'] }))).toMatch(/twice/);
    expect(dataTypeIssue(type({ name: 'TIME', length: 7 }))).toMatch(/between 0 and 6/);
    expect(dataTypeIssue(type({ name: 'DECIMAL', length: 10, scale: 2 }))).toBeNull();
  });

  it('formats types for display', () => {
    expect(formatDataType(type({ name: 'DECIMAL', length: 10, scale: 2, unsigned: true }))).toBe(
      'DECIMAL(10,2) UNSIGNED',
    );
    expect(formatDataType(type({ name: 'ENUM', values: ["it's"] }))).toBe("ENUM('it''s')");
  });
});

describe('columnDefinitionFromInfo', () => {
  it('reads defaults, ON UPDATE and INVISIBLE', () => {
    const { definition, warnings } = columnDefinitionFromInfo(
      info({
        dataType: 'datetime',
        columnType: 'datetime(3)',
        defaultValue: 'CURRENT_TIMESTAMP(3)',
        extra: 'DEFAULT_GENERATED on update CURRENT_TIMESTAMP(3)',
      }),
    );
    expect(warnings).toEqual([]);
    expect(definition.default).toEqual({ kind: 'expression', expression: 'CURRENT_TIMESTAMP' });
    expect(definition.onUpdateCurrentTimestamp).toBe(true);

    expect(
      columnDefinitionFromInfo(info({ defaultValue: 'uuid()', extra: 'DEFAULT_GENERATED' }))
        .definition.default,
    ).toEqual({ kind: 'expression', expression: 'UUID' });
    expect(
      columnDefinitionFromInfo(
        info({ dataType: 'bit', columnType: 'bit(3)', defaultValue: "b'101'" }),
      ).definition.default,
    ).toEqual({ kind: 'value', value: '101' });
    expect(columnDefinitionFromInfo(info({ extra: 'INVISIBLE' })).definition.invisible).toBe(true);
  });

  it('warns about default expressions it cannot carry over', () => {
    const { definition, warnings } = columnDefinitionFromInfo(
      info({ defaultValue: '(`a` + 1)', extra: 'DEFAULT_GENERATED' }),
    );
    expect(definition.default).toEqual({ kind: 'none' });
    expect(warnings[0]).toMatch(/cannot be edited/);
  });
});

describe('structureChangeSchema', () => {
  it('rejects names MySQL would not accept', () => {
    const base = { kind: 'renameTable', table: 'a' } as const;
    expect(structureChangeSchema.safeParse({ ...base, newName: 'ok name' }).success).toBe(true);
    expect(structureChangeSchema.safeParse({ ...base, newName: 'trailing ' }).success).toBe(false);
    expect(structureChangeSchema.safeParse({ ...base, newName: 'x'.repeat(65) }).success).toBe(
      false,
    );
  });

  it('rejects charset names that are not plain words', () => {
    const result = structureChangeSchema.safeParse({
      kind: 'createTable',
      table: 't',
      columns: [{ name: 'a', type: { name: 'INT' }, nullable: false }],
      charset: 'utf8mb4; DROP TABLE x',
    });
    expect(result.success).toBe(false);
  });

  it('only accepts known data types', () => {
    const result = structureChangeSchema.safeParse({
      kind: 'addColumn',
      table: 't',
      column: { name: 'a', type: { name: 'INT); DROP TABLE t; --' }, nullable: true },
    });
    expect(result.success).toBe(false);
  });
});
