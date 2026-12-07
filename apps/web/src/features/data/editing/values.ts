import type { Cell, ColumnInfo, RowKey, WriteValue } from '@jarvis/shared';
import { columnCategory } from '../spec';

/*
 * Column metadata → form fields, and typed text → values to write. Everything a user
 * types is checked here first, mirroring what MySQL would accept, so the preview only
 * ever shows statements that can run. Numbers that JavaScript cannot hold exactly
 * (DECIMAL, BIGINT) stay text from start to finish.
 */

export type FieldKind =
  | 'text'
  | 'longtext'
  | 'integer'
  | 'decimal'
  | 'float'
  | 'boolean'
  | 'date'
  | 'datetime'
  | 'time'
  | 'year'
  | 'enum'
  | 'set'
  | 'json'
  | 'binary'
  | 'bit'
  | 'readonly';

export interface FieldSpec {
  kind: FieldKind;
  /** ENUM / SET members. */
  options: string[];
  /** Why a `readonly` field cannot be written. */
  readonlyReason?: string;
  /** Short hint of the expected format. */
  placeholder?: string;
}

/**
 * How a field is set: a typed value, NULL, the column default, or (for edits of large
 * binary values the grid only previews) left as it is.
 */
export type DraftMode = 'value' | 'null' | 'default' | 'keep';

export interface Draft {
  mode: DraftMode;
  /** The typed value; SET members comma-separated; booleans "1"/"0". */
  text: string;
}

const INTEGER_RANGES: Record<string, [bigint, bigint]> = {
  tinyint: [-128n, 127n],
  smallint: [-32_768n, 32_767n],
  mediumint: [-8_388_608n, 8_388_607n],
  int: [-2_147_483_648n, 2_147_483_647n],
  integer: [-2_147_483_648n, 2_147_483_647n],
  bigint: [-9_223_372_036_854_775_808n, 9_223_372_036_854_775_807n],
};
const LONG_TEXT = new Set(['tinytext', 'text', 'mediumtext', 'longtext']);

/** `enum('a','it''s')` → ["a", "it's"]. */
export function parseMembers(columnType: string): string[] {
  const body = /^(?:enum|set)\((.*)\)$/is.exec(columnType.trim())?.[1] ?? '';
  return [...body.matchAll(/'((?:[^']|'')*)'/g)].map((m) => m[1]!.replaceAll("''", "'"));
}

/*
 * PostgreSQL columns are told apart by spellings only its introspection produces
 * (format_type names such as `timestamp with time zone`, `GENERATED ALWAYS AS (…) STORED`
 * in extra, a length on bit(n)), so MySQL's columns are read exactly as before.
 */
const PG_ZONE_SPELLING = /\bwith(?:out)? time zone\b/i;
/** PostgreSQL timestamp/time types, whose precision defaults to 6 and which take a zone. */
const isPgTemporal = (column: ColumnInfo) =>
  PG_ZONE_SPELLING.test(column.columnType) ||
  ['timestamptz', 'timetz'].includes(column.dataType.toLowerCase());
/** timestamptz / timetz: values carry a UTC offset, e.g. `+05:30`. */
const isZoned = (column: ColumnInfo) =>
  /\bwith time zone\b/i.test(column.columnType) ||
  ['timestamptz', 'timetz'].includes(column.dataType.toLowerCase());
const isPgGenerated = (column: ColumnInfo) => /GENERATED ALWAYS AS \(/.test(column.extra);
const isAlwaysIdentity = (column: ColumnInfo) => /GENERATED ALWAYS AS IDENTITY/.test(column.extra);
/** PostgreSQL arrays: typed as an array literal, e.g. `{a,"b c"}`. */
const isArray = (column: ColumnInfo) => column.dataType.endsWith('[]');
/** PostgreSQL bit(n) has a length; MySQL's BIT(n) has none (it is a number). */
const isPgBit = (column: ColumnInfo) =>
  column.dataType.toLowerCase() === 'bit' && column.charMaxLength !== null;
const UUID = /^\{?[0-9a-f]{8}-?(?:[0-9a-f]{4}-?){3}[0-9a-f]{12}\}?$/i;

const isUnsigned = (column: ColumnInfo) => /\bunsigned\b/i.test(column.columnType);
const bitWidth = (column: ColumnInfo) => Number(/^bit\((\d+)\)/i.exec(column.columnType)?.[1] ?? 1);

export function fieldSpec(column: ColumnInfo): FieldSpec {
  const type = column.dataType.toLowerCase();
  const spec = (kind: FieldKind, placeholder?: string): FieldSpec => ({
    kind,
    options: [],
    placeholder,
  });
  if (column.generated) {
    return {
      ...spec('readonly'),
      readonlyReason: isPgGenerated(column)
        ? 'Generated column: PostgreSQL computes it.'
        : 'Generated column: MySQL computes it.',
    };
  }
  if (isAlwaysIdentity(column)) {
    return {
      ...spec('readonly'),
      readonlyReason: 'Identity column (GENERATED ALWAYS): PostgreSQL assigns it.',
    };
  }
  if (isArray(column)) return spec('text', '{a,b,c}');
  if (isPgBit(column)) return spec('text', 'bits, e.g. 0101');
  switch (type) {
    case 'boolean':
      return spec('boolean');
    case 'uuid':
      return spec('text', '00000000-0000-0000-0000-000000000000');
    case 'interval':
      return spec('text', 'e.g. 1 day 02:00:00');
    case 'money':
      return spec('text', 'e.g. 12.50');
    case 'timestamptz':
      return spec('datetime', 'YYYY-MM-DD hh:mm:ss+00');
    case 'timetz':
      return spec('time', 'hh:mm:ss+00');
  }
  switch (columnCategory(column)) {
    case 'spatial':
      return { ...spec('readonly'), readonlyReason: 'Spatial values cannot be edited here.' };
    case 'binary':
      return spec('binary', 'hex, e.g. 0x00ff');
    case 'json':
      return spec('json', '{"key": "value"}');
    case 'bit':
      return spec('bit', `0 – ${(2n ** BigInt(bitWidth(column)) - 1n).toString()}`);
    case 'temporal':
      if (type === 'date') return spec('date', 'YYYY-MM-DD');
      if (type === 'time') return spec('time', 'hh:mm:ss');
      if (type === 'year') return spec('year', 'YYYY');
      return spec('datetime', 'YYYY-MM-DD hh:mm:ss');
    case 'numeric':
      if (type === 'tinyint' && /^tinyint\(1\)/i.test(column.columnType)) return spec('boolean');
      if (type in INTEGER_RANGES) return spec('integer');
      if (type === 'decimal' || type === 'numeric') return spec('decimal');
      return spec('float');
    default:
      if (type === 'enum') return { ...spec('enum'), options: parseMembers(column.columnType) };
      if (type === 'set') return { ...spec('set'), options: parseMembers(column.columnType) };
      return spec(LONG_TEXT.has(type) ? 'longtext' : 'text');
  }
}

/** A NOT NULL column without a default needs a value on insert. */
export function isRequired(column: ColumnInfo): boolean {
  return (
    !column.nullable && column.defaultValue === null && !column.autoIncrement && !column.generated
  );
}

/** Whether "use the default" makes sense for the column. */
export function hasDefault(column: ColumnInfo): boolean {
  return column.defaultValue !== null || column.autoIncrement || column.nullable;
}

/** Hex digits of a complete binary value, or null when the grid holds only a preview. */
function completeHex(cell: Cell): string | null {
  if (cell === null || typeof cell !== 'object') return null;
  return cell.bytes * 2 === cell.binary.length ? cell.binary : null;
}

/** The form text for a stored value. */
export function draftFromCell(column: ColumnInfo, cell: Cell | undefined): Draft {
  if (cell === undefined) return { mode: 'keep', text: '' };
  if (cell === null) return { mode: 'null', text: '' };
  const kind = fieldSpec(column).kind;
  if (typeof cell === 'object') {
    const hex = completeHex(cell);
    if (hex === null) return { mode: 'keep', text: '' };
    if (kind === 'bit') return { mode: 'value', text: hex ? BigInt(`0x${hex}`).toString() : '0' };
    return { mode: 'value', text: `0x${hex}` };
  }
  if (typeof cell === 'boolean') return { mode: 'value', text: cell ? '1' : '0' };
  return { mode: 'value', text: String(cell) };
}

/** Where a new row's field starts: auto-increment and defaults left to MySQL. */
export function draftForInsert(column: ColumnInfo): Draft {
  if (column.autoIncrement || column.generated || column.defaultValue !== null) {
    return { mode: 'default', text: '' };
  }
  if (column.nullable) return { mode: 'null', text: '' };
  const kind = fieldSpec(column).kind;
  return { mode: 'value', text: kind === 'boolean' ? '0' : '' };
}

/** The draft for a value that is pending (not yet applied). */
export function draftFromWrite(column: ColumnInfo, value: WriteValue): Draft {
  if (value === null) return { mode: 'null', text: '' };
  if (typeof value === 'object') {
    if ('default' in value) return { mode: 'default', text: '' };
    if (fieldSpec(column).kind === 'bit') {
      return { mode: 'value', text: value.hex ? BigInt(`0x${value.hex}`).toString() : '0' };
    }
    return { mode: 'value', text: `0x${value.hex}` };
  }
  if (typeof value === 'boolean') return { mode: 'value', text: value ? '1' : '0' };
  return { mode: 'value', text: String(value) };
}

export const sameDraft = (a: Draft, b: Draft) =>
  a.mode === b.mode && (a.mode !== 'value' || a.text === b.text);

export type Checked = { value: WriteValue } | { error: string };

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATETIME = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,6}))?)?$/;
const TIME = /^(-)?(\d{1,3}):(\d{2})(?::(\d{2})(?:\.(\d{1,6}))?)?$/;

function validDate(y: string, m: string, d: string): boolean {
  const month = Number(m);
  const day = Number(d);
  if (month < 1 || month > 12 || day < 1) return false;
  const days = new Date(Date.UTC(Number(y), month, 0)).getUTCDate();
  return day <= days;
}

/**
 * Fractional-second digits a temporal column keeps, e.g. 3 for DATETIME(3). PostgreSQL
 * keeps 6 unless the type says otherwise.
 */
const fsp = (column: ColumnInfo) =>
  Number(/\((\d)\)/.exec(column.columnType)?.[1] ?? (isPgTemporal(column) ? 6 : 0));
/** A trailing UTC offset of a timestamptz / timetz value. */
const ZONE = /\s*(?:Z|[+-]\d{2}(?::?\d{2}){0,2})$/i;

/** Checks typed text against the column and turns it into the value to write. */
export function checkDraft(column: ColumnInfo, draft: Draft): Checked {
  if (draft.mode === 'null') {
    return column.nullable ? { value: null } : { error: 'Cannot be NULL.' };
  }
  if (draft.mode === 'default') return { value: { default: true } };
  if (draft.mode === 'keep') return { error: 'Unchanged.' };
  const spec = fieldSpec(column);
  const raw = draft.text;
  const text = raw.trim();
  // PostgreSQL's boolean is true/false; MySQL's TINYINT(1) below is a number.
  if (spec.kind === 'boolean' && column.dataType.toLowerCase() === 'boolean') {
    if (text !== '1' && text !== '0') return { error: 'Choose true or false.' };
    return { value: text === '1' };
  }
  switch (spec.kind) {
    case 'readonly':
      return { error: spec.readonlyReason ?? 'Read-only.' };
    case 'text':
    case 'longtext': {
      if (column.dataType.toLowerCase() === 'uuid' && !UUID.test(text)) {
        return { error: 'Enter a UUID, e.g. 123e4567-e89b-12d3-a456-426614174000.' };
      }
      if (isPgBit(column) && !/^[01]*$/.test(text)) return { error: 'Use only 0 and 1.' };
      // An array's declared length is its elements', not the literal's.
      const max = isArray(column) ? null : column.charMaxLength;
      const length = [...raw].length;
      if (max !== null && length > max) {
        return {
          error: `At most ${max.toLocaleString()} characters (this is ${length.toLocaleString()}).`,
        };
      }
      return { value: raw };
    }
    case 'boolean':
    case 'integer': {
      if (!/^[-+]?\d+$/.test(text))
        return { error: text ? 'Enter a whole number.' : 'Enter a number.' };
      const n = BigInt(text);
      const range = INTEGER_RANGES[column.dataType.toLowerCase()] ?? INTEGER_RANGES.bigint!;
      const [min, max] = isUnsigned(column) ? [0n, range[1] * 2n + 1n] : range;
      if (n < min || n > max) return { error: `Must be between ${min} and ${max}.` };
      // Beyond 2^53 a JavaScript number would round: send the digits.
      return { value: Number.isSafeInteger(Number(n)) ? Number(n) : n.toString() };
    }
    case 'decimal': {
      const match = /^([-+])?(\d*)(?:\.(\d*))?$/.exec(text);
      if (!text || !match || (match[2] === '' && !match[3]))
        return { error: 'Enter a number, e.g. 12.50.' };
      // From the metadata, else from the declared type, e.g. decimal(10,2).
      const declared = /\((\d+)(?:,\s*(\d+))?\)/.exec(column.columnType);
      // PostgreSQL's numeric without (p, s) takes any number of digits.
      if (!declared && column.numericPrecision === null) return { value: text };
      const precision = column.numericPrecision ?? Number(declared?.[1] ?? 10);
      const scale = column.numericScale ?? Number(declared?.[2] ?? 0);
      const whole = match[2]!.replace(/^0+(?=\d)/, '');
      const fraction = match[3] ?? '';
      if (whole.length > precision - scale) {
        return { error: `At most ${precision - scale} digits before the decimal point.` };
      }
      if (fraction.length > scale) {
        return { error: scale === 0 ? 'No decimals allowed.' : `At most ${scale} decimal places.` };
      }
      if (isUnsigned(column) && match[1] === '-' && /[1-9]/.test(whole + fraction)) {
        return { error: 'Must not be negative.' };
      }
      return { value: text };
    }
    case 'float': {
      if (
        ['real', 'double precision'].includes(column.dataType.toLowerCase()) &&
        /^[-+]?(?:infinity|nan)$/i.test(text)
      ) {
        return { value: text };
      }
      if (
        !text ||
        !Number.isFinite(Number(text)) ||
        !/^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(text)
      ) {
        return { error: 'Enter a number.' };
      }
      return { value: text };
    }
    case 'date': {
      const m = DATE.exec(text);
      if (!m || !validDate(m[1]!, m[2]!, m[3]!))
        return { error: 'Use YYYY-MM-DD, e.g. 2026-01-31.' };
      return { value: text };
    }
    case 'datetime': {
      if (isPgTemporal(column) && /^[-+]?infinity$/i.test(text)) return { value: text };
      const zone = isZoned(column) ? (ZONE.exec(text)?.[0] ?? '') : '';
      const m = DATETIME.exec(text.slice(0, text.length - zone.length));
      if (!m || !validDate(m[1]!, m[2]!, m[3]!)) {
        return { error: 'Use YYYY-MM-DD hh:mm:ss, e.g. 2026-01-31 09:30:00.' };
      }
      if (Number(m[4]) > 23 || Number(m[5]) > 59 || Number(m[6] ?? 0) > 59) {
        return { error: 'Not a valid time of day.' };
      }
      if ((m[7]?.length ?? 0) > fsp(column)) {
        return {
          error: fsp(column)
            ? `At most ${fsp(column)} fractional digits.`
            : 'This column stores whole seconds.',
        };
      }
      if (
        column.dataType.toLowerCase() === 'timestamp' &&
        !isPgTemporal(column) &&
        (Number(m[1]) < 1970 || Number(m[1]) > 2038)
      ) {
        return { error: 'TIMESTAMP values are between 1970 and 2038.' };
      }
      return { value: text.replace('T', ' ') };
    }
    case 'time': {
      const zone = isZoned(column) ? (ZONE.exec(text)?.[0] ?? '') : '';
      const m = TIME.exec(text.slice(0, text.length - zone.length));
      if (!m || Number(m[3]) > 59 || Number(m[4] ?? 0) > 59)
        return { error: 'Use hh:mm:ss, e.g. 09:30:00.' };
      if (isPgTemporal(column)) {
        if (m[1] || Number(m[2]) > 24) return { error: 'TIME is between 00:00:00 and 24:00:00.' };
      } else if (Number(m[2]) > 838) return { error: 'TIME is between -838:59:59 and 838:59:59.' };
      if ((m[5]?.length ?? 0) > fsp(column)) {
        return {
          error: fsp(column)
            ? `At most ${fsp(column)} fractional digits.`
            : 'This column stores whole seconds.',
        };
      }
      return { value: text };
    }
    case 'year': {
      if (!/^\d{4}$/.test(text)) return { error: 'Enter a four-digit year.' };
      const year = Number(text);
      if (year !== 0 && (year < 1901 || year > 2155))
        return { error: 'YEAR is between 1901 and 2155.' };
      return { value: text };
    }
    case 'enum':
      if (!spec.options.includes(raw)) return { error: 'Choose one of the listed values.' };
      return { value: raw };
    case 'set': {
      const members = raw === '' ? [] : raw.split(',');
      const unknown = members.find((m) => !spec.options.includes(m));
      if (unknown !== undefined) return { error: `"${unknown}" is not a member of this SET.` };
      return { value: members.join(',') };
    }
    case 'json':
      try {
        JSON.parse(raw);
      } catch {
        return { error: 'Not valid JSON.' };
      }
      // Sent as typed: re-serialising would round large numbers inside it.
      return { value: raw };
    case 'binary': {
      const hex = text.replace(/^0x/i, '').replace(/\s+/g, '');
      if (!/^(?:[0-9a-f]{2})*$/i.test(hex))
        return { error: 'Use pairs of hex digits, e.g. 0x00ff.' };
      const max = column.charMaxLength;
      if (max !== null && hex.length / 2 > max)
        return { error: `At most ${max.toLocaleString()} bytes.` };
      return { value: { hex: hex.toLowerCase() } };
    }
    case 'bit': {
      if (!/^\d+$/.test(text)) return { error: 'Enter a whole number, 0 or more.' };
      const n = BigInt(text);
      const width = bitWidth(column);
      if (n >= 2n ** BigInt(width))
        return { error: `BIT(${width}) holds 0 to ${2n ** BigInt(width) - 1n}.` };
      // A number would be stored as its text digits; binary is stored as the bits.
      const hex = n.toString(16).padStart(Math.ceil(width / 8) * 2, '0');
      return { value: { hex } };
    }
  }
}

/** Columns a user may type into in the grid itself (others use the form). */
export function editableInline(column: ColumnInfo, identity: readonly string[]): boolean {
  if (identity.includes(column.name)) return false;
  const kind = fieldSpec(column).kind;
  return kind !== 'readonly' && kind !== 'binary' && kind !== 'bit' && kind !== 'set';
}

/** A grid key (Cells) as the key values the server matches on, or null when unusable. */
export function toRowKey(key: Record<string, Cell> | null | undefined): RowKey | null {
  if (!key) return null;
  const out: RowKey = {};
  for (const [name, value] of Object.entries(key)) {
    if (value === null || typeof value === 'object') return null;
    out[name] = value;
  }
  return out;
}

/** How a pending value is shown in the grid. */
export function writeAsCell(value: WriteValue): Cell | { default: true } {
  if (value === null || typeof value !== 'object') return value;
  if ('default' in value) return value;
  return { binary: value.hex.slice(0, 48), bytes: value.hex.length / 2 };
}
