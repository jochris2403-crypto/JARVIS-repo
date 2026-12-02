/*
 * The fixed vocabulary of the query builder's advanced expressions: scalar
 * functions, window functions, CAST targets, JSON paths and DATE_FORMAT formats.
 * The compiler emits function names only from these tables, so nothing a
 * client sends can name an arbitrary function.
 */

/** Deepest nesting of expressions (a function of a function of …). */
export const QUERY_MAX_EXPRESSION_DEPTH = 8;
/** Deepest nesting of subqueries (a subquery inside a subquery inside …). */
export const QUERY_MAX_SUBQUERY_DEPTH = 3;
/** WITH queries and UNION parts per statement. */
export const QUERY_MAX_CTES = 8;
export const QUERY_MAX_UNION_PARTS = 8;

export const SCALAR_FUNCTIONS = [
  'CONCAT',
  'UPPER',
  'LOWER',
  'TRIM',
  'SUBSTRING',
  'LENGTH',
  'CHAR_LENGTH',
  'REPLACE',
  'COALESCE',
  'IFNULL',
  'ROUND',
  'ABS',
  'CEIL',
  'FLOOR',
  'DATE',
  'YEAR',
  'MONTH',
  'DAY',
  'DATE_FORMAT',
  'DATEDIFF',
  'NOW',
  'CURDATE',
] as const;
export type ScalarFunction = (typeof SCALAR_FUNCTIONS)[number];

export type FunctionCategory = 'text' | 'number' | 'date' | 'null';

export interface ScalarFunctionInfo {
  category: FunctionCategory;
  /** Short labels of the arguments, in order. The last repeats up to `maxArgs` for variadic functions. */
  args: readonly string[];
  minArgs: number;
  maxArgs: number;
  /** What the function returns; `numeric` decides how values compared with it are bound. */
  numeric: boolean;
  /** Argument positions that are numbers (bound as numbers when they look like one). */
  numericArgs?: readonly number[];
  /** Argument position that must be a DATE_FORMAT format value. */
  formatArg?: number;
  description: string;
}

export const SCALAR_FUNCTION_INFO: Record<ScalarFunction, ScalarFunctionInfo> = {
  CONCAT: {
    category: 'text',
    args: ['text'],
    minArgs: 1,
    maxArgs: 16,
    numeric: false,
    description: 'Joins text together',
  },
  UPPER: {
    category: 'text',
    args: ['text'],
    minArgs: 1,
    maxArgs: 1,
    numeric: false,
    description: 'Upper case',
  },
  LOWER: {
    category: 'text',
    args: ['text'],
    minArgs: 1,
    maxArgs: 1,
    numeric: false,
    description: 'Lower case',
  },
  TRIM: {
    category: 'text',
    args: ['text'],
    minArgs: 1,
    maxArgs: 1,
    numeric: false,
    description: 'Removes leading and trailing spaces',
  },
  SUBSTRING: {
    category: 'text',
    args: ['text', 'start (1 = first)', 'length'],
    minArgs: 2,
    maxArgs: 3,
    numeric: false,
    numericArgs: [1, 2],
    description: 'Part of the text',
  },
  LENGTH: {
    category: 'text',
    args: ['text'],
    minArgs: 1,
    maxArgs: 1,
    numeric: true,
    description: 'Length in bytes',
  },
  CHAR_LENGTH: {
    category: 'text',
    args: ['text'],
    minArgs: 1,
    maxArgs: 1,
    numeric: true,
    description: 'Length in characters',
  },
  REPLACE: {
    category: 'text',
    args: ['text', 'find', 'replace with'],
    minArgs: 3,
    maxArgs: 3,
    numeric: false,
    description: 'Replaces every occurrence',
  },
  COALESCE: {
    category: 'null',
    args: ['value'],
    minArgs: 1,
    maxArgs: 16,
    numeric: false,
    description: 'First value that is not NULL',
  },
  IFNULL: {
    category: 'null',
    args: ['value', 'if NULL'],
    minArgs: 2,
    maxArgs: 2,
    numeric: false,
    description: 'A fallback for NULL',
  },
  ROUND: {
    category: 'number',
    args: ['number', 'decimals'],
    minArgs: 1,
    maxArgs: 2,
    numeric: true,
    numericArgs: [0, 1],
    description: 'Rounds to a number of decimals',
  },
  ABS: {
    category: 'number',
    args: ['number'],
    minArgs: 1,
    maxArgs: 1,
    numeric: true,
    numericArgs: [0],
    description: 'Absolute value',
  },
  CEIL: {
    category: 'number',
    args: ['number'],
    minArgs: 1,
    maxArgs: 1,
    numeric: true,
    numericArgs: [0],
    description: 'Rounds up',
  },
  FLOOR: {
    category: 'number',
    args: ['number'],
    minArgs: 1,
    maxArgs: 1,
    numeric: true,
    numericArgs: [0],
    description: 'Rounds down',
  },
  DATE: {
    category: 'date',
    args: ['date/time'],
    minArgs: 1,
    maxArgs: 1,
    numeric: false,
    description: 'The date part',
  },
  YEAR: {
    category: 'date',
    args: ['date'],
    minArgs: 1,
    maxArgs: 1,
    numeric: true,
    description: 'Year',
  },
  MONTH: {
    category: 'date',
    args: ['date'],
    minArgs: 1,
    maxArgs: 1,
    numeric: true,
    description: 'Month (1–12)',
  },
  DAY: {
    category: 'date',
    args: ['date'],
    minArgs: 1,
    maxArgs: 1,
    numeric: true,
    description: 'Day of the month',
  },
  DATE_FORMAT: {
    category: 'date',
    args: ['date', 'format'],
    minArgs: 2,
    maxArgs: 2,
    numeric: false,
    formatArg: 1,
    description: 'Formats a date as text',
  },
  DATEDIFF: {
    category: 'date',
    args: ['later date', 'earlier date'],
    minArgs: 2,
    maxArgs: 2,
    numeric: true,
    description: 'Days between two dates',
  },
  NOW: {
    category: 'date',
    args: [],
    minArgs: 0,
    maxArgs: 0,
    numeric: false,
    description: 'Current date and time',
  },
  CURDATE: {
    category: 'date',
    args: [],
    minArgs: 0,
    maxArgs: 0,
    numeric: false,
    description: 'Current date',
  },
};

export const ARITHMETIC_OPERATORS = ['add', 'subtract', 'multiply', 'divide'] as const;
export type ArithmeticOperator = (typeof ARITHMETIC_OPERATORS)[number];
export const ARITHMETIC_SQL: Record<ArithmeticOperator, string> = {
  add: '+',
  subtract: '-',
  multiply: '*',
  divide: '/',
};

export const CAST_TYPES = [
  'signed',
  'unsigned',
  'decimal',
  'char',
  'date',
  'datetime',
  'time',
] as const;
export type CastType = (typeof CAST_TYPES)[number];
export const CAST_SQL: Record<CastType, string> = {
  signed: 'SIGNED',
  unsigned: 'UNSIGNED',
  decimal: 'DECIMAL',
  char: 'CHAR',
  date: 'DATE',
  datetime: 'DATETIME',
  time: 'TIME',
};
/** Decimal places for CAST(… AS DECIMAL(65, scale)). */
export const CAST_MAX_SCALE = 30;

export const WINDOW_FUNCTIONS = [
  'ROW_NUMBER',
  'RANK',
  'DENSE_RANK',
  'LAG',
  'LEAD',
  'SUM',
  'AVG',
  'COUNT',
  'MIN',
  'MAX',
] as const;
export type WindowFunction = (typeof WINDOW_FUNCTIONS)[number];
/** Ranking functions take no argument; LAG/LEAD take a value and an optional row offset. */
export const RANKING_WINDOW_FUNCTIONS: readonly WindowFunction[] = [
  'ROW_NUMBER',
  'RANK',
  'DENSE_RANK',
];
export const OFFSET_WINDOW_FUNCTIONS: readonly WindowFunction[] = ['LAG', 'LEAD'];
export const WINDOW_MAX_OFFSET = 1000;

/**
 * A MySQL JSON path limited to member names, array indexes and wildcards:
 * `$`, `$.a.b`, `$.items[0].sku`, `$.tags[*]`, `$.*`. Quoted member names and `**` are not
 * accepted. No quotes or backslashes can appear, and the path is still sent as a parameter.
 */
export const JSON_PATH_PATTERN =
  /^\$(?:\.(?:[A-Za-z_$][A-Za-z0-9_$]*|\*)|\[(?:\d{1,9}|\*|last)\])*$/;
/** JSON_CONTAINS does not accept wildcards in its path. */
export const JSON_EXACT_PATH_PATTERN = /^\$(?:\.[A-Za-z_$][A-Za-z0-9_$]*|\[(?:\d{1,9}|last)\])*$/;
export const JSON_PATH_MAX_LENGTH = 256;

/** DATE_FORMAT specifiers MySQL documents, plus `%%`. Other text is copied as is. */
const DATE_FORMAT_SPECIFIERS = 'aAbcDdefHhIijklMmprSsTUuVvWwXxYy%';
export const DATE_FORMAT_PATTERN = new RegExp(
  `^(?:[^%'"\\\\\\u0000]|%[${DATE_FORMAT_SPECIFIERS}])*$`,
);
export const DATE_FORMAT_MAX_LENGTH = 64;
/** Formats the UI offers. Any format matching DATE_FORMAT_PATTERN is accepted. */
export const DATE_FORMAT_PRESETS = [
  { format: '%Y-%m-%d', label: '2026-01-31' },
  { format: '%Y-%m', label: '2026-01' },
  { format: '%Y', label: '2026' },
  { format: '%d/%m/%Y', label: '31/01/2026' },
  { format: '%m/%d/%Y', label: '01/31/2026' },
  { format: '%d %b %Y', label: '31 Jan 2026' },
  { format: '%b %Y', label: 'Jan 2026' },
  { format: '%Y-%m-%d %H:%i', label: '2026-01-31 14:05' },
  { format: '%H:%i:%s', label: '14:05:09' },
  { format: '%W', label: 'Saturday (weekday)' },
] as const;

export type SqlFeature = 'window' | 'cte';
export const SQL_FEATURE_LABEL: Record<SqlFeature, string> = {
  window: 'Window functions',
  cte: 'WITH queries (CTEs)',
};

/**
 * Whether a server version supports a feature: MySQL 8.0+ or MariaDB 10.2+ for
 * window functions and CTEs. Null when the version is unknown or unrecognised,
 * in which case callers let MySQL decide.
 */
export function serverSupports(
  version: string | null | undefined,
  _feature: SqlFeature,
): boolean | null {
  if (!version) return null;
  // MariaDB may report itself as `5.5.5-10.6.12-MariaDB` for old clients.
  const match = /^(\d+)\.(\d+)/.exec(version.replace(/^5\.5\.5-/, ''));
  if (!match) return null;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  if (/mariadb/i.test(version)) return major > 10 || (major === 10 && minor >= 2);
  return major >= 8;
}
