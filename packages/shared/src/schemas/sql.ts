import { z } from 'zod';
import { cellSchema, resultColumnSchema } from './query.js';

/** Most rows a typed SQL statement returns; the rest are not read from the server. */
export const SQL_MAX_ROWS = 1000;
/** Longest statement accepted, in characters. */
export const SQL_MAX_LENGTH = 1_000_000;

export const sqlExecuteRequestSchema = z.object({
  sql: z.string().min(1).max(SQL_MAX_LENGTH),
  /** Client-generated id, used to cancel the run (same endpoint as the query builder). */
  executionId: z.uuid(),
  /** Must be true for anything that is not a read; the server refuses it otherwise. */
  confirmWrite: z.boolean().default(false),
});
export type SqlExecuteRequest = z.input<typeof sqlExecuteRequestSchema>;

/** A statement that returned rows (SELECT, SHOW, EXPLAIN, a procedure's result set…). */
export const sqlRowsResultSchema = z.object({
  kind: z.literal('rows'),
  /** First keyword of the statement, upper-cased, e.g. `SELECT`. */
  statement: z.string(),
  columns: z.array(resultColumnSchema),
  rows: z.array(z.array(cellSchema)),
  rowCount: z.number(),
  /** More rows existed than {@link SQL_MAX_ROWS}; they were not read. */
  truncated: z.boolean(),
  /** How many result sets the statement produced; only the first is returned. */
  resultSets: z.number(),
  durationMs: z.number(),
});

/** A statement that changed something (INSERT, UPDATE, DELETE, DDL…) or returned no rows. */
export const sqlOkResultSchema = z.object({
  kind: z.literal('ok'),
  statement: z.string(),
  affectedRows: z.number(),
  /** Rows whose values actually changed (UPDATE only); null when MySQL does not report it. */
  changedRows: z.number().nullable(),
  /** AUTO_INCREMENT value of the first inserted row; null when none was generated. */
  insertId: z.union([z.number(), z.string()]).nullable(),
  warningCount: z.number(),
  /** MySQL's own summary, e.g. `Rows matched: 3  Changed: 2  Warnings: 0`. */
  info: z.string(),
  /** Tables or other objects may have changed: the client should reload the schema. */
  schemaChanged: z.boolean(),
  durationMs: z.number(),
});

export const sqlResultSchema = z.discriminatedUnion('kind', [
  sqlRowsResultSchema,
  sqlOkResultSchema,
]);
export type SqlResult = z.infer<typeof sqlResultSchema>;
export type SqlRowsResult = z.infer<typeof sqlRowsResultSchema>;
export type SqlOkResult = z.infer<typeof sqlOkResultSchema>;

// ---------------------------------------------------------------------------
// Statement classification
// ---------------------------------------------------------------------------

export type SqlStatementKind =
  /** Provably only reads: runs without confirmation, allowed on read-only connections. */
  | 'read'
  /** Anything else: needs explicit confirmation and a writable connection. */
  | 'write'
  /** Cannot work in JARVIS (transaction control, session settings, client commands). */
  | 'unsupported'
  | 'empty';

export interface SqlClassification {
  kind: SqlStatementKind;
  /** First keyword, upper-cased (`SELECT`, `UPDATE`, …); empty for an empty statement. */
  statement: string;
  /** May change tables, columns, views, routines or other schema objects. */
  changesSchema: boolean;
  /** Plain-language warnings to show before running, e.g. an UPDATE without WHERE. */
  warnings: string[];
  /** Why an `unsupported` statement cannot run. */
  reason?: string;
}

const READ_STATEMENTS = new Set(['SELECT', 'TABLE', 'VALUES', 'SHOW', 'DESC', 'DESCRIBE']);
const WRITE_WORDS = new Set(['INSERT', 'UPDATE', 'DELETE', 'REPLACE']);
const SCHEMA_STATEMENTS = new Set([
  'CREATE',
  'ALTER',
  'DROP',
  'RENAME',
  'TRUNCATE',
  'CALL',
  'IMPORT',
]);
const TRANSACTION_STATEMENTS = new Set([
  'START',
  'BEGIN',
  'COMMIT',
  'ROLLBACK',
  'SAVEPOINT',
  'RELEASE',
  'LOCK',
  'UNLOCK',
  'XA',
]);
const GLOBAL_SET_WORDS = new Set(['GLOBAL', 'PERSIST', 'PERSIST_ONLY']);

/**
 * The statement with comments and quoted text replaced by spaces, so keywords
 * can be found without being fooled by `'DELETE'` in a string or a backquoted
 * column called `update`. Executable comments (`/*! … *\/`) are code to MySQL,
 * so their contents are kept. Also reports whether a `;` separates two statements.
 */
export function maskSql(sql: string): { code: string; multiple: boolean } {
  let code = '';
  let i = 0;
  let sawTerminator = false;
  let multiple = false;
  const emit = (text: string) => {
    if (sawTerminator && text.trim() !== '') multiple = true;
    code += text;
  };
  while (i < sql.length) {
    const ch = sql[i]!;
    const next = sql[i + 1];
    if (ch === '-' && next === '-' && /\s|$/.test(sql[i + 2] ?? '')) {
      while (i < sql.length && sql[i] !== '\n') i++;
      code += ' ';
    } else if (ch === '#') {
      while (i < sql.length && sql[i] !== '\n') i++;
      code += ' ';
    } else if (ch === '/' && next === '*') {
      const end = sql.indexOf('*/', i + 2);
      const stop = end === -1 ? sql.length : end;
      if (sql[i + 2] === '!') {
        // `/*!80000 … */`: MySQL runs the body. Keep it, drop the version number.
        emit(` ${sql.slice(i + 3, stop).replace(/^\d{5,6}/, '')} `);
      } else {
        code += ' ';
      }
      i = end === -1 ? sql.length : end + 2;
    } else if (ch === "'" || ch === '"' || ch === '`') {
      let j = i + 1;
      while (j < sql.length) {
        if (sql[j] === '\\' && ch !== '`') j += 2;
        else if (sql[j] === ch && sql[j + 1] === ch) j += 2;
        else if (sql[j] === ch) break;
        else j++;
      }
      emit(` ${ch}${ch} `);
      i = j + 1;
    } else if (ch === ';') {
      sawTerminator = true;
      code += ' ';
      i++;
    } else {
      emit(ch);
      i++;
    }
  }
  return { code, multiple };
}

/** Removes trailing semicolons and whitespace (`SELECT 1;` is one statement). */
export function trimSqlStatement(sql: string): string {
  return sql.replace(/[\s;]+$/, '').trim();
}

/**
 * Decides whether a typed statement only reads. Deny by default: anything not on
 * the short read list is a write. This drives the confirmation prompt; on read-only
 * connections the server also runs every statement in a READ ONLY session, so a
 * misclassified write is still refused by MySQL.
 */
export function classifySql(sql: string): SqlClassification {
  const { code } = maskSql(sql);
  const words: string[] = code.toUpperCase().match(/[A-Z_][A-Z0-9_$]*|@@?[A-Z0-9_.$]*/g) ?? [];
  const statement = words[0] ?? '';
  const result = (
    kind: SqlStatementKind,
    extra: Partial<SqlClassification> = {},
  ): SqlClassification => ({
    kind,
    statement,
    changesSchema: SCHEMA_STATEMENTS.has(statement),
    warnings: [],
    ...extra,
  });

  if (!statement) return result('empty');
  const has = (word: string) => words.includes(word);
  const hasWriteWord = words.some((w) => WRITE_WORDS.has(w));

  if (TRANSACTION_STATEMENTS.has(statement) || (statement === 'SET' && has('AUTOCOMMIT'))) {
    return result('unsupported', {
      reason:
        'Transactions across statements are not supported here: each statement runs on its own and is committed when it succeeds.',
    });
  }
  if (statement === 'USE') {
    return result('unsupported', {
      reason: 'Choose the database in the sidebar instead of USE.',
    });
  }
  if (statement === 'DELIMITER') {
    return result('unsupported', {
      reason:
        'DELIMITER is a mysql command-line client command. Send the CREATE PROCEDURE / TRIGGER statement on its own, without it.',
    });
  }
  if (statement === 'SET') {
    const target = words[1] ?? '';
    if (
      !GLOBAL_SET_WORDS.has(target) &&
      !target.startsWith('@@GLOBAL.') &&
      !target.startsWith('@@PERSIST')
    ) {
      return result('unsupported', {
        reason:
          'Session settings do not carry over: every statement runs on a fresh session. Only SET GLOBAL / SET PERSIST have a lasting effect.',
      });
    }
    return result('write', { warnings: ['This changes a server-wide setting.'] });
  }

  if (READ_STATEMENTS.has(statement)) {
    // SELECT … INTO OUTFILE / DUMPFILE writes a file on the database server.
    if (statement === 'SELECT' && has('INTO') && (has('OUTFILE') || has('DUMPFILE'))) {
      return result('write', { warnings: ['This writes a file on the database server.'] });
    }
    return result('read');
  }
  // WITH … SELECT reads; WITH … UPDATE / DELETE (MySQL 8) writes. EXPLAIN ANALYZE runs
  // the statement it explains. Either way, a write keyword anywhere means "write".
  if (statement === 'WITH' || statement === 'EXPLAIN') {
    return hasWriteWord
      ? result('write', { statement: writeWord(words) ?? statement })
      : result('read');
  }

  const warnings: string[] = [];
  if ((statement === 'UPDATE' || statement === 'DELETE') && !has('WHERE')) {
    warnings.push(
      `There is no WHERE clause: this ${statement} applies to every row${has('LIMIT') ? ' (up to the LIMIT)' : ''}.`,
    );
  }
  if (statement === 'DROP' || statement === 'TRUNCATE') {
    warnings.push('This permanently removes data or objects.');
  }
  return result('write', { warnings });
}

function writeWord(words: string[]): string | undefined {
  return words.find((w) => WRITE_WORDS.has(w));
}
