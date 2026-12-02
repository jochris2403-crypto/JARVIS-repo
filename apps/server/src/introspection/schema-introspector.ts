import type { Pool, RowDataPacket } from 'mysql2/promise';
import type {
  CheckConstraintInfo,
  ColumnInfo,
  DatabaseInfo,
  DatabaseSchema,
  ForeignKeyInfo,
  IndexInfo,
  RoutineInfo,
  RoutineParameter,
  TableInfo,
  TriggerInfo,
} from '@jarvis/shared';
import { toQueryError } from '../db/mysql-errors.js';
import { AppError } from '../errors/app-error.js';
import { deriveRelationships } from './relationships.js';

const SYSTEM_SCHEMAS = new Set(['information_schema', 'mysql', 'performance_schema', 'sys']);
const INTROSPECTION_TIMEOUT_MS = 30_000;

/*
 * Every query below reads `information_schema` with the database name bound as
 * a parameter — no identifier is ever interpolated into SQL. Columns are
 * aliased explicitly because MySQL 8 returns information_schema column names
 * in upper case while MariaDB and 5.7 do not.
 */

async function rawQuery(pool: Pool, sql: string, params: unknown[]): Promise<RowDataPacket[]> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new AppError('QUERY_TIMEOUT', 'Reading schema metadata timed out.')),
      INTROSPECTION_TIMEOUT_MS,
    );
  });
  try {
    const [rows] = await Promise.race([pool.query<RowDataPacket[]>(sql, params), timeout]);
    return rows;
  } finally {
    clearTimeout(timer);
  }
}

async function query(pool: Pool, sql: string, params: unknown[] = []): Promise<RowDataPacket[]> {
  try {
    return await rawQuery(pool, sql, params);
  } catch (error) {
    throw error instanceof AppError ? error : toQueryError(error);
  }
}

/** MySQL error codes meaning "this server has no such metadata table or column". */
const MISSING_METADATA_CODES = new Set([
  'ER_UNKNOWN_TABLE',
  'ER_NO_SUCH_TABLE',
  'ER_BAD_FIELD_ERROR',
]);

/**
 * For metadata only some servers provide (e.g. CHECK constraints: MySQL 8.0.16+, and
 * MariaDB reports them differently). A server without it yields no rows instead of
 * failing the whole schema read; every other error still propagates.
 */
export async function optionalQuery(
  pool: Pool,
  sql: string,
  params: unknown[] = [],
): Promise<RowDataPacket[]> {
  try {
    return await rawQuery(pool, sql, params);
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    if (typeof code === 'string' && MISSING_METADATA_CODES.has(code)) return [];
    throw error instanceof AppError ? error : toQueryError(error);
  }
}

const text = (value: unknown): string => (value == null ? '' : String(value));
const textOrNull = (value: unknown): string | null => (value == null ? null : String(value));
const numberOrNull = (value: unknown): number | null => {
  if (value == null) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};

export async function listDatabases(pool: Pool): Promise<DatabaseInfo[]> {
  const rows = await query(
    pool,
    `SELECT SCHEMA_NAME AS name,
            DEFAULT_CHARACTER_SET_NAME AS charset,
            DEFAULT_COLLATION_NAME AS collation
       FROM information_schema.SCHEMATA
      ORDER BY SCHEMA_NAME`,
  );
  return rows.map((row) => {
    const name = text(row.name);
    return {
      name,
      charset: textOrNull(row.charset),
      collation: textOrNull(row.collation),
      system: SYSTEM_SCHEMAS.has(name.toLowerCase()),
    };
  });
}

/** Groups rows by a key, preserving the order rows arrive in. */
function groupBy<T>(rows: readonly T[], key: (row: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const k = key(row);
    const group = groups.get(k);
    if (group) group.push(row);
    else groups.set(k, [row]);
  }
  return groups;
}

function toColumn(row: RowDataPacket): ColumnInfo {
  const extra = text(row.extra);
  return {
    name: text(row.name),
    position: Number(row.position),
    dataType: text(row.dataType),
    columnType: text(row.columnType),
    nullable: row.nullable === 'YES',
    defaultValue: textOrNull(row.defaultValue),
    isPrimaryKey: row.columnKey === 'PRI',
    autoIncrement: /\bauto_increment\b/i.test(extra),
    generated: /\bGENERATED\b/i.test(extra),
    extra,
    comment: text(row.comment),
    charMaxLength: numberOrNull(row.charMaxLength),
    numericPrecision: numberOrNull(row.numericPrecision),
    numericScale: numberOrNull(row.numericScale),
  };
}

function toIndexes(rows: readonly RowDataPacket[]): IndexInfo[] {
  return [...groupBy(rows, (r) => text(r.indexName))].map(([name, parts]) => ({
    name,
    unique: Number(parts[0]?.nonUnique) === 0,
    primary: name === 'PRIMARY',
    type: text(parts[0]?.indexType),
    columns: parts.map((p) => ({
      name: textOrNull(p.columnName),
      subPart: numberOrNull(p.subPart),
    })),
  }));
}

function toForeignKeys(rows: readonly RowDataPacket[]): ForeignKeyInfo[] {
  return [...groupBy(rows, (r) => text(r.constraintName))].map(([name, parts]) => ({
    name,
    columns: parts.map((p) => text(p.columnName)),
    referencedSchema: text(parts[0]?.referencedSchema),
    referencedTable: text(parts[0]?.referencedTable),
    referencedColumns: parts.map((p) => text(p.referencedColumn)),
    onUpdate: text(parts[0]?.onUpdate),
    onDelete: text(parts[0]?.onDelete),
  }));
}

function toChecks(rows: readonly RowDataPacket[]): CheckConstraintInfo[] {
  return rows.map((row) => ({
    name: text(row.name),
    clause: text(row.clause),
    enforced: text(row.enforced).toUpperCase() !== 'NO',
  }));
}

function toParameters(rows: readonly RowDataPacket[]): RoutineParameter[] {
  return rows
    .filter((row) => Number(row.position) > 0)
    .map((row) => {
      const mode = text(row.mode).toUpperCase();
      return {
        name: text(row.name),
        mode: mode === 'OUT' || mode === 'INOUT' ? mode : 'IN',
        dataType: text(row.dataType),
      };
    });
}

/** Reads the complete structure of one database in parallel metadata queries. */
export async function loadSchema(pool: Pool, database: string): Promise<DatabaseSchema> {
  const exists = await query(
    pool,
    'SELECT 1 FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = ? LIMIT 1',
    [database],
  );
  if (exists.length === 0) throw AppError.notFound(`Database "${database}" does not exist`);

  const [
    tableRows,
    columnRows,
    indexRows,
    fkRows,
    routineRows,
    parameterRows,
    triggerRows,
    checkRows,
  ] = await Promise.all([
    query(
      pool,
      `SELECT TABLE_NAME AS name, TABLE_TYPE AS tableType, ENGINE AS engine,
              TABLE_ROWS AS rowEstimate, DATA_LENGTH AS dataBytes, INDEX_LENGTH AS indexBytes,
              TABLE_COLLATION AS collation, TABLE_COMMENT AS comment, CREATE_TIME AS createdAt,
              UPDATE_TIME AS updatedAt, AUTO_INCREMENT AS autoIncrement
         FROM information_schema.TABLES
        WHERE TABLE_SCHEMA = ?
        ORDER BY TABLE_NAME`,
      [database],
    ),
    query(
      pool,
      `SELECT TABLE_NAME AS tableName, COLUMN_NAME AS name, ORDINAL_POSITION AS position,
              DATA_TYPE AS dataType, COLUMN_TYPE AS columnType, IS_NULLABLE AS nullable,
              COLUMN_DEFAULT AS defaultValue, COLUMN_KEY AS columnKey, EXTRA AS extra,
              COLUMN_COMMENT AS comment, CHARACTER_MAXIMUM_LENGTH AS charMaxLength,
              NUMERIC_PRECISION AS numericPrecision, NUMERIC_SCALE AS numericScale
         FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = ?
        ORDER BY TABLE_NAME, ORDINAL_POSITION`,
      [database],
    ),
    query(
      pool,
      `SELECT TABLE_NAME AS tableName, INDEX_NAME AS indexName, NON_UNIQUE AS nonUnique,
              COLUMN_NAME AS columnName, SUB_PART AS subPart, INDEX_TYPE AS indexType
         FROM information_schema.STATISTICS
        WHERE TABLE_SCHEMA = ?
        ORDER BY TABLE_NAME, INDEX_NAME, SEQ_IN_INDEX`,
      [database],
    ),
    query(
      pool,
      `SELECT kcu.TABLE_NAME AS tableName, kcu.CONSTRAINT_NAME AS constraintName,
              kcu.COLUMN_NAME AS columnName,
              kcu.REFERENCED_TABLE_SCHEMA AS referencedSchema,
              kcu.REFERENCED_TABLE_NAME AS referencedTable,
              kcu.REFERENCED_COLUMN_NAME AS referencedColumn,
              rc.UPDATE_RULE AS onUpdate, rc.DELETE_RULE AS onDelete
         FROM information_schema.KEY_COLUMN_USAGE kcu
         JOIN information_schema.REFERENTIAL_CONSTRAINTS rc
           ON rc.CONSTRAINT_SCHEMA = kcu.CONSTRAINT_SCHEMA
          AND rc.CONSTRAINT_NAME = kcu.CONSTRAINT_NAME
          AND rc.TABLE_NAME = kcu.TABLE_NAME
        WHERE kcu.TABLE_SCHEMA = ?
          AND kcu.REFERENCED_TABLE_NAME IS NOT NULL
        ORDER BY kcu.TABLE_NAME, kcu.CONSTRAINT_NAME, kcu.ORDINAL_POSITION`,
      [database],
    ),
    query(
      pool,
      `SELECT ROUTINE_NAME AS name, ROUTINE_TYPE AS routineType, DTD_IDENTIFIER AS returnType,
              IS_DETERMINISTIC AS isDeterministic, SQL_DATA_ACCESS AS dataAccess,
              SECURITY_TYPE AS securityType, DEFINER AS definer, ROUTINE_COMMENT AS comment,
              CREATED AS createdAt, LAST_ALTERED AS modifiedAt
         FROM information_schema.ROUTINES
        WHERE ROUTINE_SCHEMA = ?
        ORDER BY ROUTINE_NAME`,
      [database],
    ),
    query(
      pool,
      `SELECT SPECIFIC_NAME AS routineName, ROUTINE_TYPE AS routineType,
              ORDINAL_POSITION AS position, PARAMETER_MODE AS mode,
              PARAMETER_NAME AS name, DTD_IDENTIFIER AS dataType
         FROM information_schema.PARAMETERS
        WHERE SPECIFIC_SCHEMA = ?
        ORDER BY SPECIFIC_NAME, ORDINAL_POSITION`,
      [database],
    ),
    query(
      pool,
      `SELECT TRIGGER_NAME AS name, EVENT_OBJECT_TABLE AS tableName,
              ACTION_TIMING AS timing, EVENT_MANIPULATION AS event,
              ACTION_ORDER AS actionOrder, DEFINER AS definer, CREATED AS createdAt
         FROM information_schema.TRIGGERS
        WHERE TRIGGER_SCHEMA = ?
        ORDER BY TRIGGER_NAME`,
      [database],
    ),
    optionalQuery(
      pool,
      `SELECT tc.TABLE_NAME AS tableName, cc.CONSTRAINT_NAME AS name,
              cc.CHECK_CLAUSE AS clause, tc.ENFORCED AS enforced
         FROM information_schema.CHECK_CONSTRAINTS cc
         JOIN information_schema.TABLE_CONSTRAINTS tc
           ON tc.CONSTRAINT_SCHEMA = cc.CONSTRAINT_SCHEMA
          AND tc.CONSTRAINT_NAME = cc.CONSTRAINT_NAME
          AND tc.CONSTRAINT_TYPE = 'CHECK'
        WHERE cc.CONSTRAINT_SCHEMA = ?
        ORDER BY tc.TABLE_NAME, cc.CONSTRAINT_NAME`,
      [database],
    ),
  ]);

  const columnsByTable = groupBy(columnRows, (r) => text(r.tableName));
  const indexesByTable = groupBy(indexRows, (r) => text(r.tableName));
  const fksByTable = groupBy(fkRows, (r) => text(r.tableName));
  const checksByTable = groupBy(checkRows, (r) => text(r.tableName));
  // A procedure and a function may share a name, so parameters are keyed by both.
  const paramsByRoutine = groupBy(
    parameterRows,
    (r) => `${text(r.routineType).toUpperCase()}:${text(r.routineName)}`,
  );

  const tables: TableInfo[] = tableRows.map((row) => {
    const name = text(row.name);
    const isView = text(row.tableType).toUpperCase().includes('VIEW');
    const columns = (columnsByTable.get(name) ?? []).map(toColumn);
    return {
      name,
      type: isView ? 'view' : 'table',
      engine: textOrNull(row.engine),
      // Statistics are meaningless for views.
      rowEstimate: isView ? null : numberOrNull(row.rowEstimate),
      dataBytes: isView ? null : numberOrNull(row.dataBytes),
      indexBytes: isView ? null : numberOrNull(row.indexBytes),
      collation: textOrNull(row.collation),
      comment: isView ? '' : text(row.comment),
      createdAt: textOrNull(row.createdAt),
      updatedAt: isView ? null : textOrNull(row.updatedAt),
      autoIncrement: isView ? null : numberOrNull(row.autoIncrement),
      columns,
      primaryKey: columns.filter((c) => c.isPrimaryKey).map((c) => c.name),
      indexes: toIndexes(indexesByTable.get(name) ?? []),
      foreignKeys: toForeignKeys(fksByTable.get(name) ?? []),
      checks: toChecks(checksByTable.get(name) ?? []),
    };
  });

  // COLUMN_KEY lists key columns in table order; the PRIMARY index has the true key order.
  for (const table of tables) {
    const primary = table.indexes.find((index) => index.primary);
    if (primary) {
      table.primaryKey = primary.columns.flatMap((c) => (c.name === null ? [] : [c.name]));
    }
  }

  const routines: RoutineInfo[] = routineRows.map((row) => {
    const isFunction = text(row.routineType).toUpperCase() === 'FUNCTION';
    const name = text(row.name);
    return {
      name,
      type: isFunction ? 'function' : 'procedure',
      parameters: toParameters(
        paramsByRoutine.get(`${isFunction ? 'FUNCTION' : 'PROCEDURE'}:${name}`) ?? [],
      ),
      returns: isFunction ? textOrNull(row.returnType) : null,
      deterministic: text(row.isDeterministic).toUpperCase() === 'YES',
      dataAccess: text(row.dataAccess),
      securityType: text(row.securityType),
      definer: text(row.definer),
      comment: text(row.comment),
      createdAt: textOrNull(row.createdAt),
      modifiedAt: textOrNull(row.modifiedAt),
    };
  });
  const triggers: TriggerInfo[] = triggerRows.map((row) => ({
    name: text(row.name),
    table: text(row.tableName),
    timing: text(row.timing),
    event: text(row.event),
    actionOrder: numberOrNull(row.actionOrder),
    definer: text(row.definer),
    createdAt: textOrNull(row.createdAt),
  }));

  return {
    database,
    tables,
    relationships: deriveRelationships(tables),
    routines,
    triggers,
    loadedAt: new Date().toISOString(),
  };
}
