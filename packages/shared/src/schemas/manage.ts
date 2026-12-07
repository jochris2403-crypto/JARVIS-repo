import { z } from 'zod';
import { cqlManageOperationSchema } from './cassandra-manage.js';
import { pgManageOperationSchema } from './pg-manage.js';

export * from './cassandra-manage.js';
export * from './pg-manage.js';

// ---------------------------------------------------------------------------
// Database Management workspace: structured DDL requests. The client never
// sends SQL text except the bodies MySQL syntax requires (a view's SELECT, a
// routine's or trigger's body); the server generates every statement itself.
// ---------------------------------------------------------------------------

/** Longest user-written body (view SELECT, routine or trigger body), in characters. */
export const MANAGE_BODY_MAX_LENGTH = 200_000;

/**
 * A name for a new database object. MySQL allows almost any character inside
 * backticks, but not NUL, not more than 64 characters and not a trailing space.
 */
export const objectNameSchema = z
  .string()
  .min(1, 'Enter a name')
  .max(64, 'MySQL names are at most 64 characters')
  .refine((s) => !s.includes('\0'), 'Names cannot contain NUL')
  .refine((s) => !/\s$/.test(s), 'Names cannot end with a space');

/** A name of an existing object; resolved against the introspected schema by the server. */
const existingNameSchema = z.string().min(1).max(64);

/** Character set / collation names: letters, digits and underscores only. */
const charsetNameSchema = z
  .string()
  .max(64)
  .regex(/^[A-Za-z0-9_]+$/, 'Use a character set or collation from the list');

/**
 * A column-style data type for routine parameters and function return values:
 * a type word, optional `(n)` or `(n,m)`, and optional `UNSIGNED` / `ZEROFILL`.
 * ENUM / SET (which carry literals) and CHARACTER SET clauses are not accepted.
 */
export const ROUTINE_TYPE_PATTERN =
  /^[A-Za-z][A-Za-z0-9_]*(?: ?\( ?\d{1,5} ?(?:, ?\d{1,3} ?)?\))?(?: +(?:UNSIGNED|SIGNED|ZEROFILL))*$/i;

export const routineDataTypeSchema = z
  .string()
  .trim()
  .min(1, 'Enter a type')
  .max(64)
  .regex(
    ROUTINE_TYPE_PATTERN,
    'Use a type such as INT, VARCHAR(80), DECIMAL(10,2) or BIGINT UNSIGNED',
  )
  .refine((s) => !/^(enum|set)\b/i.test(s), 'ENUM and SET types are not supported here');

const bodySchema = z.string().min(1, 'Enter a body').max(MANAGE_BODY_MAX_LENGTH);

export const VIEW_ALGORITHMS = ['UNDEFINED', 'MERGE', 'TEMPTABLE'] as const;
export const SQL_SECURITY_TYPES = ['DEFINER', 'INVOKER'] as const;
export const VIEW_CHECK_OPTIONS = ['NONE', 'CASCADED', 'LOCAL'] as const;
export const ROUTINE_DATA_ACCESS = [
  'CONTAINS SQL',
  'NO SQL',
  'READS SQL DATA',
  'MODIFIES SQL DATA',
] as const;
export const PARAMETER_MODES = ['IN', 'OUT', 'INOUT'] as const;
export const TRIGGER_TIMINGS = ['BEFORE', 'AFTER'] as const;
export const TRIGGER_EVENTS = ['INSERT', 'UPDATE', 'DELETE'] as const;
export const ROUTINE_KINDS = ['procedure', 'function'] as const;

export const routineParameterInputSchema = z.object({
  name: objectNameSchema,
  /** Procedures only; ignored (always IN) for functions. */
  mode: z.enum(PARAMETER_MODES).default('IN'),
  type: routineDataTypeSchema,
});
export type RoutineParameterInput = z.input<typeof routineParameterInputSchema>;

const database = existingNameSchema;

export const manageOperationSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('createDatabase'),
    name: objectNameSchema,
    /** Server default when omitted. */
    charset: charsetNameSchema.optional(),
    /** Must belong to `charset` (or the server default character set). */
    collation: charsetNameSchema.optional(),
  }),
  z.object({ action: z.literal('dropDatabase'), name: existingNameSchema }),

  z.object({ action: z.literal('truncateTable'), database, table: existingNameSchema }),
  /** `CREATE TABLE new LIKE old`: columns, indexes and options, no rows. */
  z.object({
    action: z.literal('copyTable'),
    database,
    table: existingNameSchema,
    newName: objectNameSchema,
  }),

  z.object({
    action: z.literal('createView'),
    database,
    name: objectNameSchema,
    /** Exactly one read-only SELECT (or WITH … SELECT). */
    select: bodySchema,
    orReplace: z.boolean().default(false),
    algorithm: z.enum(VIEW_ALGORITHMS).default('UNDEFINED'),
    security: z.enum(SQL_SECURITY_TYPES).default('DEFINER'),
    checkOption: z.enum(VIEW_CHECK_OPTIONS).default('NONE'),
  }),
  z.object({
    action: z.literal('renameView'),
    database,
    name: existingNameSchema,
    newName: objectNameSchema,
  }),
  z.object({ action: z.literal('dropView'), database, name: existingNameSchema }),

  z.object({
    action: z.literal('createRoutine'),
    database,
    kind: z.enum(ROUTINE_KINDS),
    name: objectNameSchema,
    parameters: z.array(routineParameterInputSchema).max(100).default([]),
    /** Required for functions; must be absent for procedures. */
    returns: routineDataTypeSchema.optional(),
    deterministic: z.boolean().default(false),
    dataAccess: z.enum(ROUTINE_DATA_ACCESS).default('CONTAINS SQL'),
    security: z.enum(SQL_SECURITY_TYPES).default('DEFINER'),
    comment: z.string().max(1024).default(''),
    /** One statement, or a `BEGIN … END` block. */
    body: bodySchema,
  }),
  z.object({
    action: z.literal('dropRoutine'),
    database,
    kind: z.enum(ROUTINE_KINDS),
    name: existingNameSchema,
  }),

  z.object({
    action: z.literal('createTrigger'),
    database,
    name: objectNameSchema,
    table: existingNameSchema,
    timing: z.enum(TRIGGER_TIMINGS),
    event: z.enum(TRIGGER_EVENTS),
    /** One statement, or a `BEGIN … END` block; may use NEW / OLD. */
    body: bodySchema,
  }),
  z.object({ action: z.literal('dropTrigger'), database, name: existingNameSchema }),
]);
export type ManageOperation = z.input<typeof manageOperationSchema>;
export type ManageAction = ManageOperation['action'];

/**
 * Every operation the manage endpoints accept: MySQL's, Cassandra's, then PostgreSQL's. Each
 * action belongs to one engine; the server refuses it on a connection of another.
 */
export const anyManageOperationSchema = z.discriminatedUnion('action', [
  manageOperationSchema,
  cqlManageOperationSchema,
  pgManageOperationSchema,
]);
export type AnyManageOperation = z.input<typeof anyManageOperationSchema>;
export type AnyManageAction = AnyManageOperation['action'];

export const managePreviewRequestSchema = z.object({ operation: anyManageOperationSchema });
export type ManagePreviewRequest = z.input<typeof managePreviewRequestSchema>;

export const manageApplyRequestSchema = z.object({
  operation: anyManageOperationSchema,
  /** Must be true; the server refuses the change otherwise. */
  confirm: z.boolean().default(false),
  /** For operations whose preview names a `typedConfirmation`: the user typed it. */
  confirmText: z.string().max(64).optional(),
  /**
   * PostgreSQL: the statements the user reviewed. When given, the server refuses
   * (CONFLICT) if the change would now generate anything else.
   */
  expectedStatements: z.array(z.string()).max(4000).optional(),
});
export type ManageApplyRequest = z.input<typeof manageApplyRequestSchema>;

export const MANAGE_RISKS = ['safe', 'caution', 'destructive'] as const;
export type ManageRisk = (typeof MANAGE_RISKS)[number];

export const managePreviewSchema = z.object({
  action: z.string(),
  /** The exact statements apply would run, in order. */
  statements: z.array(z.string()),
  risk: z.enum(MANAGE_RISKS),
  /** One sentence: what will happen. */
  summary: z.string(),
  /** Plain-language consequences, most important first (data loss, broken dependants…). */
  consequences: z.array(z.string()),
  /** When set, apply needs `confirmText` equal to this (the object's name). */
  typedConfirmation: z.string().nullable(),
  /** The database the change applies to (the created or dropped one for database actions). */
  database: z.string(),
});
export type ManagePreview = z.infer<typeof managePreviewSchema>;

export const manageApplyResultSchema = z.object({
  action: z.string(),
  statements: z.array(z.string()),
  database: z.string(),
  /** Created/affected object's final name. */
  name: z.string(),
  warningCount: z.number(),
  durationMs: z.number(),
});
export type ManageApplyResult = z.infer<typeof manageApplyResultSchema>;

/** A database with the statistics information_schema makes available to this account. */
export const managedDatabaseSchema = z.object({
  name: z.string(),
  charset: z.string().nullable(),
  collation: z.string().nullable(),
  system: z.boolean(),
  tables: z.number(),
  views: z.number(),
  routines: z.number(),
  triggers: z.number(),
  /** Sum of DATA_LENGTH (+ INDEX_LENGTH); null when MySQL reports none. May lag behind (statistics cache). */
  dataBytes: z.number().nullable(),
  indexBytes: z.number().nullable(),
  /** The connection's default database: it cannot be dropped from JARVIS. */
  connectionDefault: z.boolean(),
});
export type ManagedDatabase = z.infer<typeof managedDatabaseSchema>;

export const managedDatabaseListSchema = z.object({ databases: z.array(managedDatabaseSchema) });

export const charsetListSchema = z.object({
  /** The server's default for new databases. */
  defaultCharset: z.string().nullable(),
  defaultCollation: z.string().nullable(),
  charsets: z.array(
    z.object({ name: z.string(), description: z.string(), defaultCollation: z.string() }),
  ),
  collations: z.array(z.object({ name: z.string(), charset: z.string(), isDefault: z.boolean() })),
});
export type CharsetList = z.infer<typeof charsetListSchema>;
