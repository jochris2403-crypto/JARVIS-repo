import mysql from 'mysql2';
import {
  columnDefinitionFromInfo,
  dataTypeIssue,
  formatDataType,
  mysqlTypeSpec,
  type ColumnDefinition,
  type ColumnInfo,
  type ColumnPosition,
  type DatabaseSchema,
  type DataType,
  type IndexInfo,
  type IndexPart,
  type StructureChange,
  type StructurePreview,
  type StructureRisk,
  type TableInfo,
} from '@jarvis/shared';
import { AppError } from '../errors/app-error.js';
import { describeTypeChange } from './ddl-type-change.js';
import { quoteIdentifier } from './identifiers.js';

/*
 * The DDL generator for structural changes (PROMPT.md §11, §14).
 *
 * Input is a structured change, validated by Zod; output is the statements to run
 * plus a plain-language account of what they do. Rules:
 *  - every existing name is resolved against the introspected schema first, so only
 *    objects that exist are addressed, and identifiers only enter SQL through
 *    `quoteIdentifier`;
 *  - types come from a fixed catalogue; values (defaults, ENUM members, comments)
 *    are written as escaped string literals, numbers only after a strict check;
 *  - each change is a single statement, because MySQL DDL cannot be rolled back.
 *
 * Pure: no I/O. The service supplies the schema and the current column collations.
 */

export interface ColumnCollation {
  charset: string | null;
  collation: string | null;
}

export interface PlanContext {
  /** Current character set and collation of the changed table's columns, by name. */
  columnCollations?: Record<string, ColumnCollation>;
}

function fail(message: string): never {
  throw new AppError('VALIDATION_FAILED', message);
}

/** A string literal. The server session runs without NO_BACKSLASH_ESCAPES (see the service). */
export function literal(value: string): string {
  return mysql.escape(value);
}

const q = quoteIdentifier;
const list = (names: string[]) => names.map((n) => q(n)).join(', ');
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

class Notes {
  risk: StructureRisk = 'safe';
  readonly items: string[] = [];
  info(text: string) {
    this.items.push(text);
  }
  caution(text: string) {
    if (this.risk === 'safe') this.risk = 'caution';
    this.items.push(text);
  }
  destructive(text: string) {
    this.risk = 'destructive';
    this.items.push(text);
  }
}

// ---------------------------------------------------------------------------
// Name resolution
// ---------------------------------------------------------------------------

function findTable(schema: DatabaseSchema, name: string): TableInfo | undefined {
  return (
    schema.tables.find((t) => t.name === name) ?? schema.tables.find((t) => sameName(t.name, name))
  );
}

function resolveTable(schema: DatabaseSchema, name: string): TableInfo {
  const table = findTable(schema, name);
  if (!table) throw AppError.notFound(`No table named "${name}" in ${schema.database}`);
  if (table.type === 'view') {
    fail(`${table.name} is a view. Views have no structure of their own to change.`);
  }
  return table;
}

function resolveColumn(table: TableInfo, name: string): ColumnInfo {
  const column =
    table.columns.find((c) => c.name === name) ?? table.columns.find((c) => sameName(c.name, name));
  if (!column) throw AppError.notFound(`No column named "${name}" in ${table.name}`);
  return column;
}

function resolveIndex(table: TableInfo, name: string): IndexInfo {
  const index =
    table.indexes.find((i) => i.name === name) ?? table.indexes.find((i) => sameName(i.name, name));
  if (!index) throw AppError.notFound(`No index named "${name}" on ${table.name}`);
  return index;
}

function assertNewTableName(schema: DatabaseSchema, name: string, except?: TableInfo) {
  const clash = schema.tables.find((t) => sameName(t.name, name) && t !== except);
  if (clash) {
    throw new AppError(
      'CONFLICT',
      `${schema.database} already has a ${clash.type} named "${clash.name}".`,
    );
  }
}

function assertNewColumnName(table: TableInfo, name: string, except?: ColumnInfo) {
  const clash = table.columns.find((c) => sameName(c.name, name) && c !== except);
  if (clash)
    throw new AppError('CONFLICT', `${table.name} already has a column named "${clash.name}".`);
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

function tableRef(schema: DatabaseSchema, table: string): string {
  return `${q(schema.database)}.${q(table)}`;
}

export function renderType(type: DataType): string {
  const issue = dataTypeIssue(type);
  if (issue) fail(issue);
  const spec = mysqlTypeSpec(type.name)!;
  let sql = spec.name;
  if (spec.param === 'values') {
    sql += `(${type.values.map(literal).join(',')})`;
  } else if (type.length !== null) {
    sql += type.scale !== null ? `(${type.length},${type.scale})` : `(${type.length})`;
  }
  if (type.unsigned) sql += ' UNSIGNED';
  if (type.zerofill) sql += ' ZEROFILL';
  return sql;
}

const NUMBER = /^[-+]?(\d+(\.\d*)?|\.\d+)([eE][-+]?\d+)?$/;

function renderDefault(column: ColumnDefinition): string | null {
  const spec = mysqlTypeSpec(column.type.name)!;
  const d = column.default;
  switch (d.kind) {
    case 'none':
      return null;
    case 'null':
      if (!column.nullable) fail(`${column.name} is NOT NULL, so it cannot default to NULL.`);
      return 'DEFAULT NULL';
    case 'expression': {
      if (d.expression === 'CURRENT_TIMESTAMP') {
        if (!spec.temporal)
          fail(`Only DATETIME and TIMESTAMP columns can default to the current time.`);
        return `DEFAULT CURRENT_TIMESTAMP${column.type.length ? `(${column.type.length})` : ''}`;
      }
      const expression = {
        CURRENT_DATE: 'CURRENT_DATE',
        CURRENT_TIME: 'CURRENT_TIME',
        UUID: 'UUID()',
      }[d.expression];
      // MySQL 8.0.13+ expression defaults are written in parentheses.
      return `DEFAULT (${expression})`;
    }
    case 'value': {
      if (spec.noLiteralDefault) {
        fail(`${spec.name} columns cannot have a literal default value in MySQL.`);
      }
      if (column.autoIncrement) fail('An AUTO_INCREMENT column cannot have a default value.');
      if (spec.name === 'BIT') {
        if (/^[01]+$/.test(d.value)) return `DEFAULT b'${d.value}'`;
        if (/^\d+$/.test(d.value)) return `DEFAULT ${d.value}`;
        return fail(`Write the BIT default as binary digits, e.g. 1 or 0101.`);
      }
      if (spec.numeric) {
        const value = d.value.trim();
        if (!NUMBER.test(value)) return fail(`The default of ${column.name} must be a number.`);
        return `DEFAULT ${value}`;
      }
      return `DEFAULT ${literal(d.value)}`;
    }
  }
}

/** One column definition, as in CREATE TABLE / ADD COLUMN / MODIFY COLUMN. */
export function renderColumn(
  column: ColumnDefinition,
  options: { forceNotNull?: boolean } = {},
): string {
  const spec = mysqlTypeSpec(column.type.name)!;
  const parts = [q(column.name), renderType(column.type)];
  if (column.charset || column.collation) {
    if (!spec.text) fail(`${spec.name} columns have no character set or collation.`);
    if (column.charset) parts.push(`CHARACTER SET ${column.charset}`);
    if (column.collation) parts.push(`COLLATE ${column.collation}`);
  }
  const nullable = column.nullable && !options.forceNotNull;
  parts.push(nullable ? 'NULL' : 'NOT NULL');
  const def = renderDefault({ ...column, nullable });
  if (def) parts.push(def);
  if (column.onUpdateCurrentTimestamp) {
    if (!spec.temporal) fail('Only DATETIME and TIMESTAMP columns can update to the current time.');
    parts.push(`ON UPDATE CURRENT_TIMESTAMP${column.type.length ? `(${column.type.length})` : ''}`);
  }
  if (column.autoIncrement) {
    if (!spec.integer) fail('AUTO_INCREMENT is only available for integer columns.');
    parts.push('AUTO_INCREMENT');
  }
  if (column.invisible) parts.push('INVISIBLE');
  if (column.comment) parts.push(`COMMENT ${literal(column.comment)}`);
  return parts.join(' ');
}

function renderPosition(table: TableInfo, position: ColumnPosition, self?: ColumnInfo): string {
  if (position.kind === 'default') return '';
  if (position.kind === 'first') return ' FIRST';
  const after = resolveColumn(table, position.column);
  if (self && after === self) fail('A column cannot be placed after itself.');
  return ` AFTER ${q(after.name)}`;
}

function renderParts(
  table: TableInfo,
  parts: IndexPart[],
  kind: 'primary' | 'index' | 'unique' | 'fulltext',
) {
  const seen = new Set<ColumnInfo>();
  return parts
    .map((part) => {
      const column = resolveColumn(table, part.column);
      if (seen.has(column)) fail(`${column.name} is listed twice.`);
      seen.add(column);
      const spec = mysqlTypeSpec(column.dataType);
      if (kind === 'fulltext') {
        if (!spec?.fulltext)
          fail(
            `FULLTEXT indexes can only include CHAR, VARCHAR and TEXT columns; ${column.name} is ${column.columnType}.`,
          );
        if (part.length !== null) fail('FULLTEXT indexes do not take prefix lengths.');
      } else if (part.length !== null) {
        if (!spec?.prefixable)
          fail(
            `Only string and binary columns can be indexed by prefix; ${column.name} is ${column.columnType}.`,
          );
      } else if (spec?.noLiteralDefault && spec.prefixable) {
        fail(`${column.name} is ${column.columnType}: give it a prefix length to index it.`);
      }
      return part.length !== null ? `${q(column.name)}(${part.length})` : q(column.name);
    })
    .join(', ');
}

// ---------------------------------------------------------------------------
// Facts used by the explanations
// ---------------------------------------------------------------------------

function rowsText(table: TableInfo): string {
  if (table.rowEstimate === null) return 'every row';
  return table.rowEstimate === 0
    ? 'all its rows (InnoDB estimates none, but the estimate can be out of date)'
    : `about ${table.rowEstimate.toLocaleString('en-US')} ${table.rowEstimate === 1 ? 'row' : 'rows'}`;
}

/**
 * Whether to warn about existing rows. Always: InnoDB's row estimate can read 0 for a
 * table that has rows, so it must never suppress a warning.
 */
const hasRows = (table: TableInfo) => table.type === 'table';

/** Whether `index` starts with exactly `columns` (the leftmost-prefix rule). */
function covers(index: IndexInfo, columns: string[]): boolean {
  return columns.every((c, i) => {
    const part = index.columns[i];
    return part?.name != null && sameName(part.name, c);
  });
}

/** Foreign keys (on this table, or other tables pointing at it) that only `index` backs. */
function foreignKeysNeeding(schema: DatabaseSchema, table: TableInfo, index: IndexInfo): string[] {
  const others = table.indexes.filter((i) => i !== index);
  const needs: string[] = [];
  for (const fk of table.foreignKeys) {
    if (covers(index, fk.columns) && !others.some((o) => covers(o, fk.columns))) {
      needs.push(`${fk.name} (on this table)`);
    }
  }
  for (const other of schema.tables) {
    for (const fk of other.foreignKeys) {
      if (
        !sameName(fk.referencedTable, table.name) ||
        !sameName(fk.referencedSchema, schema.database)
      )
        continue;
      if (other === table && fk.columns.every((c, i) => sameName(c, fk.referencedColumns[i] ?? '')))
        continue;
      if (
        covers(index, fk.referencedColumns) &&
        !others.some((o) => covers(o, fk.referencedColumns))
      ) {
        needs.push(`${fk.name} (from ${other.name})`);
      }
    }
  }
  return needs;
}

/** Foreign keys in other tables that reference `table`. */
function incomingForeignKeys(schema: DatabaseSchema, table: TableInfo) {
  return schema.tables.flatMap((other) =>
    other === table
      ? []
      : other.foreignKeys
          .filter(
            (fk) =>
              sameName(fk.referencedTable, table.name) &&
              sameName(fk.referencedSchema, schema.database),
          )
          .map((fk) => ({ table: other.name, fk })),
  );
}

function triggersOn(schema: DatabaseSchema, table: TableInfo): string[] {
  return schema.triggers.filter((t) => sameName(t.table, table.name)).map((t) => t.name);
}

function referenceWarning(schema: DatabaseSchema, table: TableInfo, what: string, notes: Notes) {
  const triggers = triggersOn(schema, table);
  const views = schema.tables.filter((t) => t.type === 'view').length;
  const routines = schema.routines.length;
  const places = [
    views > 0 && 'views',
    triggers.length > 0 && `triggers (${triggers.join(', ')})`,
    routines > 0 && 'stored procedures and functions',
    'saved queries',
  ].filter(Boolean);
  notes.caution(
    `MySQL does not update ${places.join(', ')} or generated-column and CHECK expressions that mention ${what} by name; they stop working until you edit them.`,
  );
}

// ---------------------------------------------------------------------------
// Planning
// ---------------------------------------------------------------------------

export type StructurePlan = StructurePreview;

/** Turns a validated change into SQL and an explanation. Throws AppError on invalid input. */
export function planStructureChange(
  change: StructureChange,
  schema: DatabaseSchema,
  context: PlanContext = {},
): StructurePlan {
  const notes = new Notes();
  const result = (statement: string, table: string | null): StructurePlan => ({
    statements: [statement],
    risk: notes.risk,
    explanations: notes.items,
    table,
  });

  switch (change.kind) {
    case 'createTable': {
      assertNewTableName(schema, change.table);
      const names = new Map<string, ColumnDefinition>();
      for (const column of change.columns) {
        const key = column.name.toLowerCase();
        if (names.has(key)) fail(`There are two columns named "${column.name}".`);
        names.set(key, column);
      }
      const primary = change.primaryKey.map((name) => {
        const column = names.get(name.toLowerCase());
        if (!column)
          return fail(`The primary key column "${name}" is not one of the table's columns.`);
        return column;
      });
      if (new Set(primary).size !== primary.length)
        fail('A column is listed twice in the primary key.');
      const autoIncrement = change.columns.filter((c) => c.autoIncrement);
      if (autoIncrement.length > 1) fail('A table can have only one AUTO_INCREMENT column.');
      if (autoIncrement[0] && primary[0] !== autoIncrement[0]) {
        fail(
          `The AUTO_INCREMENT column ${autoIncrement[0].name} must be the first column of the primary key.`,
        );
      }
      for (const column of primary) {
        const spec = mysqlTypeSpec(column.type.name);
        if (spec?.noLiteralDefault)
          fail(`${column.name} is ${spec.name}, which cannot be part of a primary key here.`);
      }
      const inPrimary = new Set(primary);
      const lines = change.columns.map(
        (c) => `  ${renderColumn(c, { forceNotNull: inPrimary.has(c) })}`,
      );
      if (primary.length > 0) lines.push(`  PRIMARY KEY (${list(primary.map((c) => c.name))})`);
      const options = [
        change.engine && `ENGINE=${change.engine}`,
        change.charset && `DEFAULT CHARSET=${change.charset}`,
        change.collation && `COLLATE=${change.collation}`,
        change.comment && `COMMENT=${literal(change.comment)}`,
      ].filter(Boolean);
      notes.info(
        `Creates the empty table ${change.table} with ${plural(change.columns.length, 'column')} in ${schema.database}.`,
      );
      if (primary.length === 0) {
        notes.caution(
          'The table has no primary key: rows cannot be told apart reliably, and JARVIS cannot edit them by key.',
        );
      }
      if (primary.some((c) => c.nullable)) notes.info('Primary key columns are always NOT NULL.');
      return result(
        `CREATE TABLE ${tableRef(schema, change.table)} (\n${lines.join(',\n')}\n)${options.length ? ` ${options.join(' ')}` : ''}`,
        change.table,
      );
    }

    case 'renameTable': {
      const table = resolveTable(schema, change.table);
      if (change.newName === table.name) fail('The new name is the same as the current one.');
      assertNewTableName(schema, change.newName, table);
      notes.info(
        `Renames ${table.name} to ${change.newName}. Its rows, indexes and triggers move with it, and foreign keys pointing to it are updated.`,
      );
      referenceWarning(schema, table, `the table ${table.name}`, notes);
      return result(
        `RENAME TABLE ${tableRef(schema, table.name)} TO ${tableRef(schema, change.newName)}`,
        change.newName,
      );
    }

    case 'dropTable': {
      const table = resolveTable(schema, change.table);
      notes.destructive(
        `Permanently deletes ${table.name} and ${rowsText(table)}. This cannot be undone.`,
      );
      const triggers = triggersOn(schema, table);
      if (triggers.length > 0)
        notes.destructive(`Also deletes its triggers: ${triggers.join(', ')}.`);
      const incoming = incomingForeignKeys(schema, table);
      if (incoming.length > 0) {
        notes.caution(
          `MySQL will refuse while other tables reference it: ${incoming.map((i) => `${i.table} (${i.fk.name})`).join(', ')}. Drop those foreign keys first.`,
        );
      }
      return result(`DROP TABLE ${tableRef(schema, table.name)}`, null);
    }

    case 'addColumn': {
      const table = resolveTable(schema, change.table);
      const column = change.column;
      assertNewColumnName(table, column.name);
      const sql = `ALTER TABLE ${tableRef(schema, table.name)} ADD COLUMN ${renderColumn(column)}${renderPosition(table, change.position)}`;
      notes.info(`Adds ${column.name} (${formatDataType(column.type)}) to ${table.name}.`);
      if (hasRows(table)) {
        if (column.default.kind === 'none' && !column.nullable && !column.autoIncrement) {
          notes.caution(
            `Existing rows get the type's implicit default (0, an empty string, or a zero date, which strict mode may refuse), because the column is NOT NULL without a default.`,
          );
        } else if (column.default.kind !== 'none' && column.default.kind !== 'null') {
          notes.info('Existing rows get the default value.');
        } else {
          notes.info('Existing rows get NULL.');
        }
      }
      if (column.autoIncrement) {
        notes.caution(
          'MySQL refuses an AUTO_INCREMENT column that is not indexed: add it as (or to the start of) a key straight after, or this fails.',
        );
      }
      return result(sql, table.name);
    }

    case 'modifyColumn': {
      const table = resolveTable(schema, change.table);
      const current = resolveColumn(table, change.column);
      if (current.generated)
        fail(`${current.name} is a generated column; JARVIS cannot edit generated columns.`);
      const next: ColumnDefinition = { ...change.definition };
      const renamed = next.name !== current.name;
      if (renamed) assertNewColumnName(table, next.name, current);
      const before = columnDefinitionFromInfo(current);
      const nextSpec = mysqlTypeSpec(next.type.name);
      // A MODIFY restates the whole column: keep the current character set and
      // collation unless the request sets them, or MySQL would reset them silently.
      const kept = context.columnCollations?.[current.name];
      // Restating the table's own default would make SHOW CREATE TABLE spell it out.
      if (
        nextSpec?.text &&
        !next.charset &&
        !next.collation &&
        kept?.collation &&
        kept.collation !== table.collation
      ) {
        next.charset = kept.charset;
        next.collation = kept.collation;
      }
      const position = renderPosition(table, change.position, current);
      const sql = renamed
        ? `ALTER TABLE ${tableRef(schema, table.name)} CHANGE COLUMN ${q(current.name)} ${renderColumn(next)}${position}`
        : `ALTER TABLE ${tableRef(schema, table.name)} MODIFY COLUMN ${renderColumn(next)}${position}`;

      const old = before.definition;
      const typeEffect = describeTypeChange(old.type, next.type);
      if (typeEffect) {
        if (typeEffect.lossy && hasRows(table)) notes.destructive(typeEffect.message);
        else notes.info(typeEffect.message);
        if (hasRows(table)) {
          notes.caution(
            `Changing the type usually makes MySQL copy ${rowsText(table)}; large tables take a while and writes wait meanwhile.`,
          );
        }
        const inForeignKey =
          table.foreignKeys.some((fk) => fk.columns.some((c) => sameName(c, current.name))) ||
          incomingForeignKeys(schema, table).some((i) =>
            i.fk.referencedColumns.some((c) => sameName(c, current.name)),
          );
        if (inForeignKey) {
          notes.caution(
            `${current.name} is part of a foreign key: MySQL refuses type changes that make the two sides incompatible.`,
          );
        }
      }
      if (old.nullable && !next.nullable) {
        notes.caution(
          `Makes ${current.name} NOT NULL. If any row holds NULL, the change fails in strict mode, or those values become the type's implicit default (0, an empty string…) otherwise.`,
        );
      } else if (!old.nullable && next.nullable) {
        notes.info(`${current.name} will accept NULL.`);
      }
      if (JSON.stringify(old.default) !== JSON.stringify(next.default)) {
        notes.info(
          'The new default applies to rows inserted from now on; existing values are not changed.',
        );
      }
      for (const warning of before.warnings) notes.caution(warning);
      if (kept && nextSpec?.text && (change.definition.charset || change.definition.collation)) {
        const target = change.definition.collation ?? change.definition.charset;
        if (target !== kept.collation && target !== kept.charset) {
          notes.caution(
            `Changes the collation${kept.collation ? ` from ${kept.collation}` : ''}: values are converted, comparisons and sorting change, and a unique index may then find duplicates and make the change fail.`,
          );
        }
      }
      if (!old.autoIncrement && next.autoIncrement) {
        notes.caution(
          'AUTO_INCREMENT needs the column to be the first column of an index; otherwise MySQL refuses.',
        );
      }
      if (old.autoIncrement && !next.autoIncrement)
        notes.info('New rows will no longer get numbers automatically.');
      if (renamed) {
        notes.caution(
          `Renames ${current.name} to ${next.name}. Indexes and foreign keys follow the new name.`,
        );
        referenceWarning(schema, table, `the column ${current.name}`, notes);
      }
      if (change.position.kind !== 'default')
        notes.info('Moves the column; this rewrites the table.');
      if (notes.items.length === 0)
        notes.info(`Restates ${current.name} as it is; nothing changes.`);
      return result(sql, table.name);
    }

    case 'renameColumn': {
      const table = resolveTable(schema, change.table);
      const column = resolveColumn(table, change.column);
      if (change.newName === column.name) fail('The new name is the same as the current one.');
      assertNewColumnName(table, change.newName, column);
      notes.info(
        `Renames ${column.name} to ${change.newName}; its data, indexes and foreign keys are kept.`,
      );
      referenceWarning(schema, table, `the column ${column.name}`, notes);
      return result(
        `ALTER TABLE ${tableRef(schema, table.name)} RENAME COLUMN ${q(column.name)} TO ${q(change.newName)}`,
        table.name,
      );
    }

    case 'dropColumn': {
      const table = resolveTable(schema, change.table);
      const column = resolveColumn(table, change.column);
      if (table.columns.length === 1)
        fail(`${column.name} is the only column of ${table.name}; drop the table instead.`);
      notes.destructive(
        `Permanently deletes ${column.name} and its values in ${rowsText(table)}. This cannot be undone.`,
      );
      if (column.isPrimaryKey) {
        notes.destructive(
          `${column.name} is part of the primary key, which changes${table.primaryKey.length === 1 ? ' to none' : ''}.`,
        );
      }
      for (const index of table.indexes) {
        if (index.primary || !index.columns.some((c) => c.name && sameName(c.name, column.name)))
          continue;
        notes.caution(
          index.columns.length === 1
            ? `The index ${index.name} is dropped with it.`
            : `The index ${index.name} loses this column${index.unique ? ', so it may find duplicates and make the change fail' : ''}.`,
        );
      }
      const fks = table.foreignKeys.filter((fk) =>
        fk.columns.some((c) => sameName(c, column.name)),
      );
      const incoming = incomingForeignKeys(schema, table).filter((i) =>
        i.fk.referencedColumns.some((c) => sameName(c, column.name)),
      );
      if (fks.length > 0 || incoming.length > 0) {
        notes.caution(
          `MySQL will refuse while foreign keys use this column: ${[...fks.map((fk) => fk.name), ...incoming.map((i) => `${i.fk.name} (from ${i.table})`)].join(', ')}. Drop them first.`,
        );
      }
      const checks = table.checks.filter((c) => c.clause.includes(`\`${column.name}\``));
      if (checks.length > 0) {
        notes.caution(
          `CHECK constraints mention it (${checks.map((c) => c.name).join(', ')}); MySQL refuses until they are dropped.`,
        );
      }
      referenceWarning(schema, table, `the column ${column.name}`, notes);
      return result(
        `ALTER TABLE ${tableRef(schema, table.name)} DROP COLUMN ${q(column.name)}`,
        table.name,
      );
    }

    case 'setPrimaryKey': {
      const table = resolveTable(schema, change.table);
      const parts = renderParts(table, change.columns, 'primary');
      const columns = change.columns.map((p) => resolveColumn(table, p.column));
      const existing = table.indexes.find((i) => i.primary);
      const ref = tableRef(schema, table.name);
      if (existing) {
        notes.caution(
          `Replaces the current primary key (${existing.columns.map((c) => c.name).join(', ')}).`,
        );
        const needs = foreignKeysNeeding(schema, table, existing);
        if (needs.length > 0) {
          notes.caution(
            `The current key backs foreign keys ${needs.join(', ')}; MySQL refuses unless another index covers them.`,
          );
        }
      }
      if (hasRows(table)) {
        notes.caution('Fails if any rows share the same key values, or hold NULL in them.');
        notes.caution(
          `Rebuilding the primary key copies ${rowsText(table)}; large tables take a while.`,
        );
      }
      const nullable = columns.filter((c) => c.nullable).map((c) => c.name);
      if (nullable.length > 0) notes.caution(`${nullable.join(', ')} will become NOT NULL.`);
      const auto = table.columns.find((c) => c.autoIncrement);
      if (
        auto &&
        !sameName(columns[0]!.name, auto.name) &&
        !table.indexes.some(
          (i) => !i.primary && i.columns[0]?.name && sameName(i.columns[0].name, auto.name),
        )
      ) {
        notes.caution(
          `${auto.name} is AUTO_INCREMENT and must stay the first column of a key; MySQL refuses this key otherwise.`,
        );
      }
      return result(
        existing
          ? `ALTER TABLE ${ref} DROP PRIMARY KEY, ADD PRIMARY KEY (${parts})`
          : `ALTER TABLE ${ref} ADD PRIMARY KEY (${parts})`,
        table.name,
      );
    }

    case 'dropPrimaryKey': {
      const table = resolveTable(schema, change.table);
      const existing = table.indexes.find((i) => i.primary);
      if (!existing) fail(`${table.name} has no primary key.`);
      notes.caution(
        `Removes the primary key (${existing!.columns.map((c) => c.name).join(', ')}). Rows can then no longer be told apart reliably, and JARVIS cannot edit them by key. The data itself is kept.`,
      );
      const auto = table.columns.find((c) => c.autoIncrement);
      if (
        auto &&
        !table.indexes.some(
          (i) => !i.primary && i.columns[0]?.name && sameName(i.columns[0].name, auto.name),
        )
      ) {
        notes.caution(
          `${auto.name} is AUTO_INCREMENT and needs a key: MySQL will refuse. Remove AUTO_INCREMENT first or index it.`,
        );
      }
      const needs = foreignKeysNeeding(schema, table, existing!);
      if (needs.length > 0)
        notes.caution(`MySQL will refuse: the key backs foreign keys ${needs.join(', ')}.`);
      return result(`ALTER TABLE ${tableRef(schema, table.name)} DROP PRIMARY KEY`, table.name);
    }

    case 'addIndex': {
      const table = resolveTable(schema, change.table);
      if (change.name) {
        if (sameName(change.name, 'PRIMARY')) fail('PRIMARY is reserved for the primary key.');
        const clash = table.indexes.find((i) => sameName(i.name, change.name!));
        if (clash)
          throw new AppError(
            'CONFLICT',
            `${table.name} already has an index named "${clash.name}".`,
          );
      }
      const parts = renderParts(table, change.columns, change.indexKind);
      const keyword = { index: 'INDEX', unique: 'UNIQUE INDEX', fulltext: 'FULLTEXT INDEX' }[
        change.indexKind
      ];
      const name = change.name ? ` ${q(change.name)}` : '';
      const what = { index: 'an index', unique: 'a unique index', fulltext: 'a full-text index' }[
        change.indexKind
      ];
      notes.info(
        `Adds ${what} on ${change.columns.map((c) => c.column).join(', ')}${change.name ? '' : '; MySQL names it after the first column'}.`,
      );
      if (change.indexKind === 'unique' && hasRows(table)) {
        notes.caution(
          'Fails if existing rows already share the same values (rows with NULL in these columns do not count).',
        );
      }
      if (hasRows(table))
        notes.info(`Building it reads ${rowsText(table)}; on large tables this takes a while.`);
      return result(
        `ALTER TABLE ${tableRef(schema, table.name)} ADD ${keyword}${name} (${parts})`,
        table.name,
      );
    }

    case 'dropIndex': {
      const table = resolveTable(schema, change.table);
      const index = resolveIndex(table, change.name);
      if (index.primary) fail('Use “Drop primary key” to remove the primary key.');
      notes.info(
        `Removes the index ${index.name}; queries that used it may get slower. No data is deleted.`,
      );
      if (index.unique) notes.caution('The columns will accept duplicate values from now on.');
      const needs = foreignKeysNeeding(schema, table, index);
      if (needs.length > 0) {
        notes.caution(
          `MySQL will refuse: the index is needed by foreign key ${needs.join(', ')}. Drop the foreign key first, or add another index on the same columns.`,
        );
      }
      return result(
        `ALTER TABLE ${tableRef(schema, table.name)} DROP INDEX ${q(index.name)}`,
        table.name,
      );
    }

    case 'addForeignKey': {
      const table = resolveTable(schema, change.table);
      const parent = resolveTable(schema, change.referencedTable);
      if (change.columns.length !== change.referencedColumns.length) {
        fail('Choose as many referenced columns as foreign-key columns.');
      }
      const columns = change.columns.map((c) => resolveColumn(table, c));
      const referenced = change.referencedColumns.map((c) => resolveColumn(parent, c));
      if (new Set(columns).size !== columns.length) fail('A column is listed twice.');
      if (change.name) {
        const clash = schema.tables
          .flatMap((t) => t.foreignKeys)
          .find((fk) => sameName(fk.name, change.name!));
        if (clash)
          throw new AppError(
            'CONFLICT',
            `${schema.database} already has a foreign key named "${clash.name}".`,
          );
      }
      if (
        !parent.indexes.some((i) =>
          covers(
            i,
            referenced.map((c) => c.name),
          ),
        )
      ) {
        fail(
          `${parent.name} has no index starting with ${referenced.map((c) => c.name).join(', ')}; MySQL needs one on the referenced columns (usually its primary key or a unique key).`,
        );
      }
      if (
        (change.onDelete === 'SET NULL' || change.onUpdate === 'SET NULL') &&
        columns.some((c) => !c.nullable)
      ) {
        fail(
          `SET NULL needs nullable columns, and ${columns
            .filter((c) => !c.nullable)
            .map((c) => c.name)
            .join(', ')} is NOT NULL.`,
        );
      }
      columns.forEach((column, i) => {
        const target = referenced[i]!;
        if (column.columnType.toLowerCase() !== target.columnType.toLowerCase()) {
          notes.caution(
            `${column.name} is ${column.columnType} but ${parent.name}.${target.name} is ${target.columnType}; MySQL refuses unless the types are compatible (same integer size and sign, same character set).`,
          );
        }
      });
      const name = change.name ? `CONSTRAINT ${q(change.name)} ` : '';
      notes.info(
        `Links ${table.name} (${columns.map((c) => c.name).join(', ')}) to ${parent.name} (${referenced.map((c) => c.name).join(', ')}); MySQL then rejects values with no matching row in ${parent.name}.`,
      );
      if (hasRows(table))
        notes.caution(
          'Fails if existing rows hold values that have no matching row in the referenced table.',
        );
      if (
        !table.indexes.some((i) =>
          covers(
            i,
            columns.map((c) => c.name),
          ),
        )
      ) {
        notes.info(`MySQL also creates an index on ${columns.map((c) => c.name).join(', ')}.`);
      }
      if (change.onDelete === 'CASCADE') {
        notes.caution(
          `ON DELETE CASCADE: deleting a row in ${parent.name} also deletes its rows here.`,
        );
      }
      if (change.onDelete === 'SET NULL' || change.onUpdate === 'SET NULL') {
        notes.info(
          `SET NULL: rows here lose their link (become NULL) when the ${parent.name} row is ${change.onDelete === 'SET NULL' ? 'deleted' : 'changed'}.`,
        );
      }
      if (table.engine && table.engine.toLowerCase() !== 'innodb') {
        notes.caution(`${table.name} uses ${table.engine}, which does not enforce foreign keys.`);
      }
      return result(
        `ALTER TABLE ${tableRef(schema, table.name)} ADD ${name}FOREIGN KEY (${list(columns.map((c) => c.name))}) REFERENCES ${tableRef(schema, parent.name)} (${list(referenced.map((c) => c.name))}) ON DELETE ${change.onDelete} ON UPDATE ${change.onUpdate}`,
        table.name,
      );
    }

    case 'dropForeignKey': {
      const table = resolveTable(schema, change.table);
      const fk =
        table.foreignKeys.find((f) => f.name === change.name) ??
        table.foreignKeys.find((f) => sameName(f.name, change.name));
      if (!fk) throw AppError.notFound(`No foreign key named "${change.name}" on ${table.name}`);
      notes.caution(
        `Stops MySQL enforcing the link from ${table.name} (${fk.columns.join(', ')}) to ${fk.referencedTable}: rows may then point at missing rows${fk.onDelete === 'CASCADE' ? ', and deletes no longer cascade' : ''}. The index on the columns is kept.`,
      );
      return result(
        `ALTER TABLE ${tableRef(schema, table.name)} DROP FOREIGN KEY ${q(fk.name)}`,
        table.name,
      );
    }

    case 'dropCheck': {
      const table = resolveTable(schema, change.table);
      const check =
        table.checks.find((c) => c.name === change.name) ??
        table.checks.find((c) => sameName(c.name, change.name));
      if (!check)
        throw AppError.notFound(`No CHECK constraint named "${change.name}" on ${table.name}`);
      notes.caution(
        `Stops MySQL checking ${check.clause} on new and changed rows. Existing data is not affected.`,
      );
      return result(
        `ALTER TABLE ${tableRef(schema, table.name)} DROP CHECK ${q(check.name)}`,
        table.name,
      );
    }
  }
}
