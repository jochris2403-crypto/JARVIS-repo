import type { RedisCreateType, RedisEdit } from '@jarvis/shared';

export interface NewKeyType {
  value: RedisCreateType;
  label: string;
  description: string;
}

/** The types offered for a new key, in the order the dropdown lists them. */
export const NEW_KEY_TYPES: readonly NewKeyType[] = [
  { value: 'string', label: 'String', description: 'Text or a number (SET)' },
  { value: 'hash', label: 'Hash', description: 'Fields with values, like an object (HSET)' },
  { value: 'list', label: 'List', description: 'Items in order, duplicates allowed (RPUSH)' },
  { value: 'set', label: 'Set', description: 'Unique items, unordered (SADD)' },
  { value: 'zset', label: 'Sorted set', description: 'Unique members ranked by score (ZADD)' },
  { value: 'stream', label: 'Stream', description: 'An append-only log; the first entry (XADD)' },
  { value: 'json', label: 'JSON', description: 'A JSON document (JSON.SET, needs RedisJSON)' },
  { value: 'geo', label: 'Geo', description: 'Places by longitude and latitude (GEOADD)' },
  {
    value: 'hyperloglog',
    label: 'HyperLogLog',
    description: 'Counts unique items approximately (PFADD)',
  },
];

/** One editable row: a hash or stream field, a list/set item, a zset member or a geo place. */
export interface DraftRow {
  id: number;
  /** Field, item or member. */
  name: string;
  /** Hash/stream value, zset score or geo longitude. */
  value: string;
  /** Geo latitude. */
  extra: string;
}

export interface NewKeyDraft {
  key: string;
  type: RedisCreateType;
  /** String value or JSON document. */
  text: string;
  rows: DraftRow[];
  ttl: string;
}

export type DraftErrors = Partial<Record<'key' | 'text' | 'rows' | 'ttl', string>> & {
  /** Problems of single rows, by row id. */
  row?: Record<number, string>;
};

/** Which editor a type uses. */
export function editorFor(
  type: RedisCreateType,
): 'text' | 'json' | 'fields' | 'items' | 'scored' | 'geo' {
  switch (type) {
    case 'string':
      return 'text';
    case 'json':
      return 'json';
    case 'hash':
    case 'stream':
      return 'fields';
    case 'zset':
      return 'scored';
    case 'geo':
      return 'geo';
    default:
      return 'items';
  }
}

const isNumber = (v: string) => v.trim() !== '' && Number.isFinite(Number(v));

/**
 * The create request for a draft, or what is wrong with it. Rows left completely empty
 * are ignored, so the blank row the editor keeps at the end never counts.
 */
export function buildCreateEdit(
  draft: NewKeyDraft,
  db: number,
): { edit: Extract<RedisEdit, { op: 'create' }> } | { errors: DraftErrors } {
  const errors: DraftErrors = {};
  const row: Record<number, string> = {};
  if (!draft.key) errors.key = 'Give the key a name';
  const ttl = draft.ttl.trim();
  if (ttl && !(/^\d+$/.test(ttl) && Number(ttl) >= 1))
    errors.ttl = 'Enter whole seconds (1 or more)';

  const editor = editorFor(draft.type);
  const rows = draft.rows.filter(
    (r) => r.name !== '' || r.value.trim() !== '' || r.extra.trim() !== '',
  );
  const base = {
    op: 'create' as const,
    db,
    key: draft.key,
    type: draft.type,
    value: '',
    ...(ttl && !errors.ttl ? { ttl: Number(ttl) } : {}),
  };
  let extra: Partial<Extract<RedisEdit, { op: 'create' }>> = {};

  if (editor === 'text') {
    extra = { value: draft.text };
  } else if (editor === 'json') {
    if (!draft.text.trim()) errors.text = 'Enter a JSON document, e.g. {"name": "Tony"}';
    else {
      try {
        JSON.parse(draft.text);
      } catch (e) {
        errors.text = `Not valid JSON: ${(e as Error).message}`;
      }
    }
    extra = { value: draft.text };
  } else if (rows.length === 0) {
    errors.rows =
      editor === 'fields'
        ? 'Add at least one field'
        : editor === 'geo'
          ? 'Add at least one place'
          : editor === 'scored'
            ? 'Add at least one member'
            : 'Add at least one item';
  } else if (editor === 'fields') {
    const fields: Record<string, string> = {};
    for (const r of rows) {
      if (!r.name) row[r.id] = 'Give the field a name';
      else if (r.name in fields) row[r.id] = `"${r.name}" is already a field`;
      else fields[r.name] = r.value;
    }
    extra = { fields };
  } else if (editor === 'items') {
    extra = { items: rows.map((r) => r.name) };
  } else if (editor === 'scored') {
    const seen = new Set<string>();
    for (const r of rows) {
      if (seen.has(r.name)) row[r.id] = `"${r.name}" is already a member`;
      else if (!isNumber(r.value)) row[r.id] = 'Enter a number as the score';
      seen.add(r.name);
    }
    extra = { members: rows.map((r) => ({ member: r.name, score: Number(r.value) })) };
  } else {
    for (const r of rows) {
      const lon = Number(r.value);
      const lat = Number(r.extra);
      if (!r.name) row[r.id] = 'Name the place';
      else if (!isNumber(r.value) || lon < -180 || lon > 180)
        row[r.id] = 'Longitude is a number from -180 to 180';
      else if (!isNumber(r.extra) || lat < -85.05112878 || lat > 85.05112878)
        row[r.id] = 'Latitude is a number from -85.05 to 85.05';
    }
    extra = {
      points: rows.map((r) => ({
        member: r.name,
        longitude: Number(r.value),
        latitude: Number(r.extra),
      })),
    };
  }

  if (Object.keys(row).length > 0) errors.row = row;
  if (Object.keys(errors).length > 0) return { errors };
  return { edit: { ...base, ...extra } };
}
