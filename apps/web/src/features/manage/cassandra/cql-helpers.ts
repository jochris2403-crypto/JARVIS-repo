import {
  checkCqlType,
  cqlNameSchema,
  cqlTypeUdts,
  parseCqlType,
  type CqlColumnInfo,
  type CqlIndexTarget,
  type CqlTableInfo,
  type CqlTypeRole,
  type ManagedKeyspace,
} from '@jarvis/shared';

// Pure helpers of the Cassandra management and structure forms.

/** Client-side check of a new CQL name with the shared rules; the server checks again. */
export function cqlNameError(name: string): string | undefined {
  if (name === '') return undefined;
  const result = cqlNameSchema.safeParse(name);
  return result.success ? undefined : result.error.issues[0]?.message;
}

/** Why a type is refused in this role (or names a type the keyspace lacks), or undefined. */
export function cqlTypeError(
  text: string,
  role: CqlTypeRole,
  udts: readonly string[],
): string | undefined {
  if (text.trim() === '') return undefined;
  const checked = checkCqlType(text, role);
  if (!checked.ok) return checked.message;
  const missing = cqlTypeUdts(checked.type).find((name) => !udts.includes(name));
  return missing ? `There is no type named ${missing} in this keyspace.` : undefined;
}

/** What an index on this column can cover, from its CQL type. */
export function indexTargets(type: string): CqlIndexTarget[] {
  let parsed;
  try {
    parsed = parseCqlType(type);
  } catch {
    return ['value'];
  }
  if (parsed.kind === 'list' || parsed.kind === 'set') return ['values'];
  if (parsed.kind === 'map') return ['keys', 'values', 'entries'];
  if (parsed.kind === 'frozen' && ['list', 'set', 'map'].includes(parsed.inner.kind))
    return ['full'];
  return ['value'];
}

/** Columns an index can be on: not counters, not the only partition-key column. */
export function indexableColumns(table: CqlTableInfo) {
  const partition = table.columns.filter((c) => c.kind === 'partition_key');
  return table.columns.filter(
    (c) => c.type !== 'counter' && !(c.kind === 'partition_key' && partition.length === 1),
  );
}

/** `SimpleStrategy · RF 1` or `NetworkTopologyStrategy · dc1: 3, dc2: 2`. */
export function replicationLabel(k: ManagedKeyspace): string {
  const { strategy, replicationFactor, dataCenters } = k.replication;
  if (strategy === 'SimpleStrategy') return `SimpleStrategy · RF ${replicationFactor ?? '?'}`;
  const dcs = Object.entries(dataCenters).map(([dc, rf]) => `${dc}: ${rf}`);
  return dcs.length ? `${strategy} · ${dcs.join(', ')}` : strategy;
}

/** `Partition key 1`, `Clustering 1 · DESC`, `Static` or nothing. */
export function keyRole(
  column: CqlColumnInfo,
): { label: string; tone: 'accent' | 'warning' | 'neutral' } | null {
  if (column.kind === 'partition_key')
    return { label: `Partition key ${column.position + 1}`, tone: 'accent' };
  if (column.kind === 'clustering')
    return {
      label: `Clustering ${column.position + 1} · ${column.order ?? 'ASC'}`,
      tone: 'warning',
    };
  if (column.kind === 'static') return { label: 'Static', tone: 'neutral' };
  return null;
}
