import { describe, expect, it } from 'vitest';
import {
  checkCqlType,
  cqlManageOperationSchema,
  cqlTypeUdts,
  formatCqlType,
  isCqlManageOperation,
  parseCqlType,
} from './cassandra-manage.js';
import { anyManageOperationSchema } from './manage.js';

const canonical = (text: string) => formatCqlType(parseCqlType(text));
const issue = (text: string, role: 'column' | 'primaryKey' | 'field' = 'column') => {
  const result = checkCqlType(text, role);
  return result.ok ? null : result.message;
};

describe('CQL types', () => {
  it('parses and re-emits every kind of type canonically', () => {
    expect(canonical('TEXT')).toBe('text');
    expect(canonical(' map < text ,frozen<list<int>> > ')).toBe('map<text, frozen<list<int>>>');
    expect(canonical('tuple<int, text, frozen<set<uuid>>>')).toBe(
      'tuple<int, text, frozen<set<uuid>>>',
    );
    expect(canonical('vector<float, 3>')).toBe('vector<float, 3>');
    // UDT names are folded like CQL does unless quoted, and always written quoted.
    expect(canonical('frozen<Address>')).toBe('frozen<"address">');
    expect(canonical('frozen<"Address">')).toBe('frozen<"Address">');
    expect(cqlTypeUdts(parseCqlType('map<text, frozen<"Pt">>'))).toEqual(['Pt']);
  });

  it('rejects malformed text without letting it through', () => {
    for (const text of [
      '',
      'list<int',
      'map<text>',
      'int; DROP KEYSPACE x',
      'vector<float>',
      "text'",
    ]) {
      expect(() => parseCqlType(text)).toThrow();
    }
  });

  it("enforces Cassandra's nesting and key rules", () => {
    expect(issue('list<list<int>>')).toMatch(/must be frozen/);
    expect(issue('list<frozen<list<int>>>')).toBeNull();
    expect(issue('frozen<list<list<int>>>')).toBeNull();
    expect(issue('list<address>')).toMatch(/frozen<address>/);
    expect(issue('frozen<int>')).toMatch(/only for collections/);
    expect(issue('list<counter>')).toMatch(/counter/);
    expect(issue('set<duration>')).toMatch(/duration/);
    expect(issue('counter')).toBeNull();
    expect(issue('counter', 'primaryKey')).toMatch(/primary key/);
    expect(issue('list<int>', 'primaryKey')).toMatch(/frozen/);
    expect(issue('frozen<list<int>>', 'primaryKey')).toBeNull();
    expect(issue('duration', 'primaryKey')).toMatch(/duration/);
    expect(issue('address', 'field')).toMatch(/frozen/);
    expect(issue('counter', 'field')).toMatch(/counter/);
    expect(issue('vector<float, 0>')).toMatch(/dimensions/);
  });
});

describe('operation schema', () => {
  it('accepts Cassandra and MySQL actions in one union and tells them apart', () => {
    const cql = anyManageOperationSchema.parse({
      action: 'createKeyspace',
      name: 'stark_x',
      replication: { strategy: 'SimpleStrategy', replicationFactor: 1 },
    });
    expect(cql).toMatchObject({ durableWrites: true, ifNotExists: false });
    expect(isCqlManageOperation(cql)).toBe(true);
    const my = anyManageOperationSchema.parse({ action: 'createDatabase', name: 'x' });
    expect(isCqlManageOperation(my)).toBe(false);
  });

  it('validates names, replication and types', () => {
    const bad = (op: unknown) => cqlManageOperationSchema.safeParse(op).success;
    expect(
      bad({
        action: 'createKeyspace',
        name: 'has space',
        replication: { strategy: 'SimpleStrategy', replicationFactor: 1 },
      }),
    ).toBe(false);
    expect(
      bad({
        action: 'createKeyspace',
        name: 'x'.repeat(49),
        replication: { strategy: 'SimpleStrategy', replicationFactor: 1 },
      }),
    ).toBe(false);
    expect(
      bad({
        action: 'createKeyspace',
        name: 'ok',
        replication: { strategy: 'NetworkTopologyStrategy', dataCenters: { "dc1'": 1 } },
      }),
    ).toBe(false);
    expect(
      bad({
        action: 'createKeyspace',
        name: 'ok',
        replication: { strategy: 'NetworkTopologyStrategy', dataCenters: { dc1: 0 } },
      }),
    ).toBe(false);
    expect(
      bad({
        action: 'addCqlColumns',
        database: 'ks',
        table: 't',
        columns: [{ name: 'a', type: 'int) WITH x' }],
      }),
    ).toBe(false);
  });
});
