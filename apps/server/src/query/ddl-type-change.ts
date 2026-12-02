import { formatDataType, mysqlTypeSpec, type DataType } from '@jarvis/shared';

/** What a type change does to the values already stored, in plain words. */
export interface TypeChangeEffect {
  /** Existing values may be cut off, rounded, converted or rejected. */
  lossy: boolean;
  message: string;
}

const INTEGER_BYTES: Record<string, number> = {
  TINYINT: 1,
  SMALLINT: 2,
  MEDIUMINT: 3,
  INT: 4,
  BIGINT: 8,
};
const TEXT_RANK: Record<string, number> = { TINYTEXT: 1, TEXT: 2, MEDIUMTEXT: 3, LONGTEXT: 4 };
const BLOB_RANK: Record<string, number> = { TINYBLOB: 1, BLOB: 2, MEDIUMBLOB: 3, LONGBLOB: 4 };
/** Rough byte capacity of the LOB sizes, to compare them with VARCHAR/VARBINARY lengths. */
const LOB_CAPACITY = [0, 255, 65_535, 16_777_215, 4_294_967_295];

type Family =
  | 'integer'
  | 'decimal'
  | 'float'
  | 'bit'
  | 'text'
  | 'enum'
  | 'binary'
  | 'temporal'
  | 'json'
  | 'spatial';

function family(type: DataType): Family {
  const name = type.name;
  if (name in INTEGER_BYTES) return 'integer';
  if (name === 'DECIMAL') return 'decimal';
  if (name === 'FLOAT' || name === 'DOUBLE') return 'float';
  if (name === 'BIT') return 'bit';
  if (name === 'ENUM' || name === 'SET') return 'enum';
  if (name === 'JSON') return 'json';
  const spec = mysqlTypeSpec(name);
  if (spec?.group === 'Date and time') return 'temporal';
  if (spec?.group === 'Spatial') return 'spatial';
  if (spec?.group === 'Binary') return 'binary';
  return 'text';
}

/** Maximum length in characters (text) or bytes (binary) a string type can hold. */
function capacity(type: DataType): number {
  if (type.name in TEXT_RANK) return LOB_CAPACITY[TEXT_RANK[type.name]!]!;
  if (type.name in BLOB_RANK) return LOB_CAPACITY[BLOB_RANK[type.name]!]!;
  if (type.name === 'CHAR' || type.name === 'BINARY') return type.length ?? 1;
  return type.length ?? 0;
}

function integerRange(type: DataType): [bigint, bigint] {
  const bits = BigInt(INTEGER_BYTES[type.name]! * 8);
  return type.unsigned ? [0n, 2n ** bits - 1n] : [-(2n ** (bits - 1n)), 2n ** (bits - 1n) - 1n];
}

/** DECIMAL(M,D) defaults to (10,0). */
function decimalShape(type: DataType): { whole: number; scale: number } {
  const precision = type.length ?? 10;
  const scale = type.scale ?? 0;
  return { whole: precision - scale, scale };
}

/**
 * Describes converting a column from one type to another, or null when the types
 * are the same. Errs on the side of warning: MySQL's conversions have many cases.
 */
export function describeTypeChange(from: DataType, to: DataType): TypeChangeEffect | null {
  const a = formatDataType(from);
  const b = formatDataType(to);
  if (a === b) return null;
  const fa = family(from);
  const fb = family(to);
  const lossy = (message: string): TypeChangeEffect => ({ lossy: true, message });
  const fine = (message: string): TypeChangeEffect => ({ lossy: false, message });

  if (fa !== fb) {
    return lossy(
      `Converts every value from ${a} to ${b}. Values that do not convert cleanly are changed (to 0, an empty string or a truncated value) or make the change fail, depending on the server's SQL mode.`,
    );
  }
  switch (fa) {
    case 'integer': {
      const [minA, maxA] = integerRange(from);
      const [minB, maxB] = integerRange(to);
      if (minB > minA || maxB < maxA) {
        return lossy(
          `${b} holds ${minB} to ${maxB}, a smaller range than ${a}. Values outside it make the change fail in strict mode, or are clamped to the nearest limit otherwise.`,
        );
      }
      return fine(`Widens the column from ${a} to ${b}; existing values are kept.`);
    }
    case 'decimal': {
      const sa = decimalShape(from);
      const sb = decimalShape(to);
      if (sb.whole < sa.whole || sb.scale < sa.scale || (to.unsigned && !from.unsigned)) {
        return lossy(
          `${b} holds fewer digits${to.unsigned && !from.unsigned ? ' and no negative numbers' : ''} than ${a}: values are rounded, or ones that no longer fit make the change fail (strict mode) or are clamped.`,
        );
      }
      return fine(`Widens the column from ${a} to ${b}; existing values are kept.`);
    }
    case 'float':
      if (from.name === 'DOUBLE' && to.name === 'FLOAT') {
        return lossy(
          `FLOAT is less precise than DOUBLE: values are rounded to about 7 significant digits.`,
        );
      }
      return lossy(`Changes the column from ${a} to ${b}; values may be rounded.`);
    case 'bit':
      if ((to.length ?? 1) < (from.length ?? 1)) {
        return lossy(
          `${b} holds fewer bits than ${a}: larger values fail (strict mode) or are clamped.`,
        );
      }
      return fine(`Widens the column from ${a} to ${b}.`);
    case 'temporal':
      if (from.name !== to.name) {
        return lossy(
          `Converts values from ${from.name} to ${to.name}; parts that ${to.name} cannot store (the date, the time, or dates outside its range) are lost or make the change fail.`,
        );
      }
      if ((to.length ?? 0) < (from.length ?? 0)) {
        return lossy(`Keeps fewer fractional-second digits: existing values are rounded.`);
      }
      return fine(`Keeps more fractional-second digits; existing values are unchanged.`);
    case 'enum': {
      if (from.name !== to.name) {
        return lossy(
          `Converts ${from.name} to ${to.name}; values that are not valid members are rejected or emptied.`,
        );
      }
      const kept = new Set(to.values.map((v) => v.toLowerCase().trimEnd()));
      const removed = from.values.filter((v) => !kept.has(v.toLowerCase().trimEnd()));
      if (removed.length > 0) {
        return lossy(
          `Removes ${removed.map((v) => `'${v}'`).join(', ')} from the allowed values. Rows holding ${removed.length === 1 ? 'it' : 'them'} make the change fail in strict mode, or are set to an empty value otherwise.`,
        );
      }
      const appended = from.values.every((v, i) => to.values[i] === v);
      return fine(
        appended
          ? 'Adds new allowed values at the end; existing values are kept.'
          : 'Changes the order of the allowed values; existing values are kept but sort differently.',
      );
    }
    case 'text':
    case 'binary': {
      const before = capacity(from);
      const after = capacity(to);
      const unit = fa === 'text' ? 'characters' : 'bytes';
      if (after < before) {
        return lossy(
          `${b} holds at most ${after.toLocaleString('en-US')} ${unit}, less than ${a}. Longer values make the change fail in strict mode, or are cut off otherwise.`,
        );
      }
      if (from.name === 'CHAR' || to.name === 'CHAR') {
        return fine(
          `Changes the column from ${a} to ${b}; trailing spaces of CHAR values are not kept.`,
        );
      }
      return fine(`Widens the column from ${a} to ${b}; existing values are kept.`);
    }
    default:
      return lossy(
        `Changes the column from ${a} to ${b}; values that do not fit the new type make the change fail.`,
      );
  }
}
