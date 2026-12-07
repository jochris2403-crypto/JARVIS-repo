import {
  formatPgDataType,
  isPgSystemSchema,
  parsePgFormatType,
  pgDataTypeIssue,
  pgTypeSpec,
  type ManagePreview,
  type ManageRisk,
  type ParsedPgManageOperation,
  type PgColumnDefault,
  type PgColumnDefinition,
  type PgColumnInfo,
  type PgDataType,
  type PgIndexInfo,
  type PgManagedSchema,
  type PgSchemaObjects,
  type PgTableInfo,
  type PgViewInfo,
} from '@jarvis/shared';
import { AppError } from '../errors/app-error.js';

/*
 * PostgreSQL DDL planning: a structured request plus what the database holds
 * becomes the exact statements to run, their risk and consequences. Pure: the
 * service reads the catalogs and runs the statements (in one transaction unless
 * `transactional` is false). Names are matched exactly and always written quoted;
 * literals are standard strings (the service turns standard_conforming_strings on);
 * the little user-written SQL there is passes the checks below first.
 */

export interface PgPlanContext {
  /** The connection's database. */
  database: string;
  currentUser: string;
  /** `server_version_num`, e.g. 170002. */
  serverVersion: number;
  schemas: readonly PgManagedSchema[];
  roles: readonly string[];
  /** Objects of the schema the operation addresses; null for schema-level actions. */
  objects: PgSchemaObjects | null;
  /** Objects of a foreign key's referenced schema when it is another one. */
  referenced?: PgSchemaObjects | null;
}

export interface PgPlan extends ManagePreview {
  /** The object the change leaves behind (or removed). */
  name: string;
  /** False for statements PostgreSQL refuses inside a transaction (CONCURRENTLY). */
  transactional: boolean;
}

type Op<A extends ParsedPgManageOperation['action']> = Extract<
  ParsedPgManageOperation,
  { action: A }
>;

// ---------------------------------------------------------------------------
// Quoting
// ---------------------------------------------------------------------------

/** `"name"`: PostgreSQL's identifier quoting. */
export const pgIdent = (name: string) => `"${name.replace(/"/g, '""')}"`;
/** `"schema"."name"`. */
export const pgQualified = (schema: string, name: string) => `${pgIdent(schema)}.${pgIdent(name)}`;
/** A standard string literal: only `'` is special (standard_conforming_strings is on). */
export const pgLiteral = (value: string) => {
  if (value.includes('\0')) throw bad('Text cannot contain NUL characters.');
  return `'${value.replace(/'/g, "''")}'`;
};

/**
 * Dollar quotes for a body: `$body$`, else `$body_1$`, `$body_2$`… — the first tag
 * that cannot end the body early (it must not occur in the body, nor be formed by
 * the body's end and the closing tag).
 */
export function dollarQuote(body: string): string {
  for (let i = 0; ; i++) {
    const tag = i === 0 ? '$body$' : `$body_${i}$`;
    const whole = `${tag}${body}${tag}`;
    if (whole.indexOf(tag, 1) === tag.length + body.length) return whole;
  }
}

const plural = (n: number, one: string, many = `${one}s`) =>
  `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
const list = (names: readonly string[]) => names.join(', ');
const idents = (names: readonly string[]) => names.map(pgIdent).join(', ');

function bad(message: string): AppError {
  return new AppError('VALIDATION_FAILED', message);
}
function conflict(message: string): AppError {
  return new AppError('CONFLICT', message);
}
function notFound(message: string): AppError {
  return AppError.notFound(message);
}

// ---------------------------------------------------------------------------
// User-written SQL
// ---------------------------------------------------------------------------

export interface PgMasked {
  /** The text with comments, strings, quoted names and dollar-quoted bodies blanked. */
  code: string;
  /** A `;` separates two statements. */
  multiple: boolean;
  /** Why the text cannot be read (an unterminated quote or comment), or null. */
  error: string | null;
}

/**
 * Blanks out what PostgreSQL's lexer treats as not code: `--` and nested `/* *\/`
 * comments, `'…'` strings (`E'…'` with backslash escapes), `"…"` names and
 * `$tag$…$tag$` bodies. Not MySQL's masker: `#` and backticks mean other things here.
 */
export function maskPgSql(sql: string): PgMasked {
  let code = '';
  let i = 0;
  let sawTerminator = false;
  let multiple = false;
  let error: string | null = null;
  const emit = (text: string) => {
    if (sawTerminator && text.trim() !== '') multiple = true;
    code += text;
  };
  while (i < sql.length) {
    const ch = sql[i]!;
    const next = sql[i + 1];
    if (ch === '-' && next === '-') {
      while (i < sql.length && sql[i] !== '\n') i++;
      code += ' ';
    } else if (ch === '/' && next === '*') {
      let depth = 1;
      i += 2;
      while (i < sql.length && depth > 0) {
        if (sql[i] === '/' && sql[i + 1] === '*') {
          depth++;
          i += 2;
        } else if (sql[i] === '*' && sql[i + 1] === '/') {
          depth--;
          i += 2;
        } else i++;
      }
      if (depth > 0) error ??= 'A /* comment is not closed.';
      code += ' ';
    } else if (ch === "'") {
      const escapes = /[eE]$/.test(code) && !/[A-Za-z0-9_$][eE]$/.test(code);
      let j = i + 1;
      let closed = false;
      while (j < sql.length) {
        if (escapes && sql[j] === '\\') j += 2;
        else if (sql[j] === "'" && sql[j + 1] === "'") j += 2;
        else if (sql[j] === "'") {
          closed = true;
          break;
        } else j++;
      }
      if (!closed) error ??= 'A quoted string is not closed.';
      emit(" '' ");
      i = j + 1;
    } else if (ch === '"') {
      let j = i + 1;
      let closed = false;
      while (j < sql.length) {
        if (sql[j] === '"' && sql[j + 1] === '"') j += 2;
        else if (sql[j] === '"') {
          closed = true;
          break;
        } else j++;
      }
      if (!closed) error ??= 'A quoted name is not closed.';
      emit(' "" ');
      i = j + 1;
    } else if (ch === '$' && !/[A-Za-z0-9_$]$/.test(code)) {
      const tag = /^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sql.slice(i))?.[0];
      if (tag) {
        const end = sql.indexOf(tag, i + tag.length);
        if (end === -1) error ??= `The ${tag} quoted text is not closed.`;
        emit(' $$ ');
        i = end === -1 ? sql.length : end + tag.length;
      } else {
        emit(ch);
        i++;
      }
    } else if (ch === ';') {
      sawTerminator = true;
      code += ' ';
      i++;
    } else {
      emit(ch);
      i++;
    }
  }
  return { code, multiple, error };
}

const VIEW_STARTS = new Set(['SELECT', 'WITH', 'VALUES', 'TABLE']);
const VIEW_FORBIDDEN = ['INSERT', 'UPDATE', 'DELETE', 'MERGE', 'INTO', 'COPY', 'CALL'];

/**
 * A view's query must be exactly one read-only SELECT (WITH … SELECT, VALUES or
 * TABLE). It is the only user-written SQL in a view definition. Writing CTEs,
 * SELECT … INTO and locking clauses are refused.
 */
export function validatePgSelect(select: string): string {
  const sql = select.replace(/[\s;]+$/, '').trim();
  const { code, multiple, error } = maskPgSql(sql);
  if (error) throw bad(error);
  const words: string[] = code.toUpperCase().match(/[A-Z_][A-Z0-9_$]*/g) ?? [];
  if (words.length === 0) throw bad('Enter the SELECT statement the view shows.');
  if (multiple) {
    throw bad('A view is defined by exactly one SELECT statement; remove the other statements.');
  }
  if (!VIEW_STARTS.has(words[0]!)) {
    throw bad(`A view must be defined by a read-only SELECT, not ${words[0]}.`);
  }
  const forbidden = VIEW_FORBIDDEN.find((w) => words.includes(w));
  if (forbidden) {
    throw bad(
      `A view must only read: ${forbidden} is not allowed in its SELECT (quote a column of that name as "${forbidden.toLowerCase()}").`,
    );
  }
  return sql;
}

/**
 * A user-written boolean expression (CHECK, partial-index WHERE, trigger WHEN),
 * placed inside parentheses JARVIS writes. To keep it inside them it may hold only
 * code, plain `'…'` strings and `"…"` names, with balanced parentheses: no `;`,
 * comments, dollar quotes, backslashes or prefixed strings (E'…', U&'…').
 */
export function validatePgExpression(expression: string, what: string): string {
  const text = expression.trim();
  if (text === '') throw bad(`Enter the ${what}.`);
  let depth = 0;
  let i = 0;
  while (i < text.length) {
    const ch = text[i]!;
    const next = text[i + 1];
    if (ch === "'") {
      if (i > 0 && /[A-Za-z0-9_&]/.test(text[i - 1]!)) {
        throw bad(`In the ${what}, write strings as plain '…' literals (no E'…' or U&'…').`);
      }
      let j = i + 1;
      for (;;) {
        if (j >= text.length) throw bad(`A quoted string in the ${what} is not closed.`);
        if (text[j] === "'" && text[j + 1] === "'") j += 2;
        else if (text[j] === "'") break;
        else j++;
      }
      i = j + 1;
      continue;
    }
    if (ch === '"') {
      let j = i + 1;
      for (;;) {
        if (j >= text.length) throw bad(`A quoted name in the ${what} is not closed.`);
        if (text[j] === '"' && text[j + 1] === '"') j += 2;
        else if (text[j] === '"') break;
        else j++;
      }
      i = j + 1;
      continue;
    }
    if (ch === ';') throw bad(`The ${what} is one expression: remove the semicolon.`);
    if ((ch === '-' && next === '-') || (ch === '/' && next === '*'))
      throw bad(`Remove the comment from the ${what}.`);
    if (ch === '$') throw bad(`The ${what} cannot contain $ (dollar quotes or parameters).`);
    if (ch === '\\') throw bad(`The ${what} cannot contain a backslash outside a string.`);
    if (ch === '(') depth++;
    if (ch === ')') {
      depth--;
      if (depth < 0) throw bad(`The ${what} has a ) without a matching (.`);
    }
    i++;
  }
  if (depth !== 0) throw bad(`The ${what} has a ( without a matching ).`);
  return text;
}

// ---------------------------------------------------------------------------
// Types, defaults and columns
// ---------------------------------------------------------------------------

const INTEGER_TYPES = new Set(['smallint', 'integer', 'bigint']);
const SERIAL_BASE: Record<string, string> = {
  smallserial: 'smallint',
  serial: 'integer',
  bigserial: 'bigint',
};

/** The type as SQL, with enum types and domains resolved in the schema and qualified. */
export function pgTypeSql(
  type: PgDataType,
  objects: PgSchemaObjects,
  forNewColumn: boolean,
): string {
  const issue = pgDataTypeIssue(type);
  if (issue) throw bad(issue);
  if (type.custom) {
    const known =
      objects.enums.some((e) => e.name === type.name) ||
      objects.domains.some((d) => d.name === type.name);
    if (!known) throw notFound(`No enum type or domain named "${type.name}" in ${objects.schema}.`);
    return `${pgQualified(objects.schema, type.name)}${type.array ? '[]' : ''}`;
  }
  const spec = pgTypeSpec(type.name)!;
  if (spec.serial && !forNewColumn) {
    throw bad(
      `${spec.name} only creates new columns (it is an integer with a sequence). Change the type to ${SERIAL_BASE[spec.name]} and make it an identity instead.`,
    );
  }
  return formatPgDataType({ ...type, name: spec.name });
}

const TEMPORAL_DEFAULT: Record<string, readonly string[]> = {
  'now()': ['date', 'timestamp', 'timestamptz'],
  CURRENT_TIMESTAMP: ['date', 'timestamp', 'timestamptz'],
  LOCALTIMESTAMP: ['date', 'timestamp', 'timestamptz'],
  CURRENT_DATE: ['date', 'timestamp', 'timestamptz'],
  CURRENT_TIME: ['time', 'timetz'],
  'gen_random_uuid()': ['uuid', 'text', 'varchar'],
};

/** The DEFAULT expression, or null for none. */
export function pgDefaultSql(
  def: PgColumnDefault,
  type: PgDataType | null,
  objects: PgSchemaObjects,
): string | null {
  switch (def.kind) {
    case 'none':
      return null;
    case 'null':
      return 'NULL';
    case 'value':
      return pgLiteral(def.value);
    case 'expression': {
      if (type) {
        const fits = TEMPORAL_DEFAULT[def.expression] ?? [];
        if (type.custom || type.array || !fits.includes(type.name)) {
          throw bad(`${def.expression} does not fit a ${formatPgDataType(type)} column.`);
        }
      }
      return def.expression;
    }
    case 'sequence': {
      if (!objects.sequences.some((s) => s.name === def.sequence)) {
        throw notFound(`No sequence named "${def.sequence}" in ${objects.schema}.`);
      }
      if (
        type &&
        (type.custom || type.array || !(INTEGER_TYPES.has(type.name) || type.name === 'numeric'))
      ) {
        throw bad('A sequence default needs an integer column.');
      }
      return `nextval(${pgLiteral(pgQualified(objects.schema, def.sequence))}::regclass)`;
    }
  }
}

function checkIdentity(column: PgColumnDefinition): void {
  if (column.identity === null) return;
  const t = column.type;
  if (t.custom || t.array || !INTEGER_TYPES.has(t.name)) {
    throw bad(`Identity columns must be smallint, integer or bigint ("${column.name}").`);
  }
  if (column.default.kind !== 'none') {
    throw bad(`An identity column cannot also have a default ("${column.name}").`);
  }
}

/** `"name" type [GENERATED … AS IDENTITY] [NOT NULL] [DEFAULT …]`. */
export function pgColumnSql(column: PgColumnDefinition, objects: PgSchemaObjects): string {
  const type = pgTypeSql(column.type, objects, true);
  checkIdentity(column);
  const spec = column.type.custom ? undefined : pgTypeSpec(column.type.name);
  if (spec?.serial && column.default.kind !== 'none') {
    throw bad(
      `${spec.name} columns take their default from their own sequence ("${column.name}").`,
    );
  }
  if (spec?.serial && column.identity) {
    throw bad(`Choose either ${spec.name} or an identity for "${column.name}", not both.`);
  }
  let sql = `${pgIdent(column.name)} ${type}`;
  if (column.identity) sql += ` GENERATED ${column.identity} AS IDENTITY`;
  if (!column.nullable || column.identity) sql += ' NOT NULL';
  const def = pgDefaultSql(column.default, column.type, objects);
  if (def !== null) sql += ` DEFAULT ${def}`;
  return sql;
}

const commentSql = (target: string, comment: string) =>
  `COMMENT ON ${target} IS ${comment === '' ? 'NULL' : pgLiteral(comment)}`;

// ---------------------------------------------------------------------------
// Lookups
// ---------------------------------------------------------------------------

function requireObjects(ctx: PgPlanContext, schema: string): PgSchemaObjects {
  if (isPgSystemSchema(schema)) {
    throw new AppError(
      'FORBIDDEN',
      `${schema} is a PostgreSQL system schema; JARVIS does not change it.`,
    );
  }
  if (!ctx.objects || ctx.objects.schema !== schema) {
    throw notFound(`No schema named "${schema}" in ${ctx.database}.`);
  }
  return ctx.objects;
}

function findTable(objects: PgSchemaObjects, name: string): PgTableInfo {
  const table = objects.tables.find((t) => t.name === name);
  if (!table) {
    const view = objects.views.find((v) => v.name === name);
    throw view
      ? bad(`${name} is a ${view.materialized ? 'materialized view' : 'view'}, not a table.`)
      : notFound(`No table named "${name}" in ${objects.schema}. Names are case-sensitive.`);
  }
  return table;
}

function findColumn(table: PgTableInfo, name: string): PgColumnInfo {
  const column = table.columns.find((c) => c.name === name);
  if (!column) throw notFound(`${table.name} has no column named "${name}".`);
  return column;
}

function findView(objects: PgSchemaObjects, name: string): PgViewInfo {
  const view = objects.views.find((v) => v.name === name);
  if (!view) throw notFound(`No view named "${name}" in ${objects.schema}.`);
  return view;
}

function allIndexes(objects: PgSchemaObjects): (PgIndexInfo & { table: string })[] {
  return [
    ...objects.tables.flatMap((t) => t.indexes.map((i) => ({ ...i, table: t.name }))),
    ...objects.views.flatMap((v) => v.indexes.map((i) => ({ ...i, table: v.name }))),
  ];
}

/** Tables, views, sequences and indexes share one namespace per schema. */
function assertRelationFree(objects: PgSchemaObjects, name: string, except?: string): void {
  if (name === except) return;
  const clash: [string, boolean][] = [
    ['table', objects.tables.some((t) => t.name === name)],
    ['view', objects.views.some((v) => v.name === name)],
    ['sequence', objects.sequences.some((s) => s.name === name)],
    ['index', allIndexes(objects).some((i) => i.name === name)],
  ];
  const found = clash.find(([, hit]) => hit);
  if (found) throw conflict(`A ${found[0]} named "${name}" already exists in ${objects.schema}.`);
}

/** Types share a namespace with tables and views (each has a row type). */
function assertTypeFree(objects: PgSchemaObjects, name: string): void {
  if (objects.enums.some((e) => e.name === name) || objects.domains.some((d) => d.name === name)) {
    throw conflict(`A type named "${name}" already exists in ${objects.schema}.`);
  }
  if (objects.tables.some((t) => t.name === name) || objects.views.some((v) => v.name === name)) {
    throw conflict(
      `"${name}" is already the row type of a table or view in ${objects.schema}; choose another name.`,
    );
  }
}

function assertColumnsExist(table: PgTableInfo, columns: readonly string[]): void {
  for (const c of columns) findColumn(table, c);
  const dupe = columns.find((c, i) => columns.indexOf(c) !== i);
  if (dupe) throw bad(`"${dupe}" is listed twice.`);
}

function assertConstraintFree(
  objects: PgSchemaObjects,
  table: PgTableInfo,
  name: string | null,
): void {
  if (name === null) return;
  if (table.constraints.some((c) => c.name === name)) {
    throw conflict(`${table.name} already has a constraint named "${name}".`);
  }
  // Unique and primary-key constraints create an index of the same name.
  assertRelationFree(objects, name);
}

function caseNote(name: string): string | null {
  return /[A-Z]/.test(name) || !/^[a-z_][a-z0-9_$]*$/.test(name)
    ? `The name "${name}" has capitals or special characters, so SQL must always quote it ("${name}").`
    : null;
}

const notes = (...items: (string | null | false | undefined)[]) =>
  items.filter((s): s is string => typeof s === 'string' && s !== '');

function plan(
  ctx: PgPlanContext,
  database: string,
  name: string,
  risk: ManageRisk,
  summary: string,
  statements: string[],
  consequences: string[],
  options: { typedConfirmation?: string | null; transactional?: boolean } = {},
): PgPlan {
  void ctx;
  return {
    action: '',
    statements,
    risk,
    summary,
    consequences,
    typedConfirmation: options.typedConfirmation ?? null,
    database,
    name,
    transactional: options.transactional ?? true,
  };
}

const LOCK_NOTE =
  'The table is locked while this runs: other sessions wait (JARVIS gives up after 30 seconds of waiting for the lock).';
const REWRITE_NOTE =
  'PostgreSQL rewrites the whole table for this, holding an exclusive lock: on a large table that takes a while and needs as much free disk as the table.';
const DEPENDENTS_NOTE =
  'Without CASCADE, PostgreSQL refuses if views, foreign keys or other objects depend on it.';
const CASCADE_NOTE =
  'CASCADE also drops every object that depends on it (views, foreign keys, defaults, triggers), in any schema.';

// ---------------------------------------------------------------------------
// The planner
// ---------------------------------------------------------------------------

export function planPgChange(op: ParsedPgManageOperation, ctx: PgPlanContext): PgPlan {
  const result = planInner(op, ctx);
  return { ...result, action: op.action };
}

function planInner(op: ParsedPgManageOperation, ctx: PgPlanContext): PgPlan {
  switch (op.action) {
    case 'createSchema':
      return planCreateSchema(op, ctx);
    case 'renameSchema':
      return planRenameSchema(op, ctx);
    case 'dropSchema':
      return planDropSchema(op, ctx);
    case 'pgCreateTable':
      return planCreateTable(op, ctx);
    case 'pgRenameTable':
      return planRenameTable(op, ctx);
    case 'pgSetTableComment': {
      const objects = requireObjects(ctx, op.database);
      const table = findTable(objects, op.table);
      return plan(
        ctx,
        op.database,
        table.name,
        'safe',
        `Set the comment of ${table.name}.`,
        [commentSql(`TABLE ${pgQualified(objects.schema, table.name)}`, op.comment)],
        [],
      );
    }
    case 'pgDropTable':
      return planDropTable(op, ctx);
    case 'pgTruncateTable':
      return planTruncate(op, ctx);
    case 'pgCopyTable':
      return planCopyTable(op, ctx);
    case 'pgAddColumn':
      return planAddColumn(op, ctx);
    case 'pgAlterColumn':
      return planAlterColumn(op, ctx);
    case 'pgDropColumn':
      return planDropColumn(op, ctx);
    case 'pgSetPrimaryKey':
      return planSetPrimaryKey(op, ctx);
    case 'pgAddUnique':
      return planAddUnique(op, ctx);
    case 'pgAddCheck':
      return planAddCheck(op, ctx);
    case 'pgAddForeignKey':
      return planAddForeignKey(op, ctx);
    case 'pgDropConstraint':
      return planDropConstraint(op, ctx);
    case 'pgCreateIndex':
      return planCreateIndex(op, ctx);
    case 'pgRenameIndex':
      return planRenameIndex(op, ctx);
    case 'pgDropIndex':
      return planDropIndex(op, ctx);
    case 'pgCreateView':
      return planCreateView(op, ctx);
    case 'pgCreateMaterializedView':
      return planCreateMaterializedView(op, ctx);
    case 'pgRefreshMaterializedView':
      return planRefresh(op, ctx);
    case 'pgRenameView':
      return planRenameView(op, ctx);
    case 'pgDropView':
      return planDropView(op, ctx);
    case 'pgCreateFunction':
      return planCreateFunction(op, ctx);
    case 'pgDropFunction':
      return planDropFunction(op, ctx);
    case 'pgCreateTrigger':
      return planCreateTrigger(op, ctx);
    case 'pgDropTrigger':
      return planDropTrigger(op, ctx);
    case 'pgCreateSequence':
      return planCreateSequence(op, ctx);
    case 'pgAlterSequence':
      return planAlterSequence(op, ctx);
    case 'pgDropSequence':
      return planDropSequence(op, ctx);
    case 'pgCreateEnum':
      return planCreateEnum(op, ctx);
    case 'pgAddEnumValue':
      return planAddEnumValue(op, ctx);
    case 'pgRenameEnumValue':
      return planRenameEnumValue(op, ctx);
    case 'pgDropEnum':
      return planDropEnum(op, ctx);
  }
}

// Schemas -------------------------------------------------------------------

function findSchema(ctx: PgPlanContext, name: string): PgManagedSchema {
  const schema = ctx.schemas.find((s) => s.name === name);
  if (!schema)
    throw notFound(`No schema named "${name}" in ${ctx.database}. Names are case-sensitive.`);
  if (schema.system || isPgSystemSchema(name)) {
    throw new AppError(
      'FORBIDDEN',
      `${name} is a PostgreSQL system schema; JARVIS does not change it.`,
    );
  }
  return schema;
}

function assertNewSchemaName(ctx: PgPlanContext, name: string): void {
  if (/^pg_/i.test(name)) throw bad('Schema names starting with pg_ are reserved for PostgreSQL.');
  if (ctx.schemas.some((s) => s.name === name)) {
    throw conflict(`A schema named "${name}" already exists in ${ctx.database}.`);
  }
}

function planCreateSchema(op: Op<'createSchema'>, ctx: PgPlanContext): PgPlan {
  assertNewSchemaName(ctx, op.name);
  let sql = `CREATE SCHEMA ${pgIdent(op.name)}`;
  if (op.owner !== null) {
    if (!ctx.roles.includes(op.owner)) throw notFound(`No role named "${op.owner}".`);
    sql += ` AUTHORIZATION ${pgIdent(op.owner)}`;
  }
  return plan(
    ctx,
    op.name,
    op.name,
    'safe',
    `Create the schema ${op.name}${op.owner ? `, owned by ${op.owner}` : ''}.`,
    [sql],
    notes(
      op.owner && op.owner !== ctx.currentUser
        ? `${op.owner} will own it; ${ctx.currentUser} can create objects in it only if ${op.owner} grants that (or ${ctx.currentUser} is a member of ${op.owner}).`
        : null,
      caseNote(op.name),
    ),
  );
}

function planRenameSchema(op: Op<'renameSchema'>, ctx: PgPlanContext): PgPlan {
  const schema = findSchema(ctx, op.name);
  if (op.newName === schema.name) throw bad('The new name is the same as the current one.');
  assertNewSchemaName(ctx, op.newName);
  return plan(
    ctx,
    op.newName,
    op.newName,
    'caution',
    `Rename the schema ${schema.name} to ${op.newName}.`,
    [`ALTER SCHEMA ${pgIdent(schema.name)} RENAME TO ${pgIdent(op.newName)}`],
    notes(
      `Queries, functions and search_path settings that name ${schema.name} stop finding it. Views and foreign keys follow the rename.`,
      schema.name === 'public'
        ? 'public is on the default search_path: unqualified names stop resolving to it.'
        : null,
      caseNote(op.newName),
    ),
  );
}

function planDropSchema(op: Op<'dropSchema'>, ctx: PgPlanContext): PgPlan {
  const schema = findSchema(ctx, op.name);
  const contents = [
    schema.tables && plural(schema.tables, 'table'),
    schema.views && plural(schema.views, 'view'),
    schema.materializedViews && plural(schema.materializedViews, 'materialized view'),
    schema.functions && plural(schema.functions, 'function'),
    schema.sequences && plural(schema.sequences, 'sequence'),
    schema.types && plural(schema.types, 'type'),
  ].filter((s): s is string => typeof s === 'string');
  if (contents.length > 0 && !op.cascade) {
    throw conflict(
      `${schema.name} is not empty (${list(contents)}). Drop with CASCADE to remove everything in it, or empty it first.`,
    );
  }
  return plan(
    ctx,
    schema.name,
    schema.name,
    'destructive',
    `Drop the schema ${schema.name}${op.cascade ? ' and everything in it' : ''}.`,
    [`DROP SCHEMA ${pgIdent(schema.name)}${op.cascade ? ' CASCADE' : ' RESTRICT'}`],
    notes(
      contents.length > 0
        ? `Every object in it is permanently deleted: ${list(contents)}, with all their rows.`
        : 'The schema is empty.',
      op.cascade
        ? 'CASCADE also drops objects in other schemas that depend on these (views, foreign keys, defaults).'
        : null,
      schema.name === 'public'
        ? 'public is the default schema of new objects for most clients.'
        : null,
    ),
    { typedConfirmation: schema.name },
  );
}

// Tables --------------------------------------------------------------------

function planCreateTable(op: Op<'pgCreateTable'>, ctx: PgPlanContext): PgPlan {
  const objects = requireObjects(ctx, op.database);
  assertRelationFree(objects, op.table);
  if (
    objects.enums.some((e) => e.name === op.table) ||
    objects.domains.some((d) => d.name === op.table)
  ) {
    throw conflict(`A type named "${op.table}" already exists in ${objects.schema}.`);
  }
  const names = op.columns.map((c) => c.name);
  const dupe = names.find((n, i) => names.indexOf(n) !== i);
  if (dupe) throw bad(`Two columns are named "${dupe}".`);
  for (const k of op.primaryKey) {
    if (!names.includes(k)) throw bad(`The primary key column "${k}" is not in the table.`);
  }
  if (new Set(op.primaryKey).size !== op.primaryKey.length)
    throw bad('A primary key column is listed twice.');
  const lines = op.columns.map((c) => `  ${pgColumnSql(c, objects)}`);
  if (op.primaryKey.length > 0) lines.push(`  PRIMARY KEY (${idents(op.primaryKey)})`);
  const target = pgQualified(objects.schema, op.table);
  const statements = [`CREATE TABLE ${target} (\n${lines.join(',\n')}\n)`];
  if (op.comment !== '') statements.push(commentSql(`TABLE ${target}`, op.comment));
  for (const c of op.columns) {
    if (c.comment !== '')
      statements.push(commentSql(`COLUMN ${target}.${pgIdent(c.name)}`, c.comment));
  }
  return plan(
    ctx,
    objects.schema,
    op.table,
    'safe',
    `Create the table ${op.table} in ${objects.schema} with ${plural(op.columns.length, 'column')}.`,
    statements,
    notes(
      op.primaryKey.length === 0
        ? 'The table has no primary key: rows cannot be told apart reliably, and the Data Explorer cannot edit them.'
        : null,
      caseNote(op.table),
      statements.length > 1 ? 'All statements run in one transaction.' : null,
    ),
  );
}

function planRenameTable(op: Op<'pgRenameTable'>, ctx: PgPlanContext): PgPlan {
  const objects = requireObjects(ctx, op.database);
  const table = findTable(objects, op.table);
  if (op.newName === table.name) throw bad('The new name is the same as the current one.');
  assertRelationFree(objects, op.newName);
  assertTypeFree(objects, op.newName);
  return plan(
    ctx,
    objects.schema,
    op.newName,
    'caution',
    `Rename the table ${table.name} to ${op.newName}.`,
    [`ALTER TABLE ${pgQualified(objects.schema, table.name)} RENAME TO ${pgIdent(op.newName)}`],
    notes(
      'Views, foreign keys, indexes and triggers follow the rename; queries and function bodies that name the table do not.',
      caseNote(op.newName),
    ),
  );
}

function planDropTable(op: Op<'pgDropTable'>, ctx: PgPlanContext): PgPlan {
  const objects = requireObjects(ctx, op.database);
  const table = findTable(objects, op.table);
  const others = table.referencedBy.filter((r) => r !== `${objects.schema}.${table.name}`);
  return plan(
    ctx,
    objects.schema,
    table.name,
    'destructive',
    `Drop the table ${table.name} and all its rows.`,
    [`DROP TABLE ${pgQualified(objects.schema, table.name)}${op.cascade ? ' CASCADE' : ''}`],
    notes(
      `Every row${table.rowEstimate ? ` (about ${plural(Math.round(table.rowEstimate), 'row')})` : ''}, index, constraint and trigger of ${table.name} is permanently deleted.`,
      others.length > 0
        ? op.cascade
          ? `CASCADE drops the foreign keys of ${list(others)} that reference it (their rows stay).`
          : `${list(others)} ${others.length === 1 ? 'has a foreign key' : 'have foreign keys'} to it: PostgreSQL refuses without CASCADE.`
        : null,
      op.cascade ? CASCADE_NOTE : DEPENDENTS_NOTE,
    ),
    { typedConfirmation: table.name },
  );
}

function planTruncate(op: Op<'pgTruncateTable'>, ctx: PgPlanContext): PgPlan {
  const objects = requireObjects(ctx, op.database);
  const table = findTable(objects, op.table);
  const others = table.referencedBy.filter((r) => r !== `${objects.schema}.${table.name}`);
  if (others.length > 0 && !op.cascade) {
    throw conflict(
      `${list(others)} ${others.length === 1 ? 'has a foreign key' : 'have foreign keys'} to ${table.name}, so PostgreSQL will not truncate it alone. Choose CASCADE to empty ${others.length === 1 ? 'that table' : 'those tables'} too.`,
    );
  }
  const hasSequences = table.columns.some(
    (c) => c.identity !== null || /^nextval\(/.test(c.default ?? ''),
  );
  return plan(
    ctx,
    objects.schema,
    table.name,
    'destructive',
    `Delete every row of ${table.name}.`,
    [
      `TRUNCATE TABLE ${pgQualified(objects.schema, table.name)}${op.restartIdentity ? ' RESTART IDENTITY' : ''}${op.cascade ? ' CASCADE' : ''}`,
    ],
    notes(
      `All rows${table.rowEstimate ? ` (about ${plural(Math.round(table.rowEstimate), 'row')})` : ''} are removed at once. ON DELETE triggers do not fire.`,
      op.cascade
        ? others.length > 0
          ? `CASCADE also empties ${list(others)} (and tables that reference those).`
          : 'CASCADE also empties any table that references it.'
        : null,
      hasSequences
        ? op.restartIdentity
          ? 'Identity and serial counters start again from their first value.'
          : 'Identity and serial counters keep counting from where they are (choose RESTART IDENTITY to reset them).'
        : null,
      'TRUNCATE is transactional in PostgreSQL, but JARVIS commits it at once.',
    ),
    { typedConfirmation: table.name },
  );
}

function planCopyTable(op: Op<'pgCopyTable'>, ctx: PgPlanContext): PgPlan {
  const objects = requireObjects(ctx, op.database);
  const table = findTable(objects, op.table);
  assertRelationFree(objects, op.newName);
  assertTypeFree(objects, op.newName);
  const source = pgQualified(objects.schema, table.name);
  const target = pgQualified(objects.schema, op.newName);
  const statements = [`CREATE TABLE ${target} (LIKE ${source} INCLUDING ALL)`];
  const insertable = table.columns.filter((c) => !c.generated);
  const identities = table.columns.filter((c) => c.identity !== null);
  if (op.withData) {
    const cols = idents(insertable.map((c) => c.name));
    const overriding = identities.some((c) => c.identity === 'ALWAYS')
      ? ' OVERRIDING SYSTEM VALUE'
      : '';
    statements.push(`INSERT INTO ${target} (${cols})${overriding}\nSELECT ${cols} FROM ${source}`);
    for (const c of identities) {
      statements.push(
        `SELECT setval(pg_get_serial_sequence(${pgLiteral(target)}, ${pgLiteral(c.name)}), COALESCE(max(${pgIdent(c.name)}), 0) + 1, false) FROM ${target}`,
      );
    }
  }
  const serials = table.columns.filter((c) => /^nextval\(/.test(c.default ?? ''));
  const fks = table.constraints.filter((c) => c.kind === 'foreign');
  return plan(
    ctx,
    objects.schema,
    op.newName,
    op.withData ? 'caution' : 'safe',
    `Create ${op.newName} with the columns, defaults, constraints and indexes of ${table.name}${op.withData ? ', and copy its rows' : ' (no rows)'}.`,
    statements,
    notes(
      fks.length > 0 ? `Foreign keys are not copied (${list(fks.map((f) => f.name))}).` : null,
      serials.length > 0
        ? `${list(serials.map((c) => c.name))} keep${serials.length === 1 ? 's' : ''} the default nextval(…) of ${table.name}'s sequence, so both tables draw numbers from the same sequence.`
        : null,
      identities.length > 0 ? 'Identity columns get sequences of their own.' : null,
      op.withData
        ? `Every row is copied in the same transaction${table.rowEstimate ? ` (about ${plural(Math.round(table.rowEstimate), 'row')})` : ''}; ${table.name} stays readable but its rows are read under a snapshot.`
        : null,
      'Triggers, grants and the table comment are not copied.',
      caseNote(op.newName),
    ),
  );
}

// Columns -------------------------------------------------------------------

function planAddColumn(op: Op<'pgAddColumn'>, ctx: PgPlanContext): PgPlan {
  const objects = requireObjects(ctx, op.database);
  const table = findTable(objects, op.table);
  if (table.columns.some((c) => c.name === op.column.name)) {
    throw conflict(`${table.name} already has a column named "${op.column.name}".`);
  }
  const target = pgQualified(objects.schema, table.name);
  const statements = [`ALTER TABLE ${target} ADD COLUMN ${pgColumnSql(op.column, objects)}`];
  if (op.column.comment !== '') {
    statements.push(commentSql(`COLUMN ${target}.${pgIdent(op.column.name)}`, op.column.comment));
  }
  const spec = op.column.type.custom ? undefined : pgTypeSpec(op.column.type.name);
  const rewrites =
    op.column.identity !== null ||
    spec?.serial === true ||
    (op.column.default.kind === 'expression' &&
      op.column.default.expression === 'gen_random_uuid()') ||
    op.column.default.kind === 'sequence';
  const strictNull =
    !op.column.nullable &&
    op.column.default.kind === 'none' &&
    !op.column.identity &&
    !spec?.serial;
  return plan(
    ctx,
    objects.schema,
    table.name,
    rewrites || strictNull ? 'caution' : 'safe',
    `Add the column ${op.column.name} to ${table.name}.`,
    statements,
    notes(
      strictNull
        ? 'The column is NOT NULL without a default: this fails if the table has any rows.'
        : null,
      rewrites
        ? `Existing rows each get a new value, so ${REWRITE_NOTE.charAt(0).toLowerCase()}${REWRITE_NOTE.slice(1)}`
        : 'Existing rows get the default (or NULL) without rewriting the table.',
      caseNote(op.column.name),
    ),
  );
}

function sameType(a: PgDataType, current: string): boolean {
  return formatPgDataType(a).toLowerCase() === current.toLowerCase();
}

function planAlterColumn(op: Op<'pgAlterColumn'>, ctx: PgPlanContext): PgPlan {
  const objects = requireObjects(ctx, op.database);
  const table = findTable(objects, op.table);
  const column = findColumn(table, op.column);
  const target = `ALTER TABLE ${pgQualified(objects.schema, table.name)}`;
  const col = pgIdent(column.name);
  const statements: string[] = [];
  const consequences: string[] = [];
  let risk: ManageRisk = 'safe';
  const caution = () => {
    if (risk === 'safe') risk = 'caution';
  };
  if (column.generated && (op.type || op.default || op.identity !== undefined)) {
    throw bad(
      `${column.name} is a generated column: its type, default and identity cannot be changed here.`,
    );
  }

  const finalIdentity = op.identity !== undefined ? op.identity : column.identity;
  const typeChanges = op.type !== undefined && !sameType(op.type, column.type);
  const defaultChanges = op.default !== undefined;
  const pk = table.constraints.find((c) => c.kind === 'primary');

  // A default that cannot be cast blocks a type change: drop it first when it is replaced anyway.
  const droppedDefaultFirst = typeChanges && column.default !== null && defaultChanges;
  if (droppedDefaultFirst) {
    statements.push(`${target} ALTER COLUMN ${col} DROP DEFAULT`);
  }
  if (typeChanges) {
    const typeSql = pgTypeSql(op.type!, objects, false);
    if (finalIdentity && (op.type!.custom || op.type!.array || !INTEGER_TYPES.has(op.type!.name))) {
      throw bad('An identity column must stay smallint, integer or bigint.');
    }
    statements.push(`${target} ALTER COLUMN ${col} TYPE ${typeSql} USING ${col}::${typeSql}`);
    risk = 'caution';
    consequences.push(
      `Every value is converted with ${column.name}::${typeSql}. If any value cannot be converted, the whole change fails and nothing is applied.`,
      'Narrowing conversions round or cut values without an error (numeric to integer rounds, timestamp to date drops the time).',
      REWRITE_NOTE,
      'Views that use the column make PostgreSQL refuse; indexes on it are rebuilt.',
    );
    if (column.default !== null && !defaultChanges) {
      consequences.push(
        `The current default (${column.default}) must convert to the new type too.`,
      );
    }
  }

  if (op.nullable !== undefined && op.nullable !== column.nullable) {
    if (op.nullable) {
      if (pk?.columns.includes(column.name))
        throw bad(`${column.name} is in the primary key, so it cannot allow NULL.`);
      if (finalIdentity) throw bad('Identity columns are always NOT NULL.');
      statements.push(`${target} ALTER COLUMN ${col} DROP NOT NULL`);
      consequences.push(`${column.name} accepts NULL from now on.`);
    } else {
      statements.push(`${target} ALTER COLUMN ${col} SET NOT NULL`);
      caution();
      consequences.push(
        'PostgreSQL reads every row to check it: this fails if any row holds NULL.',
      );
    }
  }

  if (defaultChanges) {
    if (finalIdentity && op.default!.kind !== 'none') {
      throw bad(
        'Identity columns take their values from their sequence; they cannot also have a default.',
      );
    }
    const def = pgDefaultSql(op.default!, op.type ?? parsePgFormatType(column.type), objects);
    if (def === null) {
      if (column.default !== null && !droppedDefaultFirst) {
        statements.push(`${target} ALTER COLUMN ${col} DROP DEFAULT`);
        consequences.push('New rows get NULL (or must name a value) instead of the default.');
      }
    } else if (def !== column.default || typeChanges) {
      statements.push(`${target} ALTER COLUMN ${col} SET DEFAULT ${def}`);
      consequences.push('The default applies to new rows only; existing rows keep their values.');
    }
  }

  if (op.identity !== undefined && op.identity !== column.identity) {
    if (op.identity === null) {
      statements.push(`${target} ALTER COLUMN ${col} DROP IDENTITY`);
      caution();
      consequences.push(
        'The identity sequence is dropped; existing values stay, and new rows must supply a value.',
      );
    } else if (column.identity !== null) {
      statements.push(`${target} ALTER COLUMN ${col} SET GENERATED ${op.identity}`);
      consequences.push(
        op.identity === 'ALWAYS'
          ? 'Inserts can no longer supply their own value (unless they say OVERRIDING SYSTEM VALUE).'
          : 'Inserts may supply their own value; the sequence fills it in otherwise.',
      );
    } else {
      const typeName = op.type?.name ?? column.type;
      if (
        !INTEGER_TYPES.has(
          op.type ? (op.type.custom || op.type.array ? '' : op.type.name) : column.type,
        )
      ) {
        throw bad(
          `Only smallint, integer and bigint columns can be identities (${column.name} is ${typeName}).`,
        );
      }
      const defaultAfter = defaultChanges
        ? op.default!.kind
        : column.default === null
          ? 'none'
          : 'keep';
      if (defaultAfter !== 'none') {
        throw bad(
          `${column.name} has a default (${column.default}). Set the default to none in the same change to make it an identity.`,
        );
      }
      if (column.nullable && op.nullable !== false) {
        statements.push(`${target} ALTER COLUMN ${col} SET NOT NULL`);
        consequences.push('Identity columns are NOT NULL: this fails if any row holds NULL.');
      }
      statements.push(`${target} ALTER COLUMN ${col} ADD GENERATED ${op.identity} AS IDENTITY`);
      const tableLiteral = pgLiteral(pgQualified(objects.schema, table.name));
      statements.push(
        `SELECT setval(pg_get_serial_sequence(${tableLiteral}, ${pgLiteral(column.name)}), COALESCE(max(${col}), 0) + 1, false) FROM ${pgQualified(objects.schema, table.name)}`,
      );
      caution();
      consequences.push(
        'The new identity sequence is moved past the largest existing value, so new rows do not collide with old ones.',
      );
      if (/^nextval\(/.test(column.default ?? '')) {
        consequences.push(
          'The old sequence of the default is left in place; drop it separately if nothing else uses it.',
        );
      }
    }
  }

  if (op.comment !== undefined && op.comment !== column.comment) {
    statements.push(
      commentSql(`COLUMN ${pgQualified(objects.schema, table.name)}.${col}`, op.comment),
    );
  }

  let finalName = column.name;
  if (op.newName !== undefined && op.newName !== column.name) {
    if (table.columns.some((c) => c.name === op.newName)) {
      throw conflict(`${table.name} already has a column named "${op.newName}".`);
    }
    statements.push(`${target} RENAME COLUMN ${col} TO ${pgIdent(op.newName)}`);
    finalName = op.newName;
    caution();
    consequences.push(
      'Views, indexes and constraints follow the rename; queries and function bodies that name the column do not.',
    );
    const note = caseNote(op.newName);
    if (note) consequences.push(note);
  }

  if (statements.length === 0) throw bad('Nothing to change: the column already looks like this.');
  if (statements.length > 1) {
    consequences.push(
      `All ${statements.length} statements run in one transaction: if one fails, none is applied.`,
    );
  }
  if (risk !== 'safe') consequences.push(LOCK_NOTE);
  return plan(
    ctx,
    objects.schema,
    table.name,
    risk,
    `Change the column ${column.name} of ${table.name}${finalName !== column.name ? ` (renamed to ${finalName})` : ''}.`,
    statements,
    consequences,
  );
}

function planDropColumn(op: Op<'pgDropColumn'>, ctx: PgPlanContext): PgPlan {
  const objects = requireObjects(ctx, op.database);
  const table = findTable(objects, op.table);
  const column = findColumn(table, op.column);
  const uses = table.constraints.filter((c) => c.columns.includes(column.name)).map((c) => c.name);
  const indexes = table.indexes
    .filter((i) => i.columns.includes(column.name) && !i.constraint)
    .map((i) => i.name);
  return plan(
    ctx,
    objects.schema,
    table.name,
    'destructive',
    `Drop the column ${column.name} from ${table.name}.`,
    [
      `ALTER TABLE ${pgQualified(objects.schema, table.name)} DROP COLUMN ${pgIdent(column.name)}${op.cascade ? ' CASCADE' : ''}`,
    ],
    notes(
      `Every value in ${column.name} is permanently deleted.`,
      uses.length > 0 ? `Constraints on it are dropped too: ${list(uses)}.` : null,
      indexes.length > 0 ? `Indexes on it are dropped too: ${list(indexes)}.` : null,
      op.cascade
        ? 'CASCADE also drops views and foreign keys (in other tables) that use the column.'
        : "PostgreSQL refuses if a view or another table's foreign key uses the column (choose CASCADE to drop those too).",
    ),
  );
}

// Constraints ---------------------------------------------------------------

function planSetPrimaryKey(op: Op<'pgSetPrimaryKey'>, ctx: PgPlanContext): PgPlan {
  const objects = requireObjects(ctx, op.database);
  const table = findTable(objects, op.table);
  assertColumnsExist(table, op.columns);
  const current = table.constraints.find((c) => c.kind === 'primary');
  if (current && current.columns.join('\0') === op.columns.join('\0') && op.name === null) {
    throw bad('The primary key already has these columns.');
  }
  if (op.name !== null && op.name !== current?.name) assertConstraintFree(objects, table, op.name);
  const target = `ALTER TABLE ${pgQualified(objects.schema, table.name)}`;
  const statements: string[] = [];
  if (current) statements.push(`${target} DROP CONSTRAINT ${pgIdent(current.name)}`);
  statements.push(
    `${target} ADD${op.name ? ` CONSTRAINT ${pgIdent(op.name)}` : ''} PRIMARY KEY (${idents(op.columns)})`,
  );
  const nullable = op.columns.filter((c) => findColumn(table, c).nullable);
  const others = table.referencedBy.filter((r) => r !== `${objects.schema}.${table.name}`);
  return plan(
    ctx,
    objects.schema,
    table.name,
    current ? 'destructive' : 'caution',
    `${current ? 'Replace' : 'Add'} the primary key of ${table.name}: (${list(op.columns)}).`,
    statements,
    notes(
      current
        ? `The current primary key ${current.name} (${list(current.columns)}) is dropped first, in the same transaction.`
        : null,
      current && others.length > 0
        ? `${list(others)} ${others.length === 1 ? 'has a foreign key' : 'have foreign keys'} to this table: if one uses the current key, PostgreSQL refuses to drop it. Drop those foreign keys first.`
        : null,
      nullable.length > 0
        ? `${list(nullable)} become${nullable.length === 1 ? 's' : ''} NOT NULL: this fails if any row holds NULL there.`
        : null,
      'This fails if two rows share the same key values. PostgreSQL builds a unique index, locking writes meanwhile.',
    ),
  );
}

function planAddUnique(op: Op<'pgAddUnique'>, ctx: PgPlanContext): PgPlan {
  const objects = requireObjects(ctx, op.database);
  const table = findTable(objects, op.table);
  assertColumnsExist(table, op.columns);
  assertConstraintFree(objects, table, op.name);
  return plan(
    ctx,
    objects.schema,
    table.name,
    'caution',
    `Add a unique constraint on (${list(op.columns)}) to ${table.name}.`,
    [
      `ALTER TABLE ${pgQualified(objects.schema, table.name)} ADD${op.name ? ` CONSTRAINT ${pgIdent(op.name)}` : ''} UNIQUE (${idents(op.columns)})`,
    ],
    [
      'This fails if two rows already share the same values. NULLs do not count as equal.',
      'PostgreSQL builds a unique index for it, blocking writes to the table meanwhile.',
    ],
  );
}

function planAddCheck(op: Op<'pgAddCheck'>, ctx: PgPlanContext): PgPlan {
  const objects = requireObjects(ctx, op.database);
  const table = findTable(objects, op.table);
  assertConstraintFree(objects, table, op.name);
  const expression = validatePgExpression(op.expression, 'check expression');
  return plan(
    ctx,
    objects.schema,
    table.name,
    'caution',
    `Add a check constraint to ${table.name}.`,
    [
      `ALTER TABLE ${pgQualified(objects.schema, table.name)} ADD${op.name ? ` CONSTRAINT ${pgIdent(op.name)}` : ''} CHECK (${expression})`,
    ],
    [
      'PostgreSQL checks every existing row: this fails if one does not satisfy the condition.',
      'From then on, inserts and updates that make the condition false are refused (NULL counts as satisfied).',
    ],
  );
}

function planAddForeignKey(op: Op<'pgAddForeignKey'>, ctx: PgPlanContext): PgPlan {
  const objects = requireObjects(ctx, op.database);
  const table = findTable(objects, op.table);
  assertColumnsExist(table, op.columns);
  assertConstraintFree(objects, table, op.name);
  const refSchema = op.referencedSchema ?? objects.schema;
  const refObjects = refSchema === objects.schema ? objects : ctx.referenced;
  if (!refObjects || refObjects.schema !== refSchema) {
    throw notFound(`No schema named "${refSchema}" in ${ctx.database}.`);
  }
  const ref = findTable(refObjects, op.referencedTable);
  assertColumnsExist(ref, op.referencedColumns);
  if (op.columns.length !== op.referencedColumns.length) {
    throw bad(
      `List as many referenced columns as columns (${op.columns.length} and ${op.referencedColumns.length}).`,
    );
  }
  const keyed = ref.constraints.some(
    (c) =>
      (c.kind === 'primary' || c.kind === 'unique') &&
      c.columns.length === op.referencedColumns.length &&
      c.columns.every((col) => op.referencedColumns.includes(col)),
  );
  if (!keyed) {
    throw bad(
      `(${list(op.referencedColumns)}) of ${ref.name} is not its primary key or a unique constraint, which a foreign key must reference.`,
    );
  }
  if (op.onDelete === 'SET NULL' || op.onUpdate === 'SET NULL') {
    const notNull = op.columns.filter((c) => !findColumn(table, c).nullable);
    if (notNull.length > 0)
      throw bad(
        `SET NULL needs nullable columns; ${list(notNull)} ${notNull.length === 1 ? 'is' : 'are'} NOT NULL.`,
      );
  }
  let sql = `ALTER TABLE ${pgQualified(objects.schema, table.name)} ADD${op.name ? ` CONSTRAINT ${pgIdent(op.name)}` : ''} FOREIGN KEY (${idents(op.columns)}) REFERENCES ${pgQualified(refSchema, ref.name)} (${idents(op.referencedColumns)}) ON DELETE ${op.onDelete} ON UPDATE ${op.onUpdate}`;
  if (op.deferrable !== 'not')
    sql += ` DEFERRABLE INITIALLY ${op.deferrable === 'deferred' ? 'DEFERRED' : 'IMMEDIATE'}`;
  return plan(
    ctx,
    objects.schema,
    table.name,
    'caution',
    `Add a foreign key from ${table.name} (${list(op.columns)}) to ${refSchema === objects.schema ? '' : `${refSchema}.`}${ref.name} (${list(op.referencedColumns)}).`,
    [sql],
    notes(
      'PostgreSQL checks every existing row: this fails if one points at a row that does not exist.',
      op.onDelete === 'CASCADE'
        ? `Deleting a row of ${ref.name} will delete the rows of ${table.name} that point at it.`
        : null,
      'PostgreSQL does not index the referencing columns by itself; add an index if you delete from or join on the referenced table often.',
      'Both tables are locked against writes while the rows are checked.',
    ),
  );
}

function planDropConstraint(op: Op<'pgDropConstraint'>, ctx: PgPlanContext): PgPlan {
  const objects = requireObjects(ctx, op.database);
  const table = findTable(objects, op.table);
  const constraint = table.constraints.find((c) => c.name === op.name);
  if (!constraint) throw notFound(`${table.name} has no constraint named "${op.name}".`);
  const what: Record<typeof constraint.kind, string> = {
    primary: 'primary key',
    unique: 'unique constraint',
    check: 'check constraint',
    foreign: 'foreign key',
    exclusion: 'exclusion constraint',
  };
  const others = table.referencedBy.filter((r) => r !== `${objects.schema}.${table.name}`);
  return plan(
    ctx,
    objects.schema,
    table.name,
    op.cascade ? 'destructive' : 'caution',
    `Drop the ${what[constraint.kind]} ${constraint.name} of ${table.name}.`,
    [
      `ALTER TABLE ${pgQualified(objects.schema, table.name)} DROP CONSTRAINT ${pgIdent(constraint.name)}${op.cascade ? ' CASCADE' : ''}`,
    ],
    notes(
      `The database stops enforcing it: ${constraint.definition}.`,
      constraint.kind === 'primary' || constraint.kind === 'unique'
        ? 'Its index is dropped too.'
        : null,
      (constraint.kind === 'primary' || constraint.kind === 'unique') && others.length > 0
        ? op.cascade
          ? `CASCADE drops the foreign keys that rely on it (from ${list(others)}).`
          : `If foreign keys of ${list(others)} rely on it, PostgreSQL refuses without CASCADE.`
        : null,
    ),
  );
}

// Indexes -------------------------------------------------------------------

function planCreateIndex(op: Op<'pgCreateIndex'>, ctx: PgPlanContext): PgPlan {
  const objects = requireObjects(ctx, op.database);
  const table = objects.tables.find((t) => t.name === op.table);
  const view = table ? undefined : objects.views.find((v) => v.name === op.table && v.materialized);
  if (!table && !view) findTable(objects, op.table);
  const columns = table
    ? table.columns.map((c) => ({ name: c.name, type: c.type }))
    : view!.columns;
  for (const part of op.columns) {
    if (!columns.some((c) => c.name === part.column))
      throw notFound(`${op.table} has no column named "${part.column}".`);
  }
  const names = op.columns.map((p) => p.column);
  if (new Set(names).size !== names.length) throw bad('A column is listed twice.');
  if (op.name !== null) assertRelationFree(objects, op.name);
  if (op.unique && op.method !== 'btree') throw bad('Only btree indexes can be unique.');
  if (op.method !== 'btree' && op.columns.some((p) => p.order !== 'ASC' || p.nulls !== 'default')) {
    throw bad(
      `Only btree indexes have an order: ${op.method} indexes take no ASC/DESC or NULLS FIRST/LAST.`,
    );
  }
  if (op.method === 'hash' && op.columns.length > 1) throw bad('Hash indexes cover one column.');
  const where = op.where === null ? null : validatePgExpression(op.where, 'index condition');
  const parts = op.columns.map(
    (p) =>
      `${pgIdent(p.column)}${p.order === 'DESC' ? ' DESC' : ''}${p.nulls === 'default' ? '' : ` NULLS ${p.nulls}`}`,
  );
  const sql = `CREATE ${op.unique ? 'UNIQUE ' : ''}INDEX ${op.concurrently ? 'CONCURRENTLY ' : ''}${op.name ? `${pgIdent(op.name)} ` : ''}ON ${pgQualified(objects.schema, op.table)} USING ${op.method} (${parts.join(', ')})${where ? ` WHERE (${where})` : ''}`;
  const ginTypes = op.columns
    .map((p) => columns.find((c) => c.name === p.column)!)
    .filter((c) => !/(\[\]|^jsonb$|^tsvector$)/.test(c.type));
  return plan(
    ctx,
    objects.schema,
    op.name ?? op.table,
    op.unique || !op.concurrently ? 'caution' : 'safe',
    `Create ${op.unique ? 'a unique' : `a ${op.method}`} index on ${op.table} (${list(names)}).`,
    [sql],
    notes(
      op.concurrently
        ? 'CONCURRENTLY builds without blocking writes, but takes longer and cannot run inside a transaction. If it fails, an INVALID index is left behind: drop it and try again.'
        : 'Writes to the table wait until the index is built. Choose CONCURRENTLY for a busy table.',
      op.unique ? 'This fails if two rows already share the same values.' : null,
      op.method === 'gin' && ginTypes.length > 0
        ? `GIN has built-in operator classes for jsonb, arrays and tsvector; for ${list(ginTypes.map((c) => `${c.name} (${c.type})`))} it needs the btree_gin extension.`
        : null,
      op.method === 'gist'
        ? 'GiST needs an operator class for the column types (built in for ranges, geometric types and tsvector; btree_gist for others).'
        : null,
      where ? 'A partial index is used only by queries whose WHERE implies its condition.' : null,
      op.name === null ? 'PostgreSQL names the index (table_column_idx).' : caseNote(op.name),
    ),
    { transactional: !op.concurrently },
  );
}

function findIndex(objects: PgSchemaObjects, name: string) {
  const index = allIndexes(objects).find((i) => i.name === name);
  if (!index) throw notFound(`No index named "${name}" in ${objects.schema}.`);
  return index;
}

function planRenameIndex(op: Op<'pgRenameIndex'>, ctx: PgPlanContext): PgPlan {
  const objects = requireObjects(ctx, op.database);
  const index = findIndex(objects, op.name);
  if (op.newName === index.name) throw bad('The new name is the same as the current one.');
  assertRelationFree(objects, op.newName);
  return plan(
    ctx,
    objects.schema,
    op.newName,
    'safe',
    `Rename the index ${index.name} to ${op.newName}.`,
    [`ALTER INDEX ${pgQualified(objects.schema, index.name)} RENAME TO ${pgIdent(op.newName)}`],
    notes(index.constraint ? `The constraint ${index.constraint} is renamed with it.` : null),
  );
}

function planDropIndex(op: Op<'pgDropIndex'>, ctx: PgPlanContext): PgPlan {
  const objects = requireObjects(ctx, op.database);
  const index = findIndex(objects, op.name);
  if (index.constraint) {
    throw bad(
      `${index.name} belongs to the constraint ${index.constraint}; drop the constraint instead.`,
    );
  }
  if (op.concurrently && op.cascade) throw bad('DROP INDEX CONCURRENTLY cannot CASCADE.');
  return plan(
    ctx,
    objects.schema,
    index.name,
    'caution',
    `Drop the index ${index.name} of ${index.table}.`,
    [
      `DROP INDEX ${op.concurrently ? 'CONCURRENTLY ' : ''}${pgQualified(objects.schema, index.name)}${op.cascade ? ' CASCADE' : ''}`,
    ],
    notes(
      'Queries that used it may become slower. No data is lost; the index can be built again.',
      index.unique ? 'Its columns are no longer kept unique.' : null,
      op.concurrently
        ? 'CONCURRENTLY waits for running queries instead of blocking new ones, and runs outside a transaction.'
        : null,
    ),
    { transactional: !op.concurrently },
  );
}

// Views ---------------------------------------------------------------------

const SEARCH_PATH_NOTE = (schema: string) =>
  `Unqualified names in the query are looked up in ${schema} first, then public; PostgreSQL stores the resolved names.`;

function planCreateView(op: Op<'pgCreateView'>, ctx: PgPlanContext): PgPlan {
  const objects = requireObjects(ctx, op.database);
  const select = validatePgSelect(op.select);
  const existing = objects.views.find((v) => v.name === op.name);
  if (existing && existing.materialized) {
    throw conflict(`${op.name} is a materialized view; drop it first or choose another name.`);
  }
  if (existing && !op.orReplace) {
    throw conflict(
      `A view named "${op.name}" already exists. Choose “Replace if it exists” to change it.`,
    );
  }
  if (!existing) {
    assertRelationFree(objects, op.name);
    assertTypeFree(objects, op.name);
  }
  return plan(
    ctx,
    objects.schema,
    op.name,
    existing ? 'caution' : 'safe',
    `${existing ? 'Replace' : 'Create'} the view ${op.name}.`,
    [
      `CREATE ${op.orReplace ? 'OR REPLACE ' : ''}VIEW ${pgQualified(objects.schema, op.name)} AS\n${select}`,
    ],
    notes(
      existing
        ? "CREATE OR REPLACE keeps the view's grants and dependants, but PostgreSQL refuses if a column is removed, renamed or changes type (only new columns at the end are allowed)."
        : null,
      SEARCH_PATH_NOTE(objects.schema),
      caseNote(op.name),
    ),
  );
}

function planCreateMaterializedView(
  op: Op<'pgCreateMaterializedView'>,
  ctx: PgPlanContext,
): PgPlan {
  const objects = requireObjects(ctx, op.database);
  const select = validatePgSelect(op.select);
  assertRelationFree(objects, op.name);
  assertTypeFree(objects, op.name);
  return plan(
    ctx,
    objects.schema,
    op.name,
    'safe',
    `Create the materialized view ${op.name}${op.withData ? ' and fill it' : ' (empty until refreshed)'}.`,
    [
      `CREATE MATERIALIZED VIEW ${pgQualified(objects.schema, op.name)} AS\n${select}\nWITH ${op.withData ? '' : 'NO '}DATA`,
    ],
    notes(
      op.withData
        ? 'The query runs now and its rows are stored; they do not change until the view is refreshed.'
        : 'WITH NO DATA: reading the view fails until it is refreshed.',
      'To refresh it CONCURRENTLY later, give it a unique index.',
      SEARCH_PATH_NOTE(objects.schema),
      caseNote(op.name),
    ),
  );
}

function planRefresh(op: Op<'pgRefreshMaterializedView'>, ctx: PgPlanContext): PgPlan {
  const objects = requireObjects(ctx, op.database);
  const view = findView(objects, op.name);
  if (!view.materialized)
    throw bad(`${view.name} is a plain view; only materialized views are refreshed.`);
  if (op.concurrently && !view.hasUniqueIndex) {
    throw bad(
      `${view.name} has no unique index without a WHERE, which REFRESH … CONCURRENTLY needs.`,
    );
  }
  if (op.concurrently && !view.populated) {
    throw bad(`${view.name} has never been filled; refresh it once without CONCURRENTLY.`);
  }
  return plan(
    ctx,
    objects.schema,
    view.name,
    'safe',
    `Refresh the materialized view ${view.name}.`,
    [
      `REFRESH MATERIALIZED VIEW ${op.concurrently ? 'CONCURRENTLY ' : ''}${pgQualified(objects.schema, view.name)}`,
    ],
    [
      op.concurrently
        ? 'Its query runs again and the stored rows are updated in place; the view stays readable meanwhile.'
        : 'Its query runs again and the stored rows are replaced. Reads of the view wait until it finishes.',
    ],
  );
}

function planRenameView(op: Op<'pgRenameView'>, ctx: PgPlanContext): PgPlan {
  const objects = requireObjects(ctx, op.database);
  const view = findView(objects, op.name);
  if (op.newName === view.name) throw bad('The new name is the same as the current one.');
  assertRelationFree(objects, op.newName);
  assertTypeFree(objects, op.newName);
  const kind = view.materialized ? 'MATERIALIZED VIEW' : 'VIEW';
  return plan(
    ctx,
    objects.schema,
    op.newName,
    'caution',
    `Rename the ${view.materialized ? 'materialized view' : 'view'} ${view.name} to ${op.newName}.`,
    [`ALTER ${kind} ${pgQualified(objects.schema, view.name)} RENAME TO ${pgIdent(op.newName)}`],
    notes(
      'Views built on it follow the rename; queries and function bodies that name it do not.',
      caseNote(op.newName),
    ),
  );
}

function planDropView(op: Op<'pgDropView'>, ctx: PgPlanContext): PgPlan {
  const objects = requireObjects(ctx, op.database);
  const view = findView(objects, op.name);
  const kind = view.materialized ? 'MATERIALIZED VIEW' : 'VIEW';
  return plan(
    ctx,
    objects.schema,
    view.name,
    view.materialized || op.cascade ? 'destructive' : 'caution',
    `Drop the ${view.materialized ? 'materialized view' : 'view'} ${view.name}.`,
    [`DROP ${kind} ${pgQualified(objects.schema, view.name)}${op.cascade ? ' CASCADE' : ''}`],
    notes(
      view.materialized
        ? 'Its stored rows are deleted (the tables it reads keep theirs).'
        : 'Only the definition is removed; the tables it reads keep their rows.',
      op.cascade ? CASCADE_NOTE : DEPENDENTS_NOTE,
    ),
    op.cascade ? { typedConfirmation: view.name } : {},
  );
}

// Functions -----------------------------------------------------------------

function planCreateFunction(op: Op<'pgCreateFunction'>, ctx: PgPlanContext): PgPlan {
  const objects = requireObjects(ctx, op.database);
  const procedure = op.kind === 'procedure';
  if (op.body.trim() === '') throw bad('Enter the body.');
  const outs = op.parameters.filter((p) => p.mode !== 'IN');
  if (procedure && op.returns !== null)
    throw bad('Procedures return nothing; use OUT or INOUT parameters instead.');
  if (!procedure && op.returns === null && outs.length === 0) {
    throw bad('Choose what the function returns (void for nothing).');
  }
  if (procedure && outs.some((p) => p.mode === 'OUT') && ctx.serverVersion < 140000) {
    throw bad('Procedures have OUT parameters from PostgreSQL 14 on; use INOUT.');
  }
  const names = op.parameters.map((p) => p.name).filter((n) => n !== '');
  const dupe = names.find((n, i) => names.indexOf(n) !== i);
  if (dupe) throw bad(`Two parameters are named "${dupe}".`);
  const params = op.parameters.map(
    (p) => `${p.mode === 'IN' ? '' : `${p.mode} `}${p.name ? `${pgIdent(p.name)} ` : ''}${p.type}`,
  );
  const lines = [
    `CREATE ${op.orReplace ? 'OR REPLACE ' : ''}${procedure ? 'PROCEDURE' : 'FUNCTION'} ${pgQualified(objects.schema, op.name)}(${params.join(', ')})`,
  ];
  if (!procedure && op.returns !== null) lines.push(`RETURNS ${op.returns}`);
  lines.push(`LANGUAGE ${op.language}`);
  if (!procedure) lines.push(op.volatility);
  lines.push(`SECURITY ${op.security}`);
  lines.push(`AS ${dollarQuote(op.body)}`);
  const existing = objects.functions.filter((f) => f.name === op.name);
  return plan(
    ctx,
    objects.schema,
    op.name,
    op.orReplace && existing.length > 0
      ? 'caution'
      : op.security === 'DEFINER'
        ? 'caution'
        : 'safe',
    `${op.orReplace ? 'Create or replace' : 'Create'} the ${op.kind} ${op.name}(${op.parameters.map((p) => p.type).join(', ')}).`,
    [lines.join('\n')],
    notes(
      existing.length > 0
        ? op.orReplace
          ? `A ${op.kind} with the same argument types is replaced; others named ${op.name} (${existing.length}) are overloads and stay.`
          : `${op.name} already exists with ${plural(existing.length, 'signature')}; different argument types make this an overload, the same ones fail (choose “Replace if it exists”).`
        : null,
      op.security === 'DEFINER'
        ? `SECURITY DEFINER runs it with the privileges of its owner (${ctx.currentUser}) for everyone who may call it. Qualify the names it uses, or callers can redirect them through search_path.`
        : null,
      op.language === 'plpgsql'
        ? 'PostgreSQL checks the PL/pgSQL syntax now; names inside are only checked when it runs.'
        : 'SQL bodies are checked now against the tables they name.',
      caseNote(op.name),
    ),
  );
}

function planDropFunction(op: Op<'pgDropFunction'>, ctx: PgPlanContext): PgPlan {
  const objects = requireObjects(ctx, op.database);
  const candidates = objects.functions.filter(
    (f) =>
      f.name === op.name &&
      (op.kind === 'procedure'
        ? f.kind === 'procedure'
        : f.kind === 'function' || f.kind === 'window'),
  );
  if (candidates.length === 0)
    throw notFound(`No ${op.kind} named "${op.name}" in ${objects.schema}.`);
  const fn = candidates.find((f) => f.identityArguments === op.arguments);
  if (!fn) {
    throw notFound(
      `${op.name} has no overload (${op.arguments}). It has: ${list(candidates.map((f) => `(${f.identityArguments})`))}.`,
    );
  }
  const triggers = objects.tables.flatMap((t) =>
    t.triggers.filter((tr) => tr.function === fn.name).map((tr) => `${tr.name} on ${t.name}`),
  );
  return plan(
    ctx,
    objects.schema,
    fn.name,
    op.cascade ? 'destructive' : 'caution',
    `Drop the ${op.kind} ${fn.name}(${fn.identityArguments}).`,
    [
      // The argument list comes from the catalog (pg_get_function_identity_arguments), not the request.
      `DROP ${op.kind === 'procedure' ? 'PROCEDURE' : 'FUNCTION'} ${pgQualified(objects.schema, fn.name)}(${fn.identityArguments})${op.cascade ? ' CASCADE' : ''}`,
    ],
    notes(
      candidates.length > 1
        ? `Only this overload is dropped; ${plural(candidates.length - 1, 'other')} stay.`
        : null,
      triggers.length > 0
        ? op.cascade
          ? `CASCADE also drops the triggers that call it: ${list(triggers)}.`
          : `Triggers call it (${list(triggers)}): PostgreSQL refuses without CASCADE.`
        : null,
      'Queries, views and other functions that call it fail afterwards.',
    ),
  );
}

// Triggers ------------------------------------------------------------------

function planCreateTrigger(op: Op<'pgCreateTrigger'>, ctx: PgPlanContext): PgPlan {
  const objects = requireObjects(ctx, op.database);
  const table = objects.tables.find((t) => t.name === op.table);
  const view = table
    ? undefined
    : objects.views.find((v) => v.name === op.table && !v.materialized);
  if (!table && !view) findTable(objects, op.table);
  const events = [...new Set(op.events)];
  if (op.timing === 'INSTEAD OF') {
    if (!view) throw bad('INSTEAD OF triggers are for views; use BEFORE or AFTER on a table.');
    if (op.forEach !== 'ROW') throw bad('INSTEAD OF triggers fire FOR EACH ROW.');
    if (op.when !== null) throw bad('INSTEAD OF triggers cannot have a WHEN condition.');
    if (events.includes('TRUNCATE')) throw bad('Views cannot be truncated.');
  } else if (view) {
    throw bad(`${view.name} is a view: use INSTEAD OF (or a statement-level trigger on a table).`);
  }
  if (events.includes('TRUNCATE') && op.forEach === 'ROW') {
    throw bad('TRUNCATE triggers fire FOR EACH STATEMENT.');
  }
  if (table?.triggers.some((t) => t.name === op.name)) {
    throw conflict(`${table.name} already has a trigger named "${op.name}".`);
  }
  const fn = objects.functions.find(
    (f) => f.name === op.function && f.identityArguments === '' && f.returns === 'trigger',
  );
  if (!fn) {
    throw notFound(
      `No function ${op.function}() returning trigger in ${objects.schema}. Create it first (RETURNS trigger, no parameters).`,
    );
  }
  const when = op.when === null ? null : validatePgExpression(op.when, 'trigger condition');
  const sql = `CREATE TRIGGER ${pgIdent(op.name)}\n${op.timing} ${events.join(' OR ')} ON ${pgQualified(objects.schema, op.table)}\nFOR EACH ${op.forEach}${when ? `\nWHEN (${when})` : ''}\nEXECUTE FUNCTION ${pgQualified(objects.schema, fn.name)}()`;
  return plan(
    ctx,
    objects.schema,
    op.name,
    'caution',
    `Create the trigger ${op.name} on ${op.table}: ${op.timing} ${events.join(' OR ')}, for each ${op.forEach.toLowerCase()}.`,
    [sql],
    notes(
      `${fn.name}() runs for every ${op.forEach === 'ROW' ? 'affected row' : 'statement'} from now on, inside the writing transaction: an error in it makes the write fail.`,
      op.forEach === 'ROW' && op.timing === 'BEFORE'
        ? 'A BEFORE row trigger that returns NULL skips the row; return NEW (or OLD for DELETE) to let it through.'
        : null,
      when ? 'The condition can use OLD and NEW (not OLD on INSERT, not NEW on DELETE).' : null,
    ),
  );
}

function planDropTrigger(op: Op<'pgDropTrigger'>, ctx: PgPlanContext): PgPlan {
  const objects = requireObjects(ctx, op.database);
  const table = findTable(objects, op.table);
  const trigger = table.triggers.find((t) => t.name === op.name);
  if (!trigger) throw notFound(`${table.name} has no trigger named "${op.name}".`);
  return plan(
    ctx,
    objects.schema,
    trigger.name,
    'caution',
    `Drop the trigger ${trigger.name} on ${table.name}.`,
    [`DROP TRIGGER ${pgIdent(trigger.name)} ON ${pgQualified(objects.schema, table.name)}`],
    [
      `${trigger.function}() no longer runs on ${trigger.events.join(' / ')}. The function itself stays.`,
    ],
  );
}

// Sequences -----------------------------------------------------------------

const INT8_MIN = -(2n ** 63n);
const INT8_MAX = 2n ** 63n - 1n;

function big(text: string, what: string): bigint {
  const n = BigInt(text);
  if (n < INT8_MIN || n > INT8_MAX) throw bad(`${what} is outside the bigint range.`);
  return n;
}

function planCreateSequence(op: Op<'pgCreateSequence'>, ctx: PgPlanContext): PgPlan {
  const objects = requireObjects(ctx, op.database);
  assertRelationFree(objects, op.name);
  assertTypeFree(objects, op.name);
  const increment = big(op.increment, 'The increment');
  if (increment === 0n) throw bad('The increment cannot be 0.');
  const min = op.minValue === null ? null : big(op.minValue, 'The minimum');
  const max = op.maxValue === null ? null : big(op.maxValue, 'The maximum');
  const start = op.start === null ? null : big(op.start, 'The start');
  const cache = big(op.cache, 'The cache');
  if (cache < 1n) throw bad('The cache must be at least 1.');
  if (min !== null && max !== null && min >= max)
    throw bad('The minimum must be less than the maximum.');
  if (start !== null && ((min !== null && start < min) || (max !== null && start > max))) {
    throw bad('The start must be between the minimum and the maximum.');
  }
  const parts = [`INCREMENT BY ${increment}`];
  if (min !== null) parts.push(`MINVALUE ${min}`);
  if (max !== null) parts.push(`MAXVALUE ${max}`);
  if (start !== null) parts.push(`START WITH ${start}`);
  parts.push(`CACHE ${cache}`, op.cycle ? 'CYCLE' : 'NO CYCLE');
  return plan(
    ctx,
    objects.schema,
    op.name,
    'safe',
    `Create the sequence ${op.name}.`,
    [`CREATE SEQUENCE ${pgQualified(objects.schema, op.name)} ${parts.join(' ')}`],
    notes(
      'Use it as a column default with nextval, or call nextval() yourself.',
      cache > 1n
        ? 'With a cache above 1 each session reserves numbers, so values can have gaps.'
        : null,
      op.cycle ? 'CYCLE starts again from the minimum after the maximum: values repeat.' : null,
      caseNote(op.name),
    ),
  );
}

function findSequence(objects: PgSchemaObjects, name: string) {
  const seq = objects.sequences.find((s) => s.name === name);
  if (!seq) throw notFound(`No sequence named "${name}" in ${objects.schema}.`);
  return seq;
}

function planAlterSequence(op: Op<'pgAlterSequence'>, ctx: PgPlanContext): PgPlan {
  const objects = requireObjects(ctx, op.database);
  const seq = findSequence(objects, op.name);
  if (seq.identity) {
    throw bad(
      `${seq.name} belongs to the identity column ${seq.ownedBy}; change it through that column.`,
    );
  }
  const parts: string[] = [];
  const consequences: string[] = [];
  if (op.increment !== undefined) {
    const n = big(op.increment, 'The increment');
    if (n === 0n) throw bad('The increment cannot be 0.');
    if (op.increment !== seq.increment) parts.push(`INCREMENT BY ${n}`);
  }
  if (op.minValue !== undefined)
    parts.push(
      op.minValue === null ? 'NO MINVALUE' : `MINVALUE ${big(op.minValue, 'The minimum')}`,
    );
  if (op.maxValue !== undefined)
    parts.push(
      op.maxValue === null ? 'NO MAXVALUE' : `MAXVALUE ${big(op.maxValue, 'The maximum')}`,
    );
  if (op.minValue && op.maxValue && BigInt(op.minValue) >= BigInt(op.maxValue)) {
    throw bad('The minimum must be less than the maximum.');
  }
  if (op.cycle !== undefined && op.cycle !== seq.cycle) parts.push(op.cycle ? 'CYCLE' : 'NO CYCLE');
  if (op.restartWith !== undefined) {
    parts.push(`RESTART WITH ${big(op.restartWith, 'The restart value')}`);
    consequences.push(
      `The next value is ${op.restartWith}. If rows already hold values from there on, new rows can collide with them.`,
    );
  }
  if (parts.length === 0) throw bad('Nothing to change.');
  return plan(
    ctx,
    objects.schema,
    seq.name,
    op.restartWith !== undefined ? 'caution' : 'safe',
    `Change the sequence ${seq.name}.`,
    [`ALTER SEQUENCE ${pgQualified(objects.schema, seq.name)} ${parts.join(' ')}`],
    notes(...consequences, 'PostgreSQL refuses if the current value falls outside the new limits.'),
  );
}

function planDropSequence(op: Op<'pgDropSequence'>, ctx: PgPlanContext): PgPlan {
  const objects = requireObjects(ctx, op.database);
  const seq = findSequence(objects, op.name);
  if (seq.identity) {
    throw bad(
      `${seq.name} belongs to the identity column ${seq.ownedBy}; drop the identity of that column instead.`,
    );
  }
  const users = objects.tables.flatMap((t) =>
    t.columns
      .filter(
        (c) =>
          (c.default ?? '').includes(`nextval('${seq.name}'`) ||
          (c.default ?? '').includes(`nextval('${objects.schema}.${seq.name}'`) ||
          (c.default ?? '').includes(`"${seq.name}"'`),
      )
      .map((c) => `${t.name}.${c.name}`),
  );
  return plan(
    ctx,
    objects.schema,
    seq.name,
    op.cascade ? 'destructive' : 'caution',
    `Drop the sequence ${seq.name}.`,
    [`DROP SEQUENCE ${pgQualified(objects.schema, seq.name)}${op.cascade ? ' CASCADE' : ''}`],
    notes(
      seq.ownedBy ? `It is owned by ${seq.ownedBy} (a serial column).` : null,
      users.length > 0
        ? op.cascade
          ? `CASCADE removes the defaults of ${list(users)}: new rows there must supply a value.`
          : `${list(users)} take${users.length === 1 ? 's' : ''} default values from it: PostgreSQL refuses without CASCADE.`
        : null,
      'Its current value is lost.',
    ),
  );
}

// Enum types ----------------------------------------------------------------

function findEnum(objects: PgSchemaObjects, name: string) {
  const e = objects.enums.find((x) => x.name === name);
  if (!e) throw notFound(`No enum type named "${name}" in ${objects.schema}.`);
  return e;
}

function enumUsers(objects: PgSchemaObjects, name: string): string[] {
  const pattern = new RegExp(`(^|\\.|")${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"?(\\[\\])?$`);
  return objects.tables.flatMap((t) =>
    t.columns
      .filter((c) => c.type === name || pattern.test(c.type))
      .map((c) => `${t.name}.${c.name}`),
  );
}

function planCreateEnum(op: Op<'pgCreateEnum'>, ctx: PgPlanContext): PgPlan {
  const objects = requireObjects(ctx, op.database);
  assertTypeFree(objects, op.name);
  const dupe = op.values.find((v, i) => op.values.indexOf(v) !== i);
  if (dupe) throw bad(`"${dupe}" is listed twice.`);
  return plan(
    ctx,
    objects.schema,
    op.name,
    'safe',
    `Create the enum type ${op.name} with ${plural(op.values.length, 'value')}.`,
    [
      `CREATE TYPE ${pgQualified(objects.schema, op.name)} AS ENUM (${op.values.map(pgLiteral).join(', ')})`,
    ],
    notes(
      'Values sort in the order listed. Values can be added and renamed later, but not removed.',
      caseNote(op.name),
    ),
  );
}

function planAddEnumValue(op: Op<'pgAddEnumValue'>, ctx: PgPlanContext): PgPlan {
  const objects = requireObjects(ctx, op.database);
  const e = findEnum(objects, op.name);
  if (e.values.includes(op.value)) throw conflict(`${e.name} already has the value "${op.value}".`);
  if (op.before !== null && op.after !== null)
    throw bad('Choose a value to go before or after, not both.');
  const anchor = op.before ?? op.after;
  if (anchor !== null && !e.values.includes(anchor))
    throw notFound(`${e.name} has no value "${anchor}".`);
  const where =
    op.before !== null
      ? ` BEFORE ${pgLiteral(op.before)}`
      : op.after !== null
        ? ` AFTER ${pgLiteral(op.after)}`
        : '';
  return plan(
    ctx,
    objects.schema,
    e.name,
    'safe',
    `Add the value "${op.value}" to ${e.name}.`,
    [`ALTER TYPE ${pgQualified(objects.schema, e.name)} ADD VALUE ${pgLiteral(op.value)}${where}`],
    ['An enum value cannot be removed again without recreating the type.'],
    // Before PostgreSQL 12, ADD VALUE cannot run inside a transaction block.
    { transactional: ctx.serverVersion >= 120000 },
  );
}

function planRenameEnumValue(op: Op<'pgRenameEnumValue'>, ctx: PgPlanContext): PgPlan {
  const objects = requireObjects(ctx, op.database);
  const e = findEnum(objects, op.name);
  if (!e.values.includes(op.value)) throw notFound(`${e.name} has no value "${op.value}".`);
  if (e.values.includes(op.newValue))
    throw conflict(`${e.name} already has the value "${op.newValue}".`);
  return plan(
    ctx,
    objects.schema,
    e.name,
    'caution',
    `Rename the value "${op.value}" of ${e.name} to "${op.newValue}".`,
    [
      `ALTER TYPE ${pgQualified(objects.schema, e.name)} RENAME VALUE ${pgLiteral(op.value)} TO ${pgLiteral(op.newValue)}`,
    ],
    [
      'Rows holding it show the new name at once; queries and check constraints that spell out the old one stop matching.',
    ],
  );
}

function planDropEnum(op: Op<'pgDropEnum'>, ctx: PgPlanContext): PgPlan {
  const objects = requireObjects(ctx, op.database);
  const e = findEnum(objects, op.name);
  const users = enumUsers(objects, e.name);
  return plan(
    ctx,
    objects.schema,
    e.name,
    op.cascade && users.length > 0 ? 'destructive' : 'caution',
    `Drop the enum type ${e.name}.`,
    [`DROP TYPE ${pgQualified(objects.schema, e.name)}${op.cascade ? ' CASCADE' : ''}`],
    notes(
      users.length > 0
        ? op.cascade
          ? `CASCADE drops the columns that use it, with their data: ${list(users)}.`
          : `Columns use it (${list(users)}): PostgreSQL refuses without CASCADE.`
        : 'No column in this schema uses it.',
      op.cascade ? CASCADE_NOTE : null,
    ),
    op.cascade && users.length > 0 ? { typedConfirmation: e.name } : {},
  );
}
