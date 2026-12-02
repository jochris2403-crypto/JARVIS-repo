import type { DatabaseSchema, SchemaObjectKind } from '@jarvis/shared';
import { formatCount } from '@/lib/utils';

export interface ObjectRow {
  kind: SchemaObjectKind;
  name: string;
  /** Short, real metadata: signature, columns, timing… */
  detail: string;
  /** Rows (estimate) for tables; null otherwise. */
  rows: number | null;
  size: number | null;
  /** Searchable text besides the name (comment, table of a trigger, types). */
  extra: string;
}

/** One list of every object in the database, from the introspected schema. */
export function objectRows(schema: DatabaseSchema): ObjectRow[] {
  const rows: ObjectRow[] = [];
  for (const t of schema.tables) {
    const columns = `${formatCount(t.columns.length)} ${t.columns.length === 1 ? 'column' : 'columns'}`;
    rows.push({
      kind: t.type,
      name: t.name,
      detail:
        t.type === 'table'
          ? [columns, t.engine, t.primaryKey.length === 0 ? 'no primary key' : null]
              .filter(Boolean)
              .join(' · ')
          : columns,
      rows: t.type === 'table' ? t.rowEstimate : null,
      size: t.dataBytes === null ? null : t.dataBytes + (t.indexBytes ?? 0),
      extra: `${t.comment} ${t.columns.map((c) => c.name).join(' ')}`,
    });
  }
  for (const r of schema.routines) {
    const params = r.parameters
      .map((p) => `${r.type === 'procedure' ? `${p.mode} ` : ''}${p.name} ${p.dataType}`)
      .join(', ');
    rows.push({
      kind: r.type,
      name: r.name,
      detail: `(${params})${r.returns ? ` → ${r.returns}` : ''} · ${r.dataAccess}${r.deterministic ? ' · deterministic' : ''}`,
      rows: null,
      size: null,
      extra: `${r.comment} ${r.definer}`,
    });
  }
  for (const t of schema.triggers) {
    rows.push({
      kind: 'trigger',
      name: t.name,
      detail: `${t.timing} ${t.event} on ${t.table}`,
      rows: null,
      size: null,
      extra: `${t.table} ${t.definer}`,
    });
  }
  return rows.sort((a, b) => a.name.localeCompare(b.name));
}
