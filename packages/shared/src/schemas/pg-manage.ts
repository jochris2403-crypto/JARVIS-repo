import { z } from 'zod';

// ---------------------------------------------------------------------------
// PostgreSQL schema and object management: structured DDL requests for the
// Table Structure and Database Management workspaces. As for MySQL and Cassandra,
// the client describes the change as data and the server writes every statement.
// User-written SQL appears only where PostgreSQL needs it (a view's SELECT, a
// function body, a CHECK / partial-index WHERE / trigger WHEN expression), and
// only after the server has checked it.
// ---------------------------------------------------------------------------

/** PostgreSQL truncates identifiers longer than this many bytes (NAMEDATALEN - 1). */
export const PG_NAME_MAX_BYTES = 63;

const byteLength = (s: string) => new TextEncoder().encode(s).length;

/** A name for a new PostgreSQL object: any characters but NUL, at most 63 bytes (UTF-8). */
export const pgNameSchema = z
  .string()
  .min(1, 'Enter a name')
  .refine((s) => byteLength(s) <= PG_NAME_MAX_BYTES, 'PostgreSQL names are at most 63 bytes')
  .refine((s) => !s.includes('\0'), 'Names cannot contain NUL');

/** Why a new PostgreSQL name is not valid, or null. For forms. */
export function pgNameIssue(name: string): string | null {
  if (name === '') return 'Enter a name';
  if (name.includes('\0')) return 'Names cannot contain NUL';
  if (byteLength(name) > PG_NAME_MAX_BYTES) return 'PostgreSQL names are at most 63 bytes';
  return null;
}

/** A name of an existing object; matched exactly (quoted names are case-sensitive) by the server. */
const existing = z.string().min(1).max(128);

/** Schemas PostgreSQL keeps for itself. JARVIS lists them but never changes them. */
export const PG_SYSTEM_SCHEMA_PATTERN =
  /^(pg_catalog|information_schema|pg_toast|pg_temp_\d+|pg_toast_temp_\d+)$/;

export function isPgSystemSchema(name: string): boolean {
  return PG_SYSTEM_SCHEMA_PATTERN.test(name);
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface PgTypeSpec {
  name: string;
  group: 'Numeric' | 'Text' | 'Binary' | 'Date and time' | 'JSON' | 'Network' | 'Other';
  /** `length`: (n); `precision`: (p[,s]); `fsp`: fractional seconds (0–6). */
  param: 'none' | 'length' | 'precision' | 'fsp';
  minLength?: number;
  maxLength?: number;
  /** smallserial / serial / bigserial: an integer with an owned sequence; only for new columns. */
  serial?: boolean;
  /** Can hold the current time (now(), CURRENT_TIMESTAMP…). */
  temporal?: boolean;
  integer?: boolean;
}

const MAX_CHARS = 10_485_760;

/** Every built-in type JARVIS writes. Enum types and domains of the schema are offered too. */
export const PG_TYPES: readonly PgTypeSpec[] = [
  { name: 'smallint', group: 'Numeric', param: 'none', integer: true },
  { name: 'integer', group: 'Numeric', param: 'none', integer: true },
  { name: 'bigint', group: 'Numeric', param: 'none', integer: true },
  { name: 'smallserial', group: 'Numeric', param: 'none', serial: true, integer: true },
  { name: 'serial', group: 'Numeric', param: 'none', serial: true, integer: true },
  { name: 'bigserial', group: 'Numeric', param: 'none', serial: true, integer: true },
  { name: 'numeric', group: 'Numeric', param: 'precision', minLength: 1, maxLength: 1000 },
  { name: 'real', group: 'Numeric', param: 'none' },
  { name: 'double precision', group: 'Numeric', param: 'none' },
  { name: 'money', group: 'Numeric', param: 'none' },
  { name: 'boolean', group: 'Other', param: 'none' },
  { name: 'text', group: 'Text', param: 'none' },
  { name: 'varchar', group: 'Text', param: 'length', minLength: 1, maxLength: MAX_CHARS },
  { name: 'char', group: 'Text', param: 'length', minLength: 1, maxLength: MAX_CHARS },
  { name: 'citext', group: 'Text', param: 'none' },
  { name: 'bytea', group: 'Binary', param: 'none' },
  { name: 'date', group: 'Date and time', param: 'none', temporal: true },
  { name: 'time', group: 'Date and time', param: 'fsp', minLength: 0, maxLength: 6 },
  { name: 'timetz', group: 'Date and time', param: 'fsp', minLength: 0, maxLength: 6 },
  {
    name: 'timestamp',
    group: 'Date and time',
    param: 'fsp',
    minLength: 0,
    maxLength: 6,
    temporal: true,
  },
  {
    name: 'timestamptz',
    group: 'Date and time',
    param: 'fsp',
    minLength: 0,
    maxLength: 6,
    temporal: true,
  },
  { name: 'interval', group: 'Date and time', param: 'fsp', minLength: 0, maxLength: 6 },
  { name: 'uuid', group: 'Other', param: 'none' },
  { name: 'json', group: 'JSON', param: 'none' },
  { name: 'jsonb', group: 'JSON', param: 'none' },
  { name: 'inet', group: 'Network', param: 'none' },
  { name: 'cidr', group: 'Network', param: 'none' },
  { name: 'macaddr', group: 'Network', param: 'none' },
  { name: 'tsvector', group: 'Other', param: 'none' },
  { name: 'xml', group: 'Other', param: 'none' },
];

const PG_TYPE_BY_NAME = new Map(PG_TYPES.map((t) => [t.name, t]));

export function pgTypeSpec(name: string): PgTypeSpec | undefined {
  return PG_TYPE_BY_NAME.get(name.toLowerCase());
}

export const pgDataTypeSchema = z.object({
  /** A built-in from PG_TYPES, or (with `custom`) an enum type or domain of the same schema. */
  name: z.string().min(1).max(128),
  custom: z.boolean().default(false),
  /** (n) for varchar/char, precision for numeric, fractional seconds for time types. */
  length: z.number().int().min(0).max(MAX_CHARS).nullable().default(null),
  /** Scale, for numeric. */
  scale: z.number().int().min(0).max(1000).nullable().default(null),
  /** An array of the type (`text[]`). */
  array: z.boolean().default(false),
});
export type PgDataType = z.output<typeof pgDataTypeSchema>;
export type PgDataTypeInput = z.input<typeof pgDataTypeSchema>;

/** Why a built-in type is not valid, in plain words, or null. Custom types are checked by the server. */
export function pgDataTypeIssue(type: PgDataTypeInput): string | null {
  const length = type.length ?? null;
  const scale = type.scale ?? null;
  if (type.custom) {
    return length !== null || scale !== null ? 'Enum types and domains take no size.' : null;
  }
  const spec = pgTypeSpec(type.name);
  if (!spec) return `${type.name} is not a supported type.`;
  if (spec.param === 'none' && length !== null) return `${spec.name} takes no size.`;
  if (spec.param !== 'precision' && scale !== null) return `${spec.name} takes no scale.`;
  if (spec.serial && type.array) return `${spec.name} cannot be an array.`;
  if (length !== null && (length < (spec.minLength ?? 0) || length > (spec.maxLength ?? 0)))
    return `${spec.name} size must be between ${spec.minLength ?? 0} and ${spec.maxLength}.`;
  if (spec.param === 'precision') {
    if (scale !== null && length === null) return 'Give numeric a precision as well as a scale.';
    if (scale !== null && length !== null && scale > length)
      return 'The scale of numeric cannot be larger than its precision.';
  }
  return null;
}

/** A built-in type as SQL, e.g. `numeric(10,2)` or `varchar(80)[]`. Custom names are left to the server. */
export function formatPgDataType(type: PgDataTypeInput): string {
  const length = type.length ?? null;
  const scale = type.scale ?? null;
  let text = type.custom ? type.name : (pgTypeSpec(type.name)?.name ?? type.name);
  if (length !== null) text += scale !== null ? `(${length},${scale})` : `(${length})`;
  if (type.array) text += '[]';
  return text;
}

const FORMAT_ALIASES: Record<string, string> = {
  'character varying': 'varchar',
  character: 'char',
  'timestamp without time zone': 'timestamp',
  'timestamp with time zone': 'timestamptz',
  'time without time zone': 'time',
  'time with time zone': 'timetz',
  int: 'integer',
  int4: 'integer',
  int2: 'smallint',
  int8: 'bigint',
  bool: 'boolean',
  float8: 'double precision',
  float4: 'real',
  decimal: 'numeric',
};

/**
 * Reads a column type as `format_type` reports it (`character varying(80)`,
 * `timestamp(3) with time zone`, `integer[]`) into the structured form. Types that
 * are not built-ins come back as custom, unqualified and unquoted.
 */
export function parsePgFormatType(text: string): PgDataType | null {
  let t = text.trim();
  let array = false;
  while (t.endsWith('[]')) {
    array = true;
    t = t.slice(0, -2).trim();
  }
  let length: number | null = null;
  let scale: number | null = null;
  const m = /^(.*?)\s*\((\d+)(?:,(\d+))?\)(.*)$/.exec(t);
  if (m) {
    length = Number(m[2]);
    scale = m[3] === undefined ? null : Number(m[3]);
    t = `${m[1]}${m[4]}`.trim();
  }
  const lower = t.toLowerCase();
  const name = FORMAT_ALIASES[lower] ?? lower;
  if (pgTypeSpec(name)) {
    const type: PgDataType = { name, custom: false, length, scale, array };
    return pgDataTypeIssue(type) === null ? type : null;
  }
  // `shop.status` or `"Status"`: an enum or domain.
  const bare = t.replace(/^.*\./, '').replace(/^"(.*)"$/, '$1');
  if (length !== null) return null;
  return { name: bare, custom: true, length: null, scale: null, array };
}

/**
 * A type written as text in a function signature, e.g. `integer`, `varchar(80)`,
 * `timestamp with time zone`, `text[]`, `trigger`, `SETOF shop.products`. Only
 * words, one size in parentheses and `[]`; the extra words of multi-word built-ins
 * only, so nothing else can follow the type into the statement.
 */
export const PG_SIGNATURE_TYPE_PATTERN =
  /^(?:setof\s+)?[a-z_][a-z0-9_]*(?:\.[a-z_][a-z0-9_]*)?(?:\s+(?:precision|varying|with|without|time|zone))*(?:\s*\(\s*\d{1,4}\s*(?:,\s*\d{1,4}\s*)?\))?(?:\s+(?:with|without|time|zone))*(?:\[\])*$/i;

const signatureTypeSchema = z
  .string()
  .trim()
  .min(1, 'Enter a type')
  .max(128)
  .regex(
    PG_SIGNATURE_TYPE_PATTERN,
    'Use a type such as integer, varchar(80), numeric(10,2), text[] or timestamp with time zone',
  );

// ---------------------------------------------------------------------------
// Columns
// ---------------------------------------------------------------------------

/** Expressions JARVIS offers as column defaults; anything else would be user-written SQL. */
export const PG_DEFAULT_EXPRESSIONS = [
  'now()',
  'CURRENT_TIMESTAMP',
  'CURRENT_DATE',
  'CURRENT_TIME',
  'LOCALTIMESTAMP',
  'gen_random_uuid()',
] as const;
export type PgDefaultExpression = (typeof PG_DEFAULT_EXPRESSIONS)[number];

export const pgColumnDefaultSchema = z.discriminatedUnion('kind', [
  /** No DEFAULT (drops it when altering). */
  z.object({ kind: z.literal('none') }),
  z.object({ kind: z.literal('null') }),
  /** A literal, written as an escaped string literal PostgreSQL casts to the column type. */
  z.object({ kind: z.literal('value'), value: z.string().max(65535) }),
  z.object({ kind: z.literal('expression'), expression: z.enum(PG_DEFAULT_EXPRESSIONS) }),
  /** `nextval('<sequence>')` of a sequence in the same schema. */
  z.object({ kind: z.literal('sequence'), sequence: existing }),
]);
export type PgColumnDefault = z.output<typeof pgColumnDefaultSchema>;

export const PG_IDENTITY_KINDS = ['ALWAYS', 'BY DEFAULT'] as const;
export type PgIdentityKind = (typeof PG_IDENTITY_KINDS)[number];

export const pgColumnDefinitionSchema = z.object({
  name: pgNameSchema,
  type: pgDataTypeSchema,
  nullable: z.boolean().default(true),
  default: pgColumnDefaultSchema.default({ kind: 'none' }),
  /** `GENERATED ALWAYS | BY DEFAULT AS IDENTITY` (integer types, NOT NULL, no default). */
  identity: z.enum(PG_IDENTITY_KINDS).nullable().default(null),
  comment: z.string().max(4096).default(''),
});
export type PgColumnDefinition = z.output<typeof pgColumnDefinitionSchema>;
export type PgColumnDefinitionInput = z.input<typeof pgColumnDefinitionSchema>;

// ---------------------------------------------------------------------------
// Operations
// ---------------------------------------------------------------------------

/** User-written expression (CHECK, partial-index WHERE, trigger WHEN), in characters. */
export const PG_EXPRESSION_MAX_LENGTH = 10_000;
export const PG_BODY_MAX_LENGTH = 200_000;

const expressionSchema = z
  .string()
  .trim()
  .min(1, 'Enter an expression')
  .max(PG_EXPRESSION_MAX_LENGTH);
const bodySchema = z.string().min(1, 'Enter a body').max(PG_BODY_MAX_LENGTH);
/** A bigint as decimal text (sequence bounds and steps can exceed JavaScript's safe range). */
const bigintText = z
  .string()
  .trim()
  .regex(/^-?\d{1,19}$/, 'Enter a whole number');

export const PG_FK_ACTIONS = [
  'NO ACTION',
  'RESTRICT',
  'CASCADE',
  'SET NULL',
  'SET DEFAULT',
] as const;
export type PgFkAction = (typeof PG_FK_ACTIONS)[number];
/** `not`: NOT DEFERRABLE; `immediate` / `deferred`: DEFERRABLE INITIALLY …. */
export const PG_DEFERRABLE = ['not', 'immediate', 'deferred'] as const;
export const PG_INDEX_METHODS = ['btree', 'hash', 'gin', 'gist', 'brin'] as const;
export type PgIndexMethod = (typeof PG_INDEX_METHODS)[number];
export const PG_NULLS_ORDER = ['default', 'FIRST', 'LAST'] as const;
export const PG_FUNCTION_LANGUAGES = ['plpgsql', 'sql'] as const;
export const PG_VOLATILITY = ['VOLATILE', 'STABLE', 'IMMUTABLE'] as const;
export const PG_SECURITY = ['INVOKER', 'DEFINER'] as const;
export const PG_PARAMETER_MODES = ['IN', 'OUT', 'INOUT'] as const;
export const PG_ROUTINE_KINDS = ['function', 'procedure'] as const;
export const PG_TRIGGER_TIMINGS = ['BEFORE', 'AFTER', 'INSTEAD OF'] as const;
export const PG_TRIGGER_EVENTS = ['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE'] as const;
export const PG_TRIGGER_LEVELS = ['ROW', 'STATEMENT'] as const;

export const pgIndexPartSchema = z.object({
  column: existing,
  order: z.enum(['ASC', 'DESC']).default('ASC'),
  nulls: z.enum(PG_NULLS_ORDER).default('default'),
});
export type PgIndexPartInput = z.input<typeof pgIndexPartSchema>;

export const pgParameterSchema = z.object({
  /** Empty for an unnamed parameter. */
  name: z.union([z.literal(''), pgNameSchema]).default(''),
  mode: z.enum(PG_PARAMETER_MODES).default('IN'),
  type: signatureTypeSchema,
});
export type PgParameterInput = z.input<typeof pgParameterSchema>;

const database = existing;
const table = existing;
const cascade = z.boolean().default(false);

export const pgManageOperationSchema = z.discriminatedUnion('action', [
  // Schemas -----------------------------------------------------------------
  z.object({
    action: z.literal('createSchema'),
    name: pgNameSchema,
    /** A role to own the schema (AUTHORIZATION); the connecting user when null. */
    owner: existing.nullable().default(null),
  }),
  z.object({ action: z.literal('renameSchema'), name: existing, newName: pgNameSchema }),
  /** RESTRICT unless `cascade`, which drops everything in it (typed confirmation). */
  z.object({ action: z.literal('dropSchema'), name: existing, cascade }),

  // Tables --------------------------------------------------------------------
  z.object({
    action: z.literal('pgCreateTable'),
    database,
    table: pgNameSchema,
    columns: z.array(pgColumnDefinitionSchema).min(1, 'Add at least one column').max(1600),
    /** Column names from `columns`, in key order. */
    primaryKey: z.array(existing).max(32).default([]),
    comment: z.string().max(4096).default(''),
  }),
  z.object({ action: z.literal('pgRenameTable'), database, table, newName: pgNameSchema }),
  z.object({
    action: z.literal('pgSetTableComment'),
    database,
    table,
    comment: z.string().max(4096),
  }),
  z.object({ action: z.literal('pgDropTable'), database, table, cascade }),
  z.object({
    action: z.literal('pgTruncateTable'),
    database,
    table,
    restartIdentity: z.boolean().default(false),
    cascade,
  }),
  /** `CREATE TABLE new (LIKE old INCLUDING ALL)`, and with `withData` the rows too. */
  z.object({
    action: z.literal('pgCopyTable'),
    database,
    table,
    newName: pgNameSchema,
    withData: z.boolean().default(false),
  }),

  // Columns -------------------------------------------------------------------
  z.object({ action: z.literal('pgAddColumn'), database, table, column: pgColumnDefinitionSchema }),
  /**
   * Changes parts of one column; every part left out stays as it is. All parts run
   * in one transaction: if one fails, none is applied.
   */
  z.object({
    action: z.literal('pgAlterColumn'),
    database,
    table,
    column: existing,
    newName: pgNameSchema.optional(),
    /** Converted with `USING column::type`. */
    type: pgDataTypeSchema.optional(),
    nullable: z.boolean().optional(),
    default: pgColumnDefaultSchema.optional(),
    /** Null drops the identity. */
    identity: z.enum(PG_IDENTITY_KINDS).nullable().optional(),
    comment: z.string().max(4096).optional(),
  }),
  z.object({ action: z.literal('pgDropColumn'), database, table, column: existing, cascade }),

  // Constraints ---------------------------------------------------------------
  /** Adds the primary key, replacing the current one in the same transaction. */
  z.object({
    action: z.literal('pgSetPrimaryKey'),
    database,
    table,
    columns: z.array(existing).min(1).max(32),
    name: pgNameSchema.nullable().default(null),
  }),
  z.object({
    action: z.literal('pgAddUnique'),
    database,
    table,
    name: pgNameSchema.nullable().default(null),
    columns: z.array(existing).min(1).max(32),
  }),
  z.object({
    action: z.literal('pgAddCheck'),
    database,
    table,
    name: pgNameSchema.nullable().default(null),
    /** One boolean expression; no statements, comments or dollar quotes. */
    expression: expressionSchema,
  }),
  z.object({
    action: z.literal('pgAddForeignKey'),
    database,
    table,
    name: pgNameSchema.nullable().default(null),
    columns: z.array(existing).min(1).max(32),
    /** Defaults to the table's own schema. */
    referencedSchema: existing.optional(),
    referencedTable: existing,
    referencedColumns: z.array(existing).min(1).max(32),
    onDelete: z.enum(PG_FK_ACTIONS).default('NO ACTION'),
    onUpdate: z.enum(PG_FK_ACTIONS).default('NO ACTION'),
    deferrable: z.enum(PG_DEFERRABLE).default('not'),
  }),
  /** Drops a primary key, unique, check, foreign key or exclusion constraint. */
  z.object({ action: z.literal('pgDropConstraint'), database, table, name: existing, cascade }),

  // Indexes -------------------------------------------------------------------
  z.object({
    action: z.literal('pgCreateIndex'),
    database,
    table,
    /** Null lets PostgreSQL name it. */
    name: pgNameSchema.nullable().default(null),
    unique: z.boolean().default(false),
    method: z.enum(PG_INDEX_METHODS).default('btree'),
    columns: z.array(pgIndexPartSchema).min(1).max(32),
    /** A partial index: one boolean expression. */
    where: expressionSchema.nullable().default(null),
    /** Builds without blocking writes; runs outside a transaction. */
    concurrently: z.boolean().default(false),
  }),
  z.object({ action: z.literal('pgRenameIndex'), database, name: existing, newName: pgNameSchema }),
  z.object({
    action: z.literal('pgDropIndex'),
    database,
    name: existing,
    concurrently: z.boolean().default(false),
    cascade,
  }),

  // Views ---------------------------------------------------------------------
  z.object({
    action: z.literal('pgCreateView'),
    database,
    name: pgNameSchema,
    /** Exactly one read-only SELECT (or WITH … SELECT / VALUES / TABLE). */
    select: bodySchema,
    orReplace: z.boolean().default(false),
  }),
  z.object({
    action: z.literal('pgCreateMaterializedView'),
    database,
    name: pgNameSchema,
    select: bodySchema,
    /** WITH DATA (fill now) or WITH NO DATA (fill on first refresh). */
    withData: z.boolean().default(true),
  }),
  z.object({
    action: z.literal('pgRefreshMaterializedView'),
    database,
    name: existing,
    /** Keeps the view readable while refreshing; needs a unique index and a populated view. */
    concurrently: z.boolean().default(false),
  }),
  /** Views and materialized views. */
  z.object({ action: z.literal('pgRenameView'), database, name: existing, newName: pgNameSchema }),
  /** Views and materialized views. */
  z.object({ action: z.literal('pgDropView'), database, name: existing, cascade }),

  // Functions and procedures --------------------------------------------------
  z.object({
    action: z.literal('pgCreateFunction'),
    database,
    kind: z.enum(PG_ROUTINE_KINDS).default('function'),
    name: pgNameSchema,
    orReplace: z.boolean().default(false),
    parameters: z.array(pgParameterSchema).max(100).default([]),
    /** Functions only (`void`, `trigger`, `integer`, `SETOF t`…). */
    returns: signatureTypeSchema.nullable().default(null),
    language: z.enum(PG_FUNCTION_LANGUAGES).default('plpgsql'),
    /** Functions only. */
    volatility: z.enum(PG_VOLATILITY).default('VOLATILE'),
    security: z.enum(PG_SECURITY).default('INVOKER'),
    /** The body, placed between dollar quotes the server chooses. */
    body: bodySchema,
  }),
  z.object({
    action: z.literal('pgDropFunction'),
    database,
    kind: z.enum(PG_ROUTINE_KINDS).default('function'),
    name: existing,
    /** Its argument types as the objects list reports them (`identityArguments`): picks one overload. */
    arguments: z.string().max(4096).default(''),
    cascade,
  }),

  // Triggers ------------------------------------------------------------------
  z.object({
    action: z.literal('pgCreateTrigger'),
    database,
    name: pgNameSchema,
    table,
    timing: z.enum(PG_TRIGGER_TIMINGS),
    events: z.array(z.enum(PG_TRIGGER_EVENTS)).min(1).max(4),
    forEach: z.enum(PG_TRIGGER_LEVELS).default('ROW'),
    /** Optional condition on OLD / NEW. */
    when: expressionSchema.nullable().default(null),
    /** A function of the same schema that returns trigger and takes no arguments. */
    function: existing,
  }),
  z.object({ action: z.literal('pgDropTrigger'), database, table, name: existing }),

  // Sequences -----------------------------------------------------------------
  z.object({
    action: z.literal('pgCreateSequence'),
    database,
    name: pgNameSchema,
    increment: bigintText.default('1'),
    start: bigintText.nullable().default(null),
    minValue: bigintText.nullable().default(null),
    maxValue: bigintText.nullable().default(null),
    cache: bigintText.default('1'),
    cycle: z.boolean().default(false),
  }),
  /** Parts left out stay as they are; null min/max means NO MINVALUE / NO MAXVALUE. */
  z.object({
    action: z.literal('pgAlterSequence'),
    database,
    name: existing,
    increment: bigintText.optional(),
    minValue: bigintText.nullable().optional(),
    maxValue: bigintText.nullable().optional(),
    restartWith: bigintText.optional(),
    cycle: z.boolean().optional(),
  }),
  z.object({ action: z.literal('pgDropSequence'), database, name: existing, cascade }),

  // Enum types ----------------------------------------------------------------
  z.object({
    action: z.literal('pgCreateEnum'),
    database,
    name: pgNameSchema,
    values: z.array(pgNameSchema).min(1, 'Add at least one value').max(1000),
  }),
  z.object({
    action: z.literal('pgAddEnumValue'),
    database,
    name: existing,
    value: pgNameSchema,
    /** Where the value goes; at the end when null. */
    before: existing.nullable().default(null),
    after: existing.nullable().default(null),
  }),
  z.object({
    action: z.literal('pgRenameEnumValue'),
    database,
    name: existing,
    value: existing,
    newValue: pgNameSchema,
  }),
  z.object({ action: z.literal('pgDropEnum'), database, name: existing, cascade }),
]);
export type PgManageOperation = z.input<typeof pgManageOperationSchema>;
export type ParsedPgManageOperation = z.output<typeof pgManageOperationSchema>;
export type PgManageAction = PgManageOperation['action'];

export const PG_MANAGE_ACTIONS: readonly PgManageAction[] = pgManageOperationSchema.options.map(
  (o) => o.shape.action.value,
);

export function isPgManageOperation<T extends { action: string }>(
  op: T,
): op is Extract<T, { action: PgManageAction }> {
  return (PG_MANAGE_ACTIONS as readonly string[]).includes(op.action);
}

/** Actions that change table structure (offered by the Table Structure workspace). */
export const PG_STRUCTURE_ACTIONS: readonly PgManageAction[] = [
  'pgCreateTable',
  'pgRenameTable',
  'pgSetTableComment',
  'pgAddColumn',
  'pgAlterColumn',
  'pgDropColumn',
  'pgSetPrimaryKey',
  'pgAddUnique',
  'pgAddCheck',
  'pgAddForeignKey',
  'pgDropConstraint',
  'pgCreateIndex',
  'pgRenameIndex',
  'pgDropIndex',
];

// ---------------------------------------------------------------------------
// What the server reports
// ---------------------------------------------------------------------------

export const pgManagedSchemaSchema = z.object({
  name: z.string(),
  owner: z.string(),
  system: z.boolean(),
  tables: z.number(),
  views: z.number(),
  materializedViews: z.number(),
  functions: z.number(),
  sequences: z.number(),
  /** Enum types and domains. */
  types: z.number(),
  /** pg_total_relation_size of its tables, indexes and materialized views; null if unreadable. */
  totalBytes: z.number().nullable(),
});
export type PgManagedSchema = z.infer<typeof pgManagedSchemaSchema>;

export const pgSchemaListSchema = z.object({
  /** The connection's database (its schemas are what JARVIS lists). */
  database: z.string(),
  currentUser: z.string(),
  serverVersion: z.number(),
  schemas: z.array(pgManagedSchemaSchema),
  /** Roles that can own a schema (those that can log in or are groups), for CREATE SCHEMA … AUTHORIZATION. */
  roles: z.array(z.string()),
});
export type PgSchemaList = z.infer<typeof pgSchemaListSchema>;

export const pgColumnInfoSchema = z.object({
  name: z.string(),
  position: z.number(),
  /** As `format_type` writes it, e.g. `character varying(80)`. */
  type: z.string(),
  nullable: z.boolean(),
  /** The default expression as PostgreSQL stores it; null for none (and for identity columns). */
  default: z.string().nullable(),
  identity: z.enum(PG_IDENTITY_KINDS).nullable(),
  /** A stored generated column (`GENERATED ALWAYS AS (…) STORED`). */
  generated: z.boolean(),
  comment: z.string(),
});
export type PgColumnInfo = z.infer<typeof pgColumnInfoSchema>;

export const PG_CONSTRAINT_KINDS = ['primary', 'unique', 'check', 'foreign', 'exclusion'] as const;

export const pgConstraintInfoSchema = z.object({
  name: z.string(),
  kind: z.enum(PG_CONSTRAINT_KINDS),
  columns: z.array(z.string()),
  /** `pg_get_constraintdef`, e.g. `CHECK ((price > 0))`. */
  definition: z.string(),
  referencedSchema: z.string().nullable(),
  referencedTable: z.string().nullable(),
  referencedColumns: z.array(z.string()),
  onDelete: z.string().nullable(),
  onUpdate: z.string().nullable(),
  deferrable: z.boolean(),
  deferred: z.boolean(),
});
export type PgConstraintInfo = z.infer<typeof pgConstraintInfoSchema>;

export const pgIndexInfoSchema = z.object({
  name: z.string(),
  unique: z.boolean(),
  primary: z.boolean(),
  /** The constraint it backs (primary key, unique, exclusion), if any: drop that instead. */
  constraint: z.string().nullable(),
  method: z.string(),
  /** Indexed columns; expressions appear as null. */
  columns: z.array(z.string().nullable()),
  partial: z.boolean(),
  /** False while a CONCURRENTLY build failed or is running. */
  valid: z.boolean(),
  /** `pg_get_indexdef`. */
  definition: z.string(),
  bytes: z.number().nullable(),
});
export type PgIndexInfo = z.infer<typeof pgIndexInfoSchema>;

export const pgTriggerInfoSchema = z.object({
  name: z.string(),
  timing: z.string(),
  events: z.array(z.string()),
  forEach: z.enum(PG_TRIGGER_LEVELS),
  function: z.string(),
  enabled: z.boolean(),
  definition: z.string(),
});
export type PgTriggerInfo = z.infer<typeof pgTriggerInfoSchema>;

export const pgTableInfoSchema = z.object({
  name: z.string(),
  /** `table` or `partitioned`. */
  kind: z.enum(['table', 'partitioned']),
  owner: z.string(),
  comment: z.string(),
  /** pg_class.reltuples: an estimate; null when never analysed. */
  rowEstimate: z.number().nullable(),
  totalBytes: z.number().nullable(),
  columns: z.array(pgColumnInfoSchema),
  constraints: z.array(pgConstraintInfoSchema),
  indexes: z.array(pgIndexInfoSchema),
  triggers: z.array(pgTriggerInfoSchema),
  /** Tables in any schema with a foreign key to this one (`schema.table`). */
  referencedBy: z.array(z.string()),
});
export type PgTableInfo = z.infer<typeof pgTableInfoSchema>;

export const pgViewInfoSchema = z.object({
  name: z.string(),
  materialized: z.boolean(),
  /** `pg_get_viewdef`. */
  definition: z.string(),
  comment: z.string(),
  /** Materialized views: filled (false after WITH NO DATA until refreshed). */
  populated: z.boolean(),
  /** Materialized views: has a unique index without WHERE, so it can refresh CONCURRENTLY. */
  hasUniqueIndex: z.boolean(),
  columns: z.array(z.object({ name: z.string(), type: z.string() })),
  indexes: z.array(pgIndexInfoSchema),
});
export type PgViewInfo = z.infer<typeof pgViewInfoSchema>;

export const pgFunctionInfoSchema = z.object({
  name: z.string(),
  kind: z.enum(['function', 'procedure', 'aggregate', 'window']),
  /** `pg_get_function_identity_arguments`: identifies the overload. */
  identityArguments: z.string(),
  /** `pg_get_function_arguments`, with names, modes and defaults. */
  arguments: z.string(),
  returns: z.string().nullable(),
  language: z.string(),
  volatility: z.enum(PG_VOLATILITY),
  security: z.enum(PG_SECURITY),
  owner: z.string(),
});
export type PgFunctionInfo = z.infer<typeof pgFunctionInfoSchema>;

export const pgSequenceInfoSchema = z.object({
  name: z.string(),
  dataType: z.string(),
  start: z.string(),
  increment: z.string(),
  minValue: z.string(),
  maxValue: z.string(),
  cache: z.string(),
  cycle: z.boolean(),
  /** `table.column` for sequences owned by a column (serial, identity). */
  ownedBy: z.string().nullable(),
  /** Identity sequences change only through their column. */
  identity: z.boolean(),
});
export type PgSequenceInfo = z.infer<typeof pgSequenceInfoSchema>;

export const pgSchemaObjectsSchema = z.object({
  schema: z.string(),
  system: z.boolean(),
  owner: z.string(),
  tables: z.array(pgTableInfoSchema),
  views: z.array(pgViewInfoSchema),
  functions: z.array(pgFunctionInfoSchema),
  sequences: z.array(pgSequenceInfoSchema),
  enums: z.array(z.object({ name: z.string(), values: z.array(z.string()) })),
  domains: z.array(z.object({ name: z.string(), baseType: z.string() })),
});
export type PgSchemaObjects = z.infer<typeof pgSchemaObjectsSchema>;
