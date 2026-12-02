import { describe, expect, it } from 'vitest';
import { DEMO_SCHEMA } from '@/test/fake-api';
import { schemaMetrics } from './metrics';

describe('overview metrics', () => {
  it('derives totals and rankings from the schema', () => {
    const m = schemaMetrics(DEMO_SCHEMA);
    const base = DEMO_SCHEMA.tables.filter((t) => t.type === 'table');
    expect(m.tables).toBe(base.length);
    expect(m.views).toBe(DEMO_SCHEMA.tables.length - base.length);
    expect(m.relationships).toBe(DEMO_SCHEMA.relationships.length);
    expect(m.dataBytes).toBe(base.reduce((s, t) => s + (t.dataBytes ?? 0), 0));
    expect(m.largest.length).toBeLessThanOrEqual(8);
    for (let i = 1; i < m.largest.length; i++) {
      expect(m.largest[i - 1]!.bytes).toBeGreaterThanOrEqual(m.largest[i]!.bytes);
    }
    // customers is referenced by orders' foreign key.
    const customers = m.mostConnected.find((d) => d.name === 'customers');
    expect(customers?.incoming).toBeGreaterThan(0);
    expect(
      m.withoutRelationships.every((t) => !m.mostConnected.some((d) => d.name === t.name)),
    ).toBe(true);
    expect(m.engines[0]).toEqual({
      name: 'InnoDB',
      tables: base.filter((t) => t.engine === 'InnoDB').length,
    });
  });

  it('lists tables without a primary key', () => {
    const schema = {
      ...DEMO_SCHEMA,
      tables: [...DEMO_SCHEMA.tables, { ...DEMO_SCHEMA.tables[0]!, name: 'log', primaryKey: [] }],
    };
    expect(schemaMetrics(schema).withoutPrimaryKey.map((t) => t.name)).toContain('log');
  });
});
