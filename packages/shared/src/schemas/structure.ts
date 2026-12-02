import { z } from 'zod';
import type { ColumnInfo } from './database-schema.js';

/*
 * Structural changes (PROMPT.md §11). The client never sends SQL: it describes a
 * change as data, the server validates every part of it against this contract and
 * the introspected schema, and generates the DDL itself.
 */

// ---------------------------------------------------------------------------
// Data types
// ---------------------------------------------------------------------------

/** How a type is parameterised in its parentheses. */
export type TypeParam =
  /** No parameters. */
  | 'none'
  /** `(M)`: a length, display width or bit count. */
  | 'length'
  /** `(M,D)`: precision and scale. */
  | 'precision'
  /** `(fsp)`: fractional seconds, 0–6. */
  | 'fsp'
  /** `('a','b',…)`: the permitted values of ENUM and SET. */
  | 'values';

export interface MysqlTypeSpec {
  name: string;
  group: 'Numeric' | 'Date and time' | 'String' | 'Binary' | 'Other' | 'Spatial';
  param: TypeParam;
  /** For `length`: whether MySQL requires it (VARCHAR, VARBINARY). */
  lengthRequired?: boolean;
  minLength?: number;
  maxLength?: number;
  maxScale?: number;
  /** Accepts UNSIGNED / ZEROFILL. */
  numeric?: boolean;
  integer?: boolean;
  /** Character data: accepts CHARACTER SET and COLLATE. */
  text?: boolean;
  /** MySQL refuses a literal DEFAULT (BLOB, TEXT, JSON, spatial). */
  noLiteralDefault?: boolean;
  /** Can hold the current time (DEFAULT / ON UPDATE CURRENT_TIMESTAMP). */
  temporal?: boolean;
  /** Can be part of a FULLTEXT index. */
  fulltext?: boolean;
  /** Index parts may use a prefix length. */
  prefixable?: boolean;
}

const INTEGER = (name: string): MysqlTypeSpec => ({
  name,
  group: 'Numeric',
  param: 'length',
  minLength: 1,
  maxLength: 255,
  numeric: true,
  integer: true,
});
const LOB = (name: string, text: boolean): MysqlTypeSpec => ({
  name,
  group: text ? 'String' : 'Binary',
  param: 'none',
  text,
  noLiteralDefault: true,
  fulltext: text,
  prefixable: true,
});
const SPATIAL = (name: string): MysqlTypeSpec => ({
  name,
  group: 'Spatial',
  param: 'none',
  noLiteralDefault: true,
});

/** Every data type JARVIS can write. Anything else is refused. */
export const MYSQL_TYPES: readonly MysqlTypeSpec[] = [
  INTEGER('TINYINT'),
  INTEGER('SMALLINT'),
  INTEGER('MEDIUMINT'),
  INTEGER('INT'),
  INTEGER('BIGINT'),
  {
    name: 'DECIMAL',
    group: 'Numeric',
    param: 'precision',
    minLength: 1,
    maxLength: 65,
    maxScale: 30,
    numeric: true,
  },
  {
    name: 'FLOAT',
    group: 'Numeric',
    param: 'precision',
    minLength: 1,
    maxLength: 255,
    maxScale: 30,
    numeric: true,
  },
  {
    name: 'DOUBLE',
    group: 'Numeric',
    param: 'precision',
    minLength: 1,
    maxLength: 255,
    maxScale: 30,
    numeric: true,
  },
  { name: 'BIT', group: 'Numeric', param: 'length', minLength: 1, maxLength: 64 },
  { name: 'DATE', group: 'Date and time', param: 'none' },
  { name: 'TIME', group: 'Date and time', param: 'fsp', minLength: 0, maxLength: 6 },
  {
    name: 'DATETIME',
    group: 'Date and time',
    param: 'fsp',
    minLength: 0,
    maxLength: 6,
    temporal: true,
  },
  {
    name: 'TIMESTAMP',
    group: 'Date and time',
    param: 'fsp',
    minLength: 0,
    maxLength: 6,
    temporal: true,
  },
  { name: 'YEAR', group: 'Date and time', param: 'none' },
  {
    name: 'CHAR',
    group: 'String',
    param: 'length',
    minLength: 0,
    maxLength: 255,
    text: true,
    fulltext: true,
    prefixable: true,
  },
  {
    name: 'VARCHAR',
    group: 'String',
    param: 'length',
    lengthRequired: true,
    minLength: 0,
    maxLength: 65535,
    text: true,
    fulltext: true,
    prefixable: true,
  },
  LOB('TINYTEXT', true),
  LOB('TEXT', true),
  LOB('MEDIUMTEXT', true),
  LOB('LONGTEXT', true),
  { name: 'ENUM', group: 'String', param: 'values', text: true },
  { name: 'SET', group: 'String', param: 'values', text: true },
  {
    name: 'BINARY',
    group: 'Binary',
    param: 'length',
    minLength: 0,
    maxLength: 255,
    prefixable: true,
  },
  {
    name: 'VARBINARY',
    group: 'Binary',
    param: 'length',
    lengthRequired: true,
    minLength: 0,
    maxLength: 65535,
    prefixable: true,
  },
  LOB('TINYBLOB', false),
  LOB('BLOB', false),
  LOB('MEDIUMBLOB', false),
  LOB('LONGBLOB', false),
  { name: 'JSON', group: 'Other', param: 'none', noLiteralDefault: true },
  SPATIAL('GEOMETRY'),
  SPATIAL('POINT'),
  SPATIAL('LINESTRING'),
  SPATIAL('POLYGON'),
  SPATIAL('MULTIPOINT'),
  SPATIAL('MULTILINESTRING'),
  SPATIAL('MULTIPOLYGON'),
  SPATIAL('GEOMETRYCOLLECTION'),
];

export const MYSQL_TYPE_NAMES = MYSQL_TYPES.map((t) => t.name) as [string, ...string[]];
const TYPE_BY_NAME = new Map(MYSQL_TYPES.map((t) => [t.name, t]));

export function mysqlTypeSpec(name: string): MysqlTypeSpec | undefined {
  return TYPE_BY_NAME.get(name.toUpperCase());
}

/** Longest ENUM/SET member MySQL accepts, in characters. */
export const ENUM_VALUE_MAX_LENGTH = 255;

export const dataTypeSchema = z.object({
  name: z.enum(MYSQL_TYPE_NAMES),
  /** M (length, precision, display width, bit count) or fsp; null to leave it out. */
  length: z.number().int().min(0).max(65535).nullable().default(null),
  /** D, for DECIMAL/FLOAT/DOUBLE. */
  scale: z.number().int().min(0).max(30).nullable().default(null),
  unsigned: z.boolean().default(false),
  zerofill: z.boolean().default(false),
  /** ENUM/SET members, in order. Sent as plain strings; the server writes them as literals. */
  values: z.array(z.string().max(ENUM_VALUE_MAX_LENGTH)).max(1024).default([]),
});
export type DataType = z.infer<typeof dataTypeSchema>;
export type DataTypeInput = z.input<typeof dataTypeSchema>;

/** Why a type is not valid, in plain words, or null when it is. */
export function dataTypeIssue(type: DataType): string | null {
  const spec = mysqlTypeSpec(type.name);
  if (!spec) return `${type.name} is not a supported type.`;
  const { length, scale } = type;
  if (spec.param === 'none' && length !== null) return `${spec.name} takes no size.`;
  if (spec.param !== 'precision' && scale !== null) return `${spec.name} takes no scale.`;
  if (spec.param !== 'values' && type.values.length > 0)
    return `${spec.name} takes no list of values.`;
  if (!spec.numeric && (type.unsigned || type.zerofill))
    return `${spec.name} cannot be UNSIGNED or ZEROFILL.`;
  if (spec.param === 'length' && spec.lengthRequired && length === null)
    return `${spec.name} needs a length.`;
  if (
    (spec.param === 'length' || spec.param === 'fsp' || spec.param === 'precision') &&
    length !== null
  ) {
    if (length < (spec.minLength ?? 0) || length > (spec.maxLength ?? 65535))
      return `${spec.name} size must be between ${spec.minLength ?? 0} and ${spec.maxLength}.`;
  }
  if (spec.param === 'precision') {
    if (scale !== null && length === null)
      return `Give ${spec.name} a precision as well as a scale.`;
    if (spec.name !== 'DECIMAL' && length !== null && scale === null)
      return `${spec.name}(M) needs a scale as well: write it as M,D.`;
    if (scale !== null && length !== null && scale > length)
      return `The scale of ${spec.name} cannot be larger than its precision.`;
    if (scale !== null && scale > (spec.maxScale ?? 30))
      return `The scale of ${spec.name} can be at most ${spec.maxScale}.`;
  }
  if (spec.param === 'values') {
    if (type.values.length === 0) return `${spec.name} needs at least one value.`;
    if (spec.name === 'SET' && type.values.length > 64) return 'SET can have at most 64 values.';
    if (spec.name === 'SET' && type.values.some((v) => v.includes(',')))
      return 'SET values cannot contain commas.';
    const seen = new Set<string>();
    for (const value of type.values) {
      // MySQL compares members case-insensitively and ignores trailing spaces.
      const key = value.toLowerCase().trimEnd();
      if (seen.has(key)) return `"${value}" is listed twice.`;
      seen.add(key);
    }
  }
  return null;
}

/** How the type reads in SQL, e.g. `DECIMAL(10,2) UNSIGNED`. Values are shown quoted. */
export function formatDataType(type: DataType): string {
  const spec = mysqlTypeSpec(type.name);
  let text = type.name;
  if (spec?.param === 'values') {
    text += `(${type.values.map((v) => `'${v.replaceAll("'", "''")}'`).join(',')})`;
  } else if (type.length !== null) {
    text += type.scale !== null ? `(${type.length},${type.scale})` : `(${type.length})`;
  }
  if (type.unsigned) text += ' UNSIGNED';
  if (type.zerofill) text += ' ZEROFILL';
  return text;
}

/** Splits the inside of `enum('a','it''s')` into its members. */
function parseQuotedList(text: string): string[] | null {
  const values: string[] = [];
  let i = 0;
  while (i < text.length) {
    if (text[i] !== "'") return null;
    let value = '';
    i++;
    for (;;) {
      if (i >= text.length) return null;
      const ch = text[i]!;
      if (ch === "'" && text[i + 1] === "'") {
        value += "'";
        i += 2;
      } else if (ch === "'") {
        i++;
        break;
      } else if (ch === '\\' && i + 1 < text.length) {
        // Older servers report backslashes escaped.
        value += text[i + 1];
        i += 2;
      } else {
        value += ch;
        i++;
      }
    }
    values.push(value);
    if (i < text.length) {
      if (text[i] !== ',') return null;
      i++;
    }
  }
  return values;
}

const TYPE_ALIASES: Record<string, string> = {
  GEOMCOLLECTION: 'GEOMETRYCOLLECTION',
  INTEGER: 'INT',
  REAL: 'DOUBLE',
  NUMERIC: 'DECIMAL',
  BOOL: 'TINYINT',
  BOOLEAN: 'TINYINT',
};

/**
 * Reads a column type as MySQL reports it (`COLUMN_TYPE`, e.g. `int unsigned`,
 * `decimal(10,2)`, `enum('a','b')`) into the structured form. Null for types
 * JARVIS does not write.
 */
export function parseColumnType(columnType: string): DataType | null {
  const match = /^([a-z]+)\s*(?:\((.*)\))?((?:\s+(?:unsigned|signed|zerofill))*)\s*$/is.exec(
    columnType.trim(),
  );
  if (!match) return null;
  const rawName = match[1]!.toUpperCase();
  const name = TYPE_ALIASES[rawName] ?? rawName;
  const spec = mysqlTypeSpec(name);
  if (!spec) return null;
  const inside = match[2];
  const flags = (match[3] ?? '').toLowerCase();
  const type: DataType = {
    name: spec.name,
    length: null,
    scale: null,
    unsigned: /\bunsigned\b/.test(flags),
    zerofill: /\bzerofill\b/.test(flags),
    values: [],
  };
  if (inside !== undefined) {
    if (spec.param === 'values') {
      const values = parseQuotedList(inside.trim());
      if (!values) return null;
      type.values = values;
    } else {
      const numbers = /^\s*(\d+)\s*(?:,\s*(\d+)\s*)?$/.exec(inside);
      if (!numbers) return null;
      type.length = Number(numbers[1]);
      type.scale = numbers[2] === undefined ? null : Number(numbers[2]);
    }
  }
  if (rawName === 'BOOL' || rawName === 'BOOLEAN') type.length = 1;
  return dataTypeIssue(type) === null ? type : null;
}

// ---------------------------------------------------------------------------
// Columns
// ---------------------------------------------------------------------------

/**
 * A name for something new (table, column, index, constraint). MySQL allows any
 * character except NUL, up to 64 of them, but not a trailing space.
 */
export const newIdentifierSchema = z
  .string()
  .min(1, 'Enter a name')
  .max(64, 'Names can be at most 64 characters')
  .refine((s) => !s.includes('\0'), 'Names cannot contain NUL characters')
  .refine((s) => !s.endsWith(' '), 'Names cannot end with a space');

/** A name of something that exists; resolved against the introspected schema by the server. */
export const existingNameSchema = z.string().min(1).max(64);

/** Character set, collation and engine names are plain words in MySQL. */
export const mysqlWordSchema = z
  .string()
  .regex(/^[A-Za-z0-9_]{1,64}$/, 'Use letters, digits and underscores only');

/** Expressions JARVIS offers as column defaults. Anything else would be user-written SQL. */
export const DEFAULT_EXPRESSIONS = [
  'CURRENT_TIMESTAMP',
  'CURRENT_DATE',
  'CURRENT_TIME',
  'UUID',
] as const;
export type DefaultExpression = (typeof DEFAULT_EXPRESSIONS)[number];

export const columnDefaultSchema = z.discriminatedUnion('kind', [
  /** No DEFAULT clause (NULL for nullable columns, none otherwise). */
  z.object({ kind: z.literal('none') }),
  z.object({ kind: z.literal('null') }),
  /** A literal value; the server writes it as an escaped string (or a checked number / bit value). */
  z.object({ kind: z.literal('value'), value: z.string().max(65535) }),
  z.object({ kind: z.literal('expression'), expression: z.enum(DEFAULT_EXPRESSIONS) }),
]);
export type ColumnDefault = z.infer<typeof columnDefaultSchema>;

export const columnDefinitionSchema = z.object({
  name: newIdentifierSchema,
  type: dataTypeSchema,
  nullable: z.boolean(),
  default: columnDefaultSchema.default({ kind: 'none' }),
  onUpdateCurrentTimestamp: z.boolean().default(false),
  autoIncrement: z.boolean().default(false),
  invisible: z.boolean().default(false),
  comment: z.string().max(1024).default(''),
  /** Null: the table's default for a new column, the current one when modifying. */
  charset: mysqlWordSchema.nullable().default(null),
  collation: mysqlWordSchema.nullable().default(null),
});
export type ColumnDefinition = z.infer<typeof columnDefinitionSchema>;
export type ColumnDefinitionInput = z.input<typeof columnDefinitionSchema>;

export const columnPositionSchema = z.discriminatedUnion('kind', [
  /** At the end for a new column; unchanged for an existing one. */
  z.object({ kind: z.literal('default') }),
  z.object({ kind: z.literal('first') }),
  z.object({ kind: z.literal('after'), column: existingNameSchema }),
]);
export type ColumnPosition = z.infer<typeof columnPositionSchema>;

/**
 * The definition an existing column has, as the forms prefill it. `warnings` lists
 * what the structured form cannot carry over (an unknown default expression).
 */
export function columnDefinitionFromInfo(info: ColumnInfo): {
  definition: ColumnDefinition;
  warnings: string[];
} {
  const warnings: string[] = [];
  const type = parseColumnType(info.columnType);
  if (!type) warnings.push(`JARVIS cannot edit columns of type ${info.columnType}.`);
  const extra = info.extra.toLowerCase();
  const raw = info.defaultValue;
  let def: ColumnDefault = { kind: 'none' };
  if (raw !== null) {
    const upper = raw.trim().toUpperCase();
    const expressionDefault = /\bdefault_generated\b/.test(extra);
    if (/^CURRENT_TIMESTAMP(\(\d?\))?$/.test(upper) || upper === 'NOW()') {
      def = { kind: 'expression', expression: 'CURRENT_TIMESTAMP' };
    } else if (expressionDefault) {
      const bare = upper.replace(/^\((.*)\)$/, '$1');
      const known: Record<string, DefaultExpression> = {
        'CURDATE()': 'CURRENT_DATE',
        CURRENT_DATE: 'CURRENT_DATE',
        'CURTIME()': 'CURRENT_TIME',
        CURRENT_TIME: 'CURRENT_TIME',
        'UUID()': 'UUID',
      };
      const expression = known[bare];
      if (expression) def = { kind: 'expression', expression };
      else
        warnings.push(`The default expression ${raw} cannot be edited here; saving replaces it.`);
    } else if (info.dataType.toLowerCase() === 'bit' && /^b'[01]+'$/i.test(raw)) {
      def = { kind: 'value', value: raw.slice(2, -1) };
    } else {
      def = { kind: 'value', value: raw };
    }
  }
  return {
    definition: {
      name: info.name,
      type: type ?? {
        name: 'VARCHAR',
        length: 255,
        scale: null,
        unsigned: false,
        zerofill: false,
        values: [],
      },
      nullable: info.nullable,
      default: def,
      onUpdateCurrentTimestamp: /\bon update current_timestamp\b/.test(extra),
      autoIncrement: info.autoIncrement,
      invisible: /\binvisible\b/.test(extra),
      comment: info.comment,
      charset: null,
      collation: null,
    },
    warnings,
  };
}

// ---------------------------------------------------------------------------
// Changes
// ---------------------------------------------------------------------------

export const indexPartSchema = z.object({
  column: existingNameSchema,
  /** Prefix length, for string and binary columns. */
  length: z.number().int().min(1).max(3072).nullable().default(null),
});
export type IndexPart = z.infer<typeof indexPartSchema>;

export const FK_ACTIONS = ['RESTRICT', 'CASCADE', 'SET NULL', 'NO ACTION'] as const;
export const fkActionSchema = z.enum(FK_ACTIONS);
export type FkAction = z.infer<typeof fkActionSchema>;

export const INDEX_KINDS = ['index', 'unique', 'fulltext'] as const;
export type IndexKind = (typeof INDEX_KINDS)[number];

const table = existingNameSchema;

export const structureChangeSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('createTable'),
    table: newIdentifierSchema,
    columns: z.array(columnDefinitionSchema).min(1, 'Add at least one column').max(1017),
    /** Names of columns in `columns`, in key order. */
    primaryKey: z.array(existingNameSchema).max(16).default([]),
    engine: mysqlWordSchema.nullable().default(null),
    charset: mysqlWordSchema.nullable().default(null),
    collation: mysqlWordSchema.nullable().default(null),
    comment: z.string().max(2048).default(''),
  }),
  z.object({ kind: z.literal('renameTable'), table, newName: newIdentifierSchema }),
  z.object({ kind: z.literal('dropTable'), table }),
  z.object({
    kind: z.literal('addColumn'),
    table,
    column: columnDefinitionSchema,
    position: columnPositionSchema.default({ kind: 'default' }),
  }),
  z.object({
    kind: z.literal('modifyColumn'),
    table,
    /** The column as it is named now; `definition.name` may differ (a rename too). */
    column: existingNameSchema,
    definition: columnDefinitionSchema,
    position: columnPositionSchema.default({ kind: 'default' }),
  }),
  z.object({
    kind: z.literal('renameColumn'),
    table,
    column: existingNameSchema,
    newName: newIdentifierSchema,
  }),
  z.object({ kind: z.literal('dropColumn'), table, column: existingNameSchema }),
  /** Adds the primary key, replacing the current one if there is one. */
  z.object({
    kind: z.literal('setPrimaryKey'),
    table,
    columns: z.array(indexPartSchema).min(1).max(16),
  }),
  z.object({ kind: z.literal('dropPrimaryKey'), table }),
  z.object({
    kind: z.literal('addIndex'),
    table,
    /** Null lets MySQL name it. */
    name: newIdentifierSchema.nullable().default(null),
    indexKind: z.enum(INDEX_KINDS),
    columns: z.array(indexPartSchema).min(1).max(16),
  }),
  z.object({ kind: z.literal('dropIndex'), table, name: existingNameSchema }),
  z.object({
    kind: z.literal('addForeignKey'),
    table,
    name: newIdentifierSchema.nullable().default(null),
    columns: z.array(existingNameSchema).min(1).max(16),
    /** A table in the same database. */
    referencedTable: existingNameSchema,
    referencedColumns: z.array(existingNameSchema).min(1).max(16),
    onDelete: fkActionSchema.default('RESTRICT'),
    onUpdate: fkActionSchema.default('RESTRICT'),
  }),
  z.object({ kind: z.literal('dropForeignKey'), table, name: existingNameSchema }),
  z.object({ kind: z.literal('dropCheck'), table, name: existingNameSchema }),
]);
export type StructureChange = z.infer<typeof structureChangeSchema>;
export type StructureChangeInput = z.input<typeof structureChangeSchema>;
export type StructureChangeKind = StructureChange['kind'];

export const structurePreviewRequestSchema = z.object({ change: structureChangeSchema });
export type StructurePreviewRequest = z.input<typeof structurePreviewRequestSchema>;

export const structureApplyRequestSchema = z.object({
  change: structureChangeSchema,
  /** Must be true; the server answers CONFIRMATION_REQUIRED otherwise. */
  confirm: z.boolean().default(false),
  /**
   * The statements the user reviewed. When given, the server refuses (CONFLICT) if the
   * change would now generate anything else, e.g. because the table changed meanwhile.
   */
  expectedStatements: z.array(z.string()).max(16).optional(),
});
export type StructureApplyRequest = z.input<typeof structureApplyRequestSchema>;

export const STRUCTURE_RISKS = ['safe', 'caution', 'destructive'] as const;
export const structureRiskSchema = z.enum(STRUCTURE_RISKS);
export type StructureRisk = z.infer<typeof structureRiskSchema>;

export const structurePreviewSchema = z.object({
  /** The DDL that apply would run, in order. */
  statements: z.array(z.string()),
  risk: structureRiskSchema,
  /** Plain-language consequences: data loss, ways it can fail, what else changes. */
  explanations: z.array(z.string()),
  /** The table's name after the change; null when it is dropped. */
  table: z.string().nullable(),
});
export type StructurePreview = z.infer<typeof structurePreviewSchema>;

export const structureApplyResultSchema = z.object({
  statements: z.array(z.string()),
  table: z.string().nullable(),
  warningCount: z.number(),
  durationMs: z.number(),
});
export type StructureApplyResult = z.infer<typeof structureApplyResultSchema>;
