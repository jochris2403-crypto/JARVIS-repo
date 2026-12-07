import { describe, expect, it } from 'vitest';
import { MODULE_NAV, moduleNav } from './modules';

describe('moduleNav', () => {
  it('shows every workspace for MySQL (and connections without an engine)', () => {
    expect(moduleNav('jarvis', 'mysql')).toBe(MODULE_NAV.jarvis);
    expect(moduleNav('jarvis', undefined)).toBe(MODULE_NAV.jarvis);
  });

  it('keeps the Holomap for PostgreSQL', () => {
    const nav = moduleNav('jarvis', 'postgres');
    expect(nav.map((w) => [w.id, w.label])).toEqual([
      ['overview', 'Overview'],
      ['schema', 'Schematics'],
      ['relationships', 'Holomap'],
      ['query', 'Workshop'],
    ]);
    expect(nav.find((w) => w.id === 'schema')?.description).toContain('in a schema');
  });

  it('drops the Holomap for Cassandra and renumbers the shortcuts', () => {
    const nav = moduleNav('jarvis', 'cassandra');
    expect(nav.map((w) => [w.id, w.shortcut])).toEqual([
      ['overview', '1'],
      ['schema', '2'],
      ['query', '3'],
    ]);
    expect(nav.find((w) => w.id === 'schema')?.description).toContain('in a keyspace');
    expect(nav.find((w) => w.id === 'query')).toMatchObject({
      label: 'Workshop',
      description:
        'Page through table data or read one partition (read-only), build CQL reads of one table visually, or write CQL.',
    });
  });

  it('leaves the other modules alone', () => {
    expect(moduleNav('edith', 'cassandra')).toBe(MODULE_NAV.edith);
  });
});
