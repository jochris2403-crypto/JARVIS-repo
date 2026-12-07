import { describe, expect, it } from 'vitest';
import {
  chLiteral,
  chQuote,
  chString,
  clickhouseRows,
  clickhouseUrl,
  inlineParams,
  isClickHouseNumeric,
  toClickHouseConnectionError,
  toClickHouseQueryError,
} from './clickhouse.js';
import { baseType } from '../introspection/clickhouse-introspector.js';

const ssl = { enabled: false, rejectUnauthorized: true, ca: undefined };

describe('clickhouseUrl', () => {
  it('builds the HTTP address from host, port and TLS', () => {
    expect(clickhouseUrl({ host: 'db', port: 8123, ssl })).toBe('http://db:8123');
    expect(clickhouseUrl({ host: 'db', port: 8443, ssl: { ...ssl, enabled: true } })).toBe(
      'https://db:8443',
    );
  });

  it('takes a full URL in the host as is', () => {
    expect(clickhouseUrl({ host: ' https://abc.clickhouse.cloud:8443/ ', port: 1, ssl })).toBe(
      'https://abc.clickhouse.cloud:8443',
    );
  });
});

describe('ClickHouse literals', () => {
  it('quotes identifiers and strings with backslash escapes', () => {
    expect(chQuote('we`ird\\name')).toBe('`we\\`ird\\\\name`');
    expect(chString("it's a \\ test")).toBe("'it\\'s a \\\\ test'");
  });

  it('turns values into literals', () => {
    expect(chLiteral(null)).toBe('NULL');
    expect(chLiteral(true)).toBe('true');
    expect(chLiteral(42.5)).toBe('42.5');
    expect(chLiteral(12345678901234567890n)).toBe('12345678901234567890');
    expect(chLiteral(new Date('2026-01-02T03:04:05Z'))).toBe("'2026-01-02 03:04:05'");
    expect(chLiteral("x'; DROP TABLE t; --")).toBe("'x\\'; DROP TABLE t; --'");
    expect(() => chLiteral(Number.NaN)).toThrow(/finite/);
  });
});

describe('inlineParams', () => {
  it('replaces placeholders, leaving quoted text and comments alone', () => {
    const sql = 'SELECT `a?` , \'b?\', ? -- c?\nFROM t /* d? */ WHERE x = ? AND y = "e?"';
    expect(inlineParams(sql, [1, "o'k"])).toBe(
      "SELECT `a?` , 'b?', 1 -- c?\nFROM t /* d? */ WHERE x = 'o\\'k' AND y = \"e?\"",
    );
  });

  it('copes with escaped quotes inside literals', () => {
    expect(inlineParams("SELECT 'it\\'s ?', ?", [2])).toBe("SELECT 'it\\'s ?', 2");
    expect(inlineParams("SELECT 'it''s ?', ?", [3])).toBe("SELECT 'it''s ?', 3");
  });

  it('throws when placeholders and parameters do not match', () => {
    expect(() => inlineParams('SELECT ?', [])).toThrow(/More placeholders/);
    expect(() => inlineParams('SELECT 1', [1])).toThrow(/More parameters/);
  });
});

describe('ClickHouse results', () => {
  it('reads JSONCompactEachRowWithNamesAndTypes into columns and rows', () => {
    const { columns, rows } = clickhouseRows([
      ['id', 'name', 'tags', 'amount'],
      ['UInt64', 'Nullable(String)', 'Array(String)', 'Decimal(10, 2)'],
      ['18446744073709551615', null, ['a', 'b'], 1.5],
    ]);
    expect(columns.map((c) => [c.name, c.numeric])).toEqual([
      ['id', true],
      ['name', false],
      ['tags', false],
      ['amount', true],
    ]);
    // 64-bit integers arrive quoted and stay exact.
    expect(rows).toEqual([['18446744073709551615', null, '["a","b"]', 1.5]]);
  });

  it('knows numeric types through Nullable and LowCardinality', () => {
    expect(isClickHouseNumeric('Nullable(Int32)')).toBe(true);
    expect(isClickHouseNumeric('LowCardinality(String)')).toBe(false);
    expect(baseType('Nullable(LowCardinality(String))')).toBe('String');
    expect(baseType("DateTime64(3, 'UTC')")).toBe('DateTime64');
  });
});

describe('ClickHouse errors', () => {
  const params = { host: 'db', port: 8123, user: 'bob', ssl };

  it('explains connection failures', () => {
    expect(
      toClickHouseConnectionError(Object.assign(new Error('x'), { code: 'ECONNREFUSED' }), params)
        .message,
    ).toMatch(/Nothing is listening at http:\/\/db:8123/);
    expect(
      toClickHouseConnectionError(
        Object.assign(new Error('Authentication failed: password is incorrect'), {
          type: 'AUTHENTICATION_FAILED',
        }),
        params,
      ).message,
    ).toMatch(/refused the user "bob"/);
  });

  it('maps query failures to codes', () => {
    expect(toClickHouseQueryError(Object.assign(new Error('x'), { name: 'AbortError' })).code).toBe(
      'QUERY_CANCELLED',
    );
    expect(
      toClickHouseQueryError(
        Object.assign(new Error('Timeout exceeded: elapsed 5 seconds'), {
          type: 'TIMEOUT_EXCEEDED',
        }),
      ).code,
    ).toBe('QUERY_TIMEOUT');
    expect(toClickHouseQueryError(new Error('Cannot execute query in readonly mode')).code).toBe(
      'READ_ONLY',
    );
    const failed = toClickHouseQueryError(new Error('Unknown table expression identifier'));
    expect(failed.code).toBe('DB_QUERY_FAILED');
    expect(failed.message).toBe('Unknown table expression identifier');
  });
});
