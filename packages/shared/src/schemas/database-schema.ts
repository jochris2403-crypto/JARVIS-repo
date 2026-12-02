import { z } from 'zod';

export const databaseInfoSchema = z.object({
  name: z.string(),
  charset: z.string().nullable(),
  collation: z.string().nullable(),
  /** MySQL's own schemas (`mysql`, `information_schema`, `performance_schema`, `sys`). */
  system: z.boolean(),
});
export type DatabaseInfo = z.infer<typeof databaseInfoSchema>;

export const databaseListResponseSchema = z.object({ databases: z.array(databaseInfoSchema) });

export const columnSchema = z.object({
  name: z.string(),
  position: z.number().int(),
  /** Base type, e.g. `varchar`. */
  dataType: z.string(),
  /** Full type as MySQL reports it, e.g. `varchar(80)` or `int unsigned`. */
  columnType: z.string(),
  nullable: z.boolean(),
  defaultValue: z.string().nullable(),
  isPrimaryKey: z.boolean(),
  autoIncrement: z.boolean(),
  generated: z.boolean(),
  extra: z.string(),
  comment: z.string(),
  charMaxLength: z.number().nullable(),
  numericPrecision: z.number().nullable(),
  numericScale: z.number().nullable(),
});
export type ColumnInfo = z.infer<typeof columnSchema>;

export const indexSchema = z.object({
  name: z.string(),
  unique: z.boolean(),
  primary: z.boolean(),
  /** `BTREE`, `FULLTEXT`, `HASH`, `SPATIAL`. */
  type: z.string(),
  columns: z.array(
    z.object({
      /** Null for functional index parts, which index an expression rather than a column. */
      name: z.string().nullable(),
      /** Prefix length for partial indexes. */
      subPart: z.number().nullable(),
    }),
  ),
});
export type IndexInfo = z.infer<typeof indexSchema>;

export const foreignKeySchema = z.object({
  name: z.string(),
  columns: z.array(z.string()),
  referencedSchema: z.string(),
  referencedTable: z.string(),
  referencedColumns: z.array(z.string()),
  onUpdate: z.string(),
  onDelete: z.string(),
});
export type ForeignKeyInfo = z.infer<typeof foreignKeySchema>;

/** A CHECK constraint (MySQL 8.0.16+; empty on servers that do not report them). */
export const checkConstraintSchema = z.object({
  name: z.string(),
  /** The condition as MySQL stores it, e.g. `(\`quantity\` > 0)`. */
  clause: z.string(),
  /** False for constraints declared `NOT ENFORCED`. */
  enforced: z.boolean(),
});
export type CheckConstraintInfo = z.infer<typeof checkConstraintSchema>;

export const tableSchema = z.object({
  name: z.string(),
  type: z.enum(['table', 'view']),
  engine: z.string().nullable(),
  /** InnoDB's estimate from table statistics — not an exact count. */
  rowEstimate: z.number().nullable(),
  dataBytes: z.number().nullable(),
  indexBytes: z.number().nullable(),
  collation: z.string().nullable(),
  comment: z.string(),
  createdAt: z.string().nullable(),
  /** Last data change as MySQL reports it; often null for InnoDB. */
  updatedAt: z.string().nullable(),
  /** The next AUTO_INCREMENT value, when the table has one. */
  autoIncrement: z.number().nullable(),
  columns: z.array(columnSchema),
  primaryKey: z.array(z.string()),
  indexes: z.array(indexSchema),
  foreignKeys: z.array(foreignKeySchema),
  checks: z.array(checkConstraintSchema),
});
export type TableInfo = z.infer<typeof tableSchema>;

/**
 * A relationship between two tables. `source` records how JARVIS knows about
 * it: only `foreign-key` relationships are guaranteed by the database.
 */
export const relationshipSchema = z.object({
  id: z.string(),
  source: z.enum(['foreign-key']),
  constraintName: z.string(),
  /** The child table, which holds the foreign key. */
  fromTable: z.string(),
  fromColumns: z.array(z.string()),
  /** The parent table being referenced. */
  toSchema: z.string(),
  toTable: z.string(),
  toColumns: z.array(z.string()),
  /** From the child's point of view: each child row has one parent; `one-to-one` when the FK columns are also unique. */
  cardinality: z.enum(['many-to-one', 'one-to-one']),
  onUpdate: z.string(),
  onDelete: z.string(),
});
export type Relationship = z.infer<typeof relationshipSchema>;

export const routineParameterSchema = z.object({
  name: z.string(),
  /** Procedures only; function parameters are always IN. */
  mode: z.enum(['IN', 'OUT', 'INOUT']),
  /** Full type, e.g. `varchar(80)`. */
  dataType: z.string(),
});
export type RoutineParameter = z.infer<typeof routineParameterSchema>;

export const routineSchema = z.object({
  name: z.string(),
  type: z.enum(['procedure', 'function']),
  parameters: z.array(routineParameterSchema),
  /** Return type of a function; null for procedures. */
  returns: z.string().nullable(),
  deterministic: z.boolean(),
  /** `CONTAINS SQL`, `NO SQL`, `READS SQL DATA` or `MODIFIES SQL DATA`. */
  dataAccess: z.string(),
  /** `DEFINER` or `INVOKER`. */
  securityType: z.string(),
  definer: z.string(),
  comment: z.string(),
  createdAt: z.string().nullable(),
  modifiedAt: z.string().nullable(),
});
export type RoutineInfo = z.infer<typeof routineSchema>;

export const triggerSchema = z.object({
  name: z.string(),
  table: z.string(),
  timing: z.string(),
  event: z.string(),
  /** Order among triggers with the same table, timing and event. */
  actionOrder: z.number().nullable(),
  definer: z.string(),
  createdAt: z.string().nullable(),
});
export type TriggerInfo = z.infer<typeof triggerSchema>;

export const databaseSchemaSchema = z.object({
  database: z.string(),
  tables: z.array(tableSchema),
  relationships: z.array(relationshipSchema),
  routines: z.array(routineSchema),
  triggers: z.array(triggerSchema),
  loadedAt: z.string(),
});
export type DatabaseSchema = z.infer<typeof databaseSchemaSchema>;

/** Kinds of object whose definition (DDL) can be shown. */
export const SCHEMA_OBJECT_KINDS = ['table', 'view', 'procedure', 'function', 'trigger'] as const;
export const schemaObjectKindSchema = z.enum(SCHEMA_OBJECT_KINDS);
export type SchemaObjectKind = z.infer<typeof schemaObjectKindSchema>;

export const objectDdlResponseSchema = z.object({
  kind: schemaObjectKindSchema,
  name: z.string(),
  /**
   * The `SHOW CREATE` statement, or null when the account lacks the privilege to
   * see the body (MySQL hides routine and trigger definitions from non-owners).
   */
  ddl: z.string().nullable(),
});
export type ObjectDdlResponse = z.infer<typeof objectDdlResponseSchema>;

export const rowCountResponseSchema = z.object({
  table: z.string(),
  /** Exact `COUNT(*)`; a string when it exceeds JavaScript's safe-integer range. */
  rows: z.union([z.number(), z.string()]),
  durationMs: z.number(),
});
export type RowCountResponse = z.infer<typeof rowCountResponseSchema>;
