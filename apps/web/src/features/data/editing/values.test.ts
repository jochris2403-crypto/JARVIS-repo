import type { ColumnInfo } from '@jarvis/shared';
import { describe, expect, it } from 'vitest';
import { usePendingStore, overlayByRow, toRequest } from './pending-store';
import {
  checkDraft,
  draftForInsert,
  draftFromCell,
  editableInline,
  fieldSpec,
  parseMembers,
  type Draft,
} from './values';

function col(columnType: string, overrides: Partial<ColumnInfo> = {}): ColumnInfo {
  return {
    name: 'c',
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
    ...overrides,
  };
}
const value = (text: string): Draft => ({ mode: 'value', text });
const check = (column: ColumnInfo, text: string) => checkDraft(column, value(text));

describe('field kinds', () => {
  it('picks an input per type', () => {
    expect(fieldSpec(col('tinyint(1)')).kind).toBe('boolean');
    expect(fieldSpec(col('int unsigned')).kind).toBe('integer');
    expect(fieldSpec(col('decimal(10,2)')).kind).toBe('decimal');
    expect(fieldSpec(col('datetime(3)')).kind).toBe('datetime');
    expect(fieldSpec(col('longtext')).kind).toBe('longtext');
    expect(fieldSpec(col('varbinary(16)')).kind).toBe('binary');
    expect(fieldSpec(col('json')).kind).toBe('json');
    expect(fieldSpec(col('point')).kind).toBe('readonly');
    expect(fieldSpec(col('int', { generated: true })).kind).toBe('readonly');
    expect(fieldSpec(col("enum('a','b')"))).toMatchObject({ kind: 'enum', options: ['a', 'b'] });
    expect(parseMembers("set('it''s','x,y')")).toEqual(["it's", 'x,y']);
  });

  it('starts inserts at DEFAULT, NULL or empty, and edits from the stored value', () => {
    expect(draftForInsert(col('int', { autoIncrement: true, nullable: false })).mode).toBe(
      'default',
    );
    expect(draftForInsert(col('int', { defaultValue: '0', nullable: false })).mode).toBe('default');
    expect(draftForInsert(col('int')).mode).toBe('null');
    expect(draftForInsert(col('int', { nullable: false }))).toEqual(value(''));
    expect(draftFromCell(col('varbinary(4)'), { binary: '00ff', bytes: 2 })).toEqual(
      value('0x00ff'),
    );
    // A preview of a larger value cannot be edited as text: it is kept unless replaced.
    expect(draftFromCell(col('blob'), { binary: 'ab', bytes: 900 }).mode).toBe('keep');
    expect(draftFromCell(col('bit(8)'), { binary: '05', bytes: 1 })).toEqual(value('5'));
  });
});

describe('validation mirrors MySQL', () => {
  it('checks integer ranges, keeping big values as text', () => {
    expect(check(col('tinyint'), '128')).toEqual({ error: 'Must be between -128 and 127.' });
    expect(check(col('tinyint unsigned'), '255')).toEqual({ value: 255 });
    expect(check(col('int'), '1.5')).toMatchObject({ error: expect.stringMatching(/whole/) });
    expect(check(col('bigint unsigned'), '18446744073709551615')).toEqual({
      value: '18446744073709551615',
    });
  });

  it('checks DECIMAL digits without converting to a number', () => {
    const money = col('decimal(10,2)', { numericPrecision: 10, numericScale: 2 });
    expect(check(money, '12345678.99')).toEqual({ value: '12345678.99' });
    expect(check(money, '123456789')).toMatchObject({ error: expect.stringMatching(/8 digits/) });
    expect(check(money, '1.999')).toMatchObject({ error: expect.stringMatching(/2 decimal/) });
    const wide = col('decimal(30,10)', { numericPrecision: 30, numericScale: 10 });
    expect(check(wide, '12345678901234567890.0123456789')).toEqual({
      value: '12345678901234567890.0123456789',
    });
  });

  it('checks text length, dates, times and fractional seconds', () => {
    expect(check(col('varchar(3)', { charMaxLength: 3 }), 'abcd')).toMatchObject({
      error: expect.stringMatching(/At most 3/),
    });
    expect(check(col('varchar(3)', { charMaxLength: 3 }), 'ééé')).toEqual({ value: 'ééé' });
    expect(check(col('date'), '2026-02-30')).toMatchObject({ error: expect.any(String) });
    expect(check(col('date'), '2024-02-29')).toEqual({ value: '2024-02-29' });
    expect(check(col('datetime'), '2026-01-31T09:30')).toEqual({ value: '2026-01-31 09:30' });
    expect(check(col('datetime'), '2026-01-31 09:30:00.5')).toMatchObject({
      error: expect.stringMatching(/whole seconds/),
    });
    expect(check(col('datetime(3)'), '2026-01-31 09:30:00.123')).toEqual({
      value: '2026-01-31 09:30:00.123',
    });
    expect(check(col('time'), '-838:59:59')).toEqual({ value: '-838:59:59' });
    expect(check(col('time'), '839:00:00')).toMatchObject({ error: expect.any(String) });
    expect(check(col('timestamp'), '1960-01-01 00:00:00')).toMatchObject({
      error: expect.any(String),
    });
  });

  it('checks ENUM/SET members, JSON, hex and BIT', () => {
    expect(check(col("enum('a','b')"), 'c')).toMatchObject({ error: expect.any(String) });
    expect(check(col("set('a','b')"), 'a,b')).toEqual({ value: 'a,b' });
    expect(check(col('json'), '{"n": 12345678901234567890}')).toEqual({
      value: '{"n": 12345678901234567890}',
    });
    expect(check(col('json'), '{nope')).toEqual({ error: 'Not valid JSON.' });
    expect(check(col('varbinary(2)', { charMaxLength: 2 }), '0x00FF')).toEqual({
      value: { hex: '00ff' },
    });
    expect(check(col('varbinary(2)', { charMaxLength: 2 }), '0x00ff00')).toMatchObject({
      error: expect.stringMatching(/2 bytes/),
    });
    expect(check(col('bit(10)'), '513')).toEqual({ value: { hex: '0201' } });
    expect(check(col('bit(1)'), '2')).toMatchObject({ error: expect.any(String) });
  });

  it('handles NULL and DEFAULT', () => {
    expect(checkDraft(col('int', { nullable: false }), { mode: 'null', text: '' })).toEqual({
      error: 'Cannot be NULL.',
    });
    expect(checkDraft(col('int'), { mode: 'default', text: '' })).toEqual({
      value: { default: true },
    });
  });

  it('keeps key, binary and generated columns out of inline editing', () => {
    expect(editableInline(col('int', { name: 'id' }), ['id'])).toBe(false);
    expect(editableInline(col('blob'), ['id'])).toBe(false);
    expect(editableInline(col('varchar(9)'), ['id'])).toBe(true);
  });
});

describe('pending changes', () => {
  it('merges edits of a row, and a delete replaces them', () => {
    const store = usePendingStore.getState();
    const row = { rowId: 'r1', key: { id: 1 } };
    store.editRow('t', row, { name: 'a' });
    store.editRow('t', row, { country: 'GB' });
    store.insert('t', { name: 'new' });
    let list = usePendingStore.getState().byTable.t!;
    expect(list).toHaveLength(2);
    expect(toRequest(list)[0]).toEqual({
      kind: 'update',
      id: list[0]!.id,
      keys: [{ id: 1 }],
      values: { name: 'a', country: 'GB' },
    });
    store.revertCell('t', 'r1', 'name');
    expect(overlayByRow(usePendingStore.getState().byTable.t!).get('r1')?.values).toEqual({
      country: 'GB',
    });
    store.deleteRows('t', [row, { rowId: 'r2', key: { id: 2 } }]);
    list = usePendingStore.getState().byTable.t!;
    expect(list.map((c) => c.kind)).toEqual(['insert', 'delete']);
    expect(overlayByRow(list).get('r2')?.deleted).toBe(true);
    store.clear('t');
    expect(usePendingStore.getState().byTable.t).toBeUndefined();
  });

  it('splits bulk edits into chunks the server accepts', () => {
    const rows = Array.from({ length: 2500 }, (_, i) => ({ rowId: `r${i}`, key: { id: i } }));
    usePendingStore.getState().bulkSet('bulk', rows, { country: 'FR' });
    const list = usePendingStore.getState().byTable.bulk!;
    expect(list.map((c) => (c.kind === 'update' ? c.keys.length : 0))).toEqual([1000, 1000, 500]);
    usePendingStore.getState().clear('bulk');
  });
});

describe('PostgreSQL columns', () => {
  // Spelled as the PostgreSQL introspector reports them.
  const pg = (dataType: string, columnType: string, overrides: Partial<ColumnInfo> = {}) =>
    col(columnType, { dataType, ...overrides });

  it('picks controls for PostgreSQL types', () => {
    expect(fieldSpec(pg('boolean', 'boolean')).kind).toBe('boolean');
    expect(fieldSpec(pg('jsonb', 'jsonb')).kind).toBe('json');
    expect(fieldSpec(pg('timestamptz', 'timestamp with time zone')).kind).toBe('datetime');
    expect(fieldSpec(pg('timestamp', 'timestamp without time zone')).kind).toBe('datetime');
    expect(fieldSpec(pg('timetz', 'time with time zone')).kind).toBe('time');
    expect(fieldSpec(pg('text[]', 'text[]')).kind).toBe('text');
    expect(fieldSpec(pg('bytea', 'bytea')).kind).toBe('binary');
    expect(fieldSpec(pg('interval', 'interval')).kind).toBe('text');
    expect(fieldSpec(pg('money', 'money')).kind).toBe('text');
    expect(fieldSpec(pg('mood', 'mood')).kind).toBe('text');
    expect(fieldSpec(pg('bit', 'bit(4)', { charMaxLength: 4 })).kind).toBe('text');
    expect(
      fieldSpec(pg('integer', 'integer', { extra: 'GENERATED ALWAYS AS IDENTITY' })),
    ).toMatchObject({ kind: 'readonly', readonlyReason: expect.stringMatching(/PostgreSQL/) });
    // BY DEFAULT identity columns may be given a value.
    expect(
      fieldSpec(pg('integer', 'integer', { extra: 'GENERATED BY DEFAULT AS IDENTITY' })).kind,
    ).toBe('integer');
    expect(
      fieldSpec(
        pg('numeric', 'numeric', { generated: true, extra: 'GENERATED ALWAYS AS (…) STORED' }),
      ).readonlyReason,
    ).toBe('Generated column: PostgreSQL computes it.');
    // MySQL's wording is unchanged.
    expect(fieldSpec(col('int', { generated: true })).readonlyReason).toBe(
      'Generated column: MySQL computes it.',
    );
  });

  it('writes booleans as true / false', () => {
    const flag = pg('boolean', 'boolean');
    expect(check(flag, '1')).toEqual({ value: true });
    expect(check(flag, '0')).toEqual({ value: false });
    expect(check(flag, '2')).toMatchObject({ error: expect.any(String) });
    expect(draftFromCell(flag, true)).toEqual(value('1'));
    // MySQL's TINYINT(1) stays a number.
    expect(check(col('tinyint(1)'), '1')).toEqual({ value: 1 });
  });

  it('accepts zones and six fractional digits on timestamps, any year, and infinity', () => {
    const tz = pg('timestamptz', 'timestamp with time zone');
    expect(check(tz, '2026-01-31 04:00:00.123456+00')).toEqual({
      value: '2026-01-31 04:00:00.123456+00',
    });
    expect(check(tz, '2026-01-31 09:30:00+05:30')).toEqual({ value: '2026-01-31 09:30:00+05:30' });
    expect(check(tz, '2026-01-31T09:30:00Z')).toEqual({ value: '2026-01-31 09:30:00Z' });
    expect(check(tz, 'infinity')).toEqual({ value: 'infinity' });
    expect(check(tz, '2026-02-30 00:00:00+00')).toMatchObject({ error: expect.any(String) });
    const plain = pg('timestamp', 'timestamp without time zone');
    expect(check(plain, '1900-01-01 00:00:00')).toEqual({ value: '1900-01-01 00:00:00' });
    // No zone on a timestamp without one.
    expect(check(plain, '2026-01-31 09:30:00+00')).toMatchObject({ error: expect.any(String) });
    expect(
      check(pg('timestamp', 'timestamp(0) without time zone'), '2026-01-31 09:30:00.5'),
    ).toEqual({
      error: 'This column stores whole seconds.',
    });
    // MySQL's TIMESTAMP keeps its range and whole seconds by default.
    expect(check(col('timestamp'), '1900-01-01 00:00:00')).toMatchObject({
      error: expect.stringMatching(/1970/),
    });
    const timetz = pg('timetz', 'time with time zone');
    expect(check(timetz, '09:30:00+02')).toEqual({ value: '09:30:00+02' });
    expect(check(pg('time', 'time without time zone'), '25:00:00')).toMatchObject({
      error: expect.stringMatching(/24:00:00/),
    });
  });

  it('leaves numeric without precision unbounded, and checks uuids, bits and arrays', () => {
    expect(check(pg('numeric', 'numeric'), '12345678901234567890.123456789')).toEqual({
      value: '12345678901234567890.123456789',
    });
    expect(
      check(pg('numeric', 'numeric(5,2)', { numericPrecision: 5, numericScale: 2 }), '1234.5'),
    ).toMatchObject({ error: expect.stringMatching(/3 digits/) });
    expect(check(pg('double precision', 'double precision'), 'NaN')).toEqual({ value: 'NaN' });
    const uuid = pg('uuid', 'uuid');
    expect(check(uuid, '123e4567-e89b-12d3-a456-426614174000')).toEqual({
      value: '123e4567-e89b-12d3-a456-426614174000',
    });
    expect(check(uuid, 'nope')).toMatchObject({ error: expect.stringMatching(/UUID/) });
    expect(check(pg('bit', 'bit(4)', { charMaxLength: 4 }), '0101')).toEqual({ value: '0101' });
    expect(check(pg('bit', 'bit(4)', { charMaxLength: 4 }), '0121')).toMatchObject({
      error: 'Use only 0 and 1.',
    });
    // A varchar(3)[] literal is longer than 3 characters; PostgreSQL checks each element.
    expect(
      check(pg('varchar[]', 'character varying(3)[]', { charMaxLength: 3 }), '{abc,def}'),
    ).toEqual({ value: '{abc,def}' });
  });
});
