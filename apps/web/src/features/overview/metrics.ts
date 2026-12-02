import type { DatabaseSchema, TableInfo } from '@jarvis/shared';

/*
 * Figures the Overview derives from the introspected schema. Pure functions over
 * real metadata: nothing here is estimated beyond what MySQL itself reports
 * (row counts and sizes are InnoDB statistics, labelled as such in the UI).
 */

export interface TableDegree {
  name: string;
  /** Foreign keys this table declares (it references others). */
  outgoing: number;
  /** Foreign keys in other tables that reference this one. */
  incoming: number;
  total: number;
}

export interface SchemaMetrics {
  tables: number;
  views: number;
  columns: number;
  relationships: number;
  routines: number;
  procedures: number;
  functions: number;
  triggers: number;
  /** Data + index bytes of base tables, where MySQL reports them. */
  dataBytes: number;
  indexBytes: number;
  rowEstimate: number;
  /** Largest base tables by data + index size. */
  largest: { table: TableInfo; bytes: number }[];
  /** Tables with the most relationships (either direction), most first. */
  mostConnected: TableDegree[];
  withoutPrimaryKey: TableInfo[];
  /** Base tables that neither reference nor are referenced by another table. */
  withoutRelationships: TableInfo[];
  /** Storage engines of base tables, most used first. */
  engines: { name: string; tables: number }[];
  /** Default collations of base tables, most used first. */
  tableCollations: { name: string; tables: number }[];
}

const tally = (values: (string | null)[]) => {
  const counts = new Map<string, number>();
  for (const value of values) if (value) counts.set(value, (counts.get(value) ?? 0) + 1);
  return [...counts]
    .map(([name, tables]) => ({ name, tables }))
    .sort((a, b) => b.tables - a.tables || a.name.localeCompare(b.name));
};

export function tableBytes(table: TableInfo): number | null {
  return table.dataBytes === null ? null : table.dataBytes + (table.indexBytes ?? 0);
}

export function tableDegrees(schema: DatabaseSchema): Map<string, TableDegree> {
  const degrees = new Map<string, TableDegree>();
  const get = (name: string) => {
    let d = degrees.get(name);
    if (!d) degrees.set(name, (d = { name, outgoing: 0, incoming: 0, total: 0 }));
    return d;
  };
  for (const table of schema.tables) get(table.name);
  for (const rel of schema.relationships) {
    get(rel.fromTable).outgoing++;
    // References into another database are counted only on the declaring side.
    if (rel.toSchema === schema.database) get(rel.toTable).incoming++;
  }
  for (const d of degrees.values()) d.total = d.outgoing + d.incoming;
  return degrees;
}

export function schemaMetrics(schema: DatabaseSchema, top = 8): SchemaMetrics {
  const base = schema.tables.filter((t) => t.type === 'table');
  const degrees = tableDegrees(schema);
  const sized = base
    .map((table) => ({ table, bytes: tableBytes(table) }))
    .filter((t): t is { table: TableInfo; bytes: number } => t.bytes !== null);

  return {
    tables: base.length,
    views: schema.tables.length - base.length,
    columns: schema.tables.reduce((sum, t) => sum + t.columns.length, 0),
    relationships: schema.relationships.length,
    routines: schema.routines.length,
    procedures: schema.routines.filter((r) => r.type === 'procedure').length,
    functions: schema.routines.filter((r) => r.type === 'function').length,
    triggers: schema.triggers.length,
    dataBytes: base.reduce((sum, t) => sum + (t.dataBytes ?? 0), 0),
    indexBytes: base.reduce((sum, t) => sum + (t.indexBytes ?? 0), 0),
    rowEstimate: base.reduce((sum, t) => sum + (t.rowEstimate ?? 0), 0),
    largest: sized.sort((a, b) => b.bytes - a.bytes).slice(0, top),
    mostConnected: [...degrees.values()]
      .filter((d) => d.total > 0)
      .sort((a, b) => b.total - a.total || a.name.localeCompare(b.name))
      .slice(0, top),
    withoutPrimaryKey: base.filter((t) => t.primaryKey.length === 0),
    withoutRelationships: base.filter((t) => (degrees.get(t.name)?.total ?? 0) === 0),
    engines: tally(base.map((t) => t.engine)),
    tableCollations: tally(base.map((t) => t.collation)),
  };
}
