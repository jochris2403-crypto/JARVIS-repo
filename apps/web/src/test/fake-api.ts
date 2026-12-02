import { classifySql } from '@jarvis/shared';
import type {
  Cell,
  ColumnInfo,
  ConditionItem,
  ConnectionCreateInput,
  ConnectionProfile,
  DatabaseSchema,
  HealthResponse,
  QueryResult,
  QuerySpec,
  SqlResult,
  TableInfo,
} from '@jarvis/shared';
import { vi } from 'vitest';
import { createFakeLibrary, handleLibrary, type FakeLibrary } from './fake-library';

export const HEALTH: HealthResponse = {
  status: 'ok',
  name: 'JARVIS',
  version: '0.1.0',
  uptimeSeconds: 125,
  nodeVersion: 'v24.0.0',
  serverTime: '2026-01-01T00:00:00.000Z',
};

function column(name: string, columnType = 'varchar(80)', isPrimaryKey = false): ColumnInfo {
  return {
    name,
    position: 1,
    dataType: columnType.replace(/[ (].*/, ''),
    columnType,
    nullable: !isPrimaryKey,
    defaultValue: null,
    isPrimaryKey,
    autoIncrement: isPrimaryKey,
    generated: false,
    extra: '',
    comment: '',
    charMaxLength: null,
    numericPrecision: null,
    numericScale: null,
  };
}

function table(name: string, overrides: Partial<TableInfo> = {}): TableInfo {
  return {
    name,
    type: 'table',
    engine: 'InnoDB',
    rowEstimate: 4,
    dataBytes: 16384,
    indexBytes: 16384,
    collation: 'utf8mb4_0900_ai_ci',
    comment: '',
    createdAt: '2026-01-01 00:00:00',
    updatedAt: null,
    autoIncrement: null,
    columns: [column('id', 'int unsigned', true)],
    primaryKey: ['id'],
    indexes: [],
    foreignKeys: [],
    checks: [],
    ...overrides,
  };
}

export const DEMO_SCHEMA: DatabaseSchema = {
  database: 'shop',
  tables: [
    table('customers', {
      columns: [column('id', 'int unsigned', true), column('name'), column('country', 'char(2)')],
    }),
    table('orders', {
      columns: [
        column('id', 'int unsigned', true),
        column('customer_id', 'int unsigned'),
        column('total', 'decimal(10,2)'),
      ],
      indexes: [
        {
          name: 'idx_order_customer',
          unique: false,
          primary: false,
          type: 'BTREE',
          columns: [{ name: 'customer_id', subPart: null }],
        },
      ],
      checks: [{ name: 'chk_order_total', clause: '(`total` >= 0)', enforced: true }],
      foreignKeys: [
        {
          name: 'fk_order_customer',
          columns: ['customer_id'],
          referencedSchema: 'shop',
          referencedTable: 'customers',
          referencedColumns: ['id'],
          onUpdate: 'NO ACTION',
          onDelete: 'CASCADE',
        },
      ],
    }),
    table('recent_orders', {
      type: 'view',
      // Views have no keys or indexes.
      columns: [column('id', 'int unsigned'), column('total', 'decimal(10,2)')],
      primaryKey: [],
      indexes: [],
      engine: null,
      rowEstimate: null,
      dataBytes: null,
      indexBytes: null,
    }),
  ],
  relationships: [
    {
      id: 'fk:orders:fk_order_customer',
      source: 'foreign-key',
      constraintName: 'fk_order_customer',
      fromTable: 'orders',
      fromColumns: ['customer_id'],
      toSchema: 'shop',
      toTable: 'customers',
      toColumns: ['id'],
      cardinality: 'many-to-one',
      onUpdate: 'NO ACTION',
      onDelete: 'CASCADE',
    },
  ],
  routines: [
    {
      name: 'close_order',
      type: 'procedure',
      parameters: [
        { name: 'order_id', mode: 'IN', dataType: 'int unsigned' },
        { name: 'closed', mode: 'OUT', dataType: 'tinyint(1)' },
      ],
      returns: null,
      deterministic: false,
      dataAccess: 'MODIFIES SQL DATA',
      securityType: 'DEFINER',
      definer: 'root@localhost',
      comment: 'Marks an order closed',
      createdAt: '2026-01-01 00:00:00',
      modifiedAt: '2026-01-01 00:00:00',
    },
    {
      name: 'order_tax',
      type: 'function',
      parameters: [{ name: 'amount', mode: 'IN', dataType: 'decimal(10,2)' }],
      returns: 'decimal(10,2)',
      deterministic: true,
      dataAccess: 'NO SQL',
      securityType: 'DEFINER',
      definer: 'root@localhost',
      comment: '',
      createdAt: '2026-01-01 00:00:00',
      modifiedAt: '2026-01-01 00:00:00',
    },
  ],
  triggers: [
    {
      name: 'trg_order_audit',
      table: 'orders',
      timing: 'AFTER',
      event: 'INSERT',
      actionOrder: 1,
      definer: 'root@localhost',
      createdAt: '2026-01-01 00:00:00',
    },
  ],
  loadedAt: '2026-01-01T00:00:00.000Z',
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const fail = (status: number, code: string, message: string) =>
  json({ error: { code, message } }, status);

export interface FakeApi {
  /** Every request made, for asserting on what was (and was not) sent. */
  requests: { method: string; path: string; body: unknown }[];
  profiles: ConnectionProfile[];
  /** Passwords the fake accepts when testing/connecting. Anything else is "access denied". */
  validPassword: string;
  online: boolean;
  /** What `query/execute` answers with. Tests may replace it. */
  queryResult: Omit<QueryResult, 'sql' | 'displaySql' | 'limit' | 'offset'>;
  /** When set, `query/execute` fails with this error instead. */
  queryError: { status: number; code: string; message: string } | null;
  /** What `sql/execute` answers with once a write is confirmed (reads too). */
  sqlResult: SqlResult;
  /** Exact row counts `tables/:t/count` answers with, by table. */
  rowCounts: Record<string, number>;
  /** Objects whose definition the account may not see (`kind:name`): DDL comes back null. */
  hiddenDefinitions: string[];
  /**
   * Rows by table for specs on alias `t` (the Data Explorer's): execute then filters,
   * sorts, pages and counts them like the server would, for the operators it uses.
   */
  tableRows: Record<string, Record<string, Cell>[]>;
  /** Export requests received (the download itself is not simulated). */
  exports: unknown[];
  /** What `structure/preview` answers with (the fake does not generate DDL). */
  structurePreview: {
    statements: string[];
    risk: 'safe' | 'caution' | 'destructive';
    explanations: string[];
  };
  /** When set, `structure/apply` fails with this error (e.g. a MySQL error). */
  structureApplyError: { status: number; code: string; message: string } | null;
  /** When set, `changes/apply` fails with this error (e.g. a stale-data CONFLICT). */
  rowChangeError: { status: number; code: string; message: string; details?: unknown } | null;
  /** Databases `/databases` lists; Database Management creates and drops in it. */
  databases: { name: string; charset: string; collation: string; system: boolean }[];
  /** Database Management operations applied, in order. */
  manageApplied: { action: string; [key: string]: unknown }[];
  /** When set, `manage/apply` fails with this error (e.g. a MySQL privilege error). */
  manageApplyError: { status: number; code: string; message: string } | null;
  /** Query history, saved queries and the Overview metadata (fake-library.ts). */
  library: FakeLibrary;
  /** Login state. `required: false` mirrors a server running without a password. */
  auth: { required: boolean; signedIn: boolean; username: string; password: string };
}

type Row = Record<string, Cell>;

function matches(row: Row, item: ConditionItem): boolean {
  if (item.kind === 'group') {
    return item.op === 'or'
      ? item.items.some((i) => matches(row, i))
      : item.items.every((i) => matches(row, i));
  }
  // Subquery and JSON conditions come only from the visual builder, which never reaches here.
  if (item.kind !== 'condition') return true;
  if (item.left.kind !== 'column') return true;
  const value = row[item.left.column.column] ?? null;
  const text = value === null ? null : String(value);
  const right = item.right?.kind === 'value' ? String(item.right.value) : '';
  switch (item.operator) {
    case 'isNull':
      return value === null;
    case 'isNotNull':
      return value !== null;
    case 'eq':
      return text === right;
    case 'neq':
      return text !== null && text !== right;
    case 'gt':
      return text !== null && Number(text) > Number(right);
    case 'lt':
      return text !== null && Number(text) < Number(right);
    case 'contains':
      return text !== null && text.toLowerCase().includes(right.toLowerCase());
    case 'startsWith':
      return text !== null && text.toLowerCase().startsWith(right.toLowerCase());
    case 'in':
      return text !== null && (item.values ?? []).map(String).includes(text);
    default:
      return true;
  }
}

/** Runs a single-table Data Explorer spec against in-memory rows. */
function runOnRows(spec: QuerySpec, rows: Row[], sql: string): QueryResult {
  let picked = spec.where ? rows.filter((r) => matches(r, spec.where!)) : [...rows];
  const base = { sql, displaySql: sql, durationMs: 2, limit: spec.limit, offset: spec.offset };
  if (spec.select[0]?.kind === 'aggregate') {
    return {
      ...base,
      columns: [{ name: 'rows', table: null, dataType: 'bigint', numeric: true }],
      rows: [[picked.length]],
      rowCount: 1,
    };
  }
  for (const key of [...spec.orderBy].reverse()) {
    if (key.expr.kind !== 'column') continue;
    const column = key.expr.column.column;
    const sign = key.direction === 'desc' ? -1 : 1;
    picked = [...picked].sort((a, b) => {
      const x = a[column] ?? null;
      const y = b[column] ?? null;
      if (x === y) return 0;
      if (x === null) return -sign;
      if (y === null) return sign;
      return (x < y ? -1 : 1) * sign;
    });
  }
  const columns = spec.select.flatMap((s) => (s.kind === 'column' ? [s.column.column] : []));
  const page = picked.slice(spec.offset, spec.offset + spec.limit);
  return {
    ...base,
    columns: columns.map((name) => ({ name, table: 't', dataType: 'varchar', numeric: false })),
    rows: page.map((r) => columns.map((c) => r[c] ?? null)),
    rowCount: page.length,
  };
}

/** A recognisable stand-in for server-side compilation: enough to tell queries apart. */
function describeSpec(spec: QuerySpec): string {
  const joins = spec.joins.map((j) => ` ${j.type.toUpperCase()} JOIN ${j.table}`).join('');
  return `SELECT ${spec.select.length || '*'} FROM ${spec.from.table}${joins} LIMIT ${spec.limit}`;
}

/** Database Management endpoints: previews are schematic, guards mirror the server's. */
function fakeManage(
  state: FakeApi,
  profile: ConnectionProfile,
  rest: string,
  body: Record<string, unknown> | undefined,
): Response {
  if (rest === '/manage/databases') {
    return json({
      databases: state.databases.map((d) => ({
        ...d,
        tables: d.name === 'shop' ? 2 : 0,
        views: d.name === 'shop' ? 1 : 0,
        routines: d.name === 'shop' ? 2 : 0,
        triggers: d.name === 'shop' ? 1 : 0,
        dataBytes: d.name === 'shop' ? 32768 : null,
        indexBytes: d.name === 'shop' ? 16384 : null,
        connectionDefault: d.name === profile.database,
      })),
    });
  }
  if (rest === '/manage/charsets') {
    return json({
      defaultCharset: 'utf8mb4',
      defaultCollation: 'utf8mb4_0900_ai_ci',
      charsets: [
        {
          name: 'latin1',
          description: 'cp1252 West European',
          defaultCollation: 'latin1_swedish_ci',
        },
        { name: 'utf8mb4', description: 'UTF-8 Unicode', defaultCollation: 'utf8mb4_0900_ai_ci' },
      ],
      collations: [
        { name: 'latin1_swedish_ci', charset: 'latin1', isDefault: true },
        { name: 'utf8mb4_0900_ai_ci', charset: 'utf8mb4', isDefault: true },
        { name: 'utf8mb4_bin', charset: 'utf8mb4', isDefault: false },
      ],
    });
  }
  if (profile.readOnly) return fail(403, 'READ_ONLY', 'This connection is read-only.');
  const op = (body?.operation ?? {}) as { action: string; [key: string]: unknown };
  const name = String(op.name ?? op.table ?? '');
  const destructive = /^(drop|truncate)/.test(op.action);
  const typedConfirmation =
    op.action === 'dropDatabase' || op.action === 'truncateTable' ? name : null;
  const database = String(op.database ?? op.name);
  const statements = [`${op.action.replace(/[A-Z]/g, (c) => ` ${c}`).toUpperCase()} \`${name}\``];
  if (rest === '/manage/preview') {
    return json({
      action: op.action,
      statements,
      risk: destructive ? 'destructive' : 'safe',
      summary: `Would ${op.action} ${name}.`,
      consequences: destructive ? ['This cannot be undone.'] : [],
      typedConfirmation,
      database,
    });
  }
  if (rest === '/manage/apply') {
    if (body?.confirm !== true) return fail(428, 'CONFIRMATION_REQUIRED', 'Confirm to continue.');
    if (typedConfirmation !== null && body.confirmText !== typedConfirmation) {
      return fail(428, 'CONFIRMATION_REQUIRED', `Type "${typedConfirmation}" to confirm.`);
    }
    const error = state.manageApplyError;
    if (error) return fail(error.status, error.code, error.message);
    state.manageApplied.push(op);
    if (op.action === 'createDatabase') {
      state.databases = [
        ...state.databases,
        { name, charset: 'utf8mb4', collation: 'utf8mb4_0900_ai_ci', system: false },
      ];
    }
    if (op.action === 'dropDatabase')
      state.databases = state.databases.filter((d) => d.name !== name);
    return json({
      action: op.action,
      statements,
      database,
      name: String(op.newName ?? name),
      warningCount: 0,
      durationMs: 3,
    });
  }
  return fail(404, 'NOT_FOUND', 'Not found');
}

/**
 * Stubs `fetch` with an in-memory implementation of the JARVIS API, faithful
 * to the real contract (shapes, status codes, password never returned).
 */
export function installFakeApi(
  initial: Partial<Pick<FakeApi, 'profiles' | 'online'>> & {
    auth?: Partial<FakeApi['auth']>;
  } = {},
): FakeApi {
  const state: FakeApi = {
    requests: [],
    library: createFakeLibrary(),
    profiles: initial.profiles ?? [],
    validPassword: 's3cret',
    online: initial.online ?? true,
    queryResult: {
      columns: [
        { name: 'id', table: 'customers', dataType: 'long', numeric: true },
        { name: 'name', table: 'customers', dataType: 'var_string', numeric: false },
      ],
      rows: [
        [1, 'Ada'],
        [2, null],
      ],
      rowCount: 2,
      durationMs: 12,
    },
    queryError: null,
    sqlResult: {
      kind: 'rows',
      statement: 'SELECT',
      columns: [{ name: 'n', table: null, dataType: 'bigint', numeric: true }],
      rows: [[42]],
      rowCount: 1,
      truncated: false,
      resultSets: 1,
      durationMs: 4,
    },
    rowCounts: { customers: 1234, orders: 56 },
    hiddenDefinitions: [],
    tableRows: {
      customers: Array.from({ length: 30 }, (_, i) => ({
        id: i + 1,
        name: i === 4 ? null : `Customer ${i + 1}`,
        country: i % 3 === 0 ? 'IN' : 'GB',
      })),
      orders: [
        { id: 1, customer_id: 1, total: '10.00' },
        { id: 2, customer_id: 1, total: '25.50' },
        { id: 3, customer_id: 2, total: '7.25' },
      ],
    },
    exports: [],
    structurePreview: {
      statements: ['ALTER TABLE `shop`.`orders` DROP COLUMN `total`'],
      risk: 'destructive',
      explanations: ['Permanently deletes total.'],
    },
    structureApplyError: null,
    rowChangeError: null,
    databases: [
      {
        name: 'information_schema',
        charset: 'utf8mb3',
        collation: 'utf8mb3_general_ci',
        system: true,
      },
      { name: 'shop', charset: 'utf8mb4', collation: 'utf8mb4_0900_ai_ci', system: false },
    ],
    manageApplied: [],
    manageApplyError: null,
    auth: {
      required: false,
      signedIn: false,
      username: 'admin',
      password: 'correct horse',
      ...initial.auth,
    },
  };
  const passwords = new Map<string, string>();
  let nextId = 1;
  const newId = () => `00000000-0000-4000-8000-${String(nextId++).padStart(12, '0')}`;

  const toProfile = (
    id: string,
    input: ConnectionCreateInput,
    previous?: ConnectionProfile,
  ): ConnectionProfile => {
    const { password: _password, ...settings } = input;
    return {
      id,
      ...settings,
      hasPassword: (passwords.get(id) ?? '') !== '',
      createdAt: previous?.createdAt ?? '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      lastConnectedAt: previous?.lastConnectedAt ?? null,
      connected: previous?.connected ?? false,
      serverVersion: previous?.serverVersion ?? null,
    };
  };

  const handler = async (url: string, init?: RequestInit): Promise<Response> => {
    if (!state.online) throw new TypeError('Failed to fetch');
    const method = init?.method ?? 'GET';
    const path = url.replace(/^\/api/, '');
    const body = init?.body
      ? (JSON.parse(init.body as string) as Record<string, unknown>)
      : undefined;
    state.requests.push({ method, path, body });

    if (path === '/health') return json(HEALTH);
    if (path === '/git/info')
      return json({
        available: true,
        version: '2.53.0',
        userName: 'Tony Stark',
        userEmail: 'tony@stark.test',
        homeDir: '/home/tony',
      });
    if (path === '/git/repos' && method === 'GET') return json([]);

    const { auth } = state;
    const session = () =>
      auth.required
        ? {
            authRequired: true,
            authenticated: auth.signedIn,
            username: auth.signedIn ? auth.username : null,
          }
        : { authRequired: false, authenticated: true, username: null };
    if (path === '/auth/session') return json(session());
    if (path === '/auth/login' && method === 'POST') {
      if (auth.required && (body?.username !== auth.username || body?.password !== auth.password))
        return fail(401, 'UNAUTHORIZED', 'Incorrect username or password');
      auth.signedIn = true;
      return json(session());
    }
    if (path === '/auth/logout' && method === 'POST') {
      auth.signedIn = false;
      return new Response(null, { status: 204 });
    }
    if (auth.required && !auth.signedIn) return fail(401, 'UNAUTHORIZED', 'Sign in to continue');
    if (/^\/query-executions\/[^/]+\/cancel$/.test(path)) return json({ cancelled: true });
    const libraryResponse = handleLibrary(state.library, method, path, body);
    if (libraryResponse) return libraryResponse;
    if (path === '/connections' && method === 'GET') return json({ connections: state.profiles });

    if (path === '/connections' && method === 'POST') {
      const input = body as unknown as ConnectionCreateInput;
      if (state.profiles.some((p) => p.name.toLowerCase() === input.name.toLowerCase())) {
        return fail(409, 'CONFLICT', `A connection named "${input.name}" already exists`);
      }
      const id = newId();
      passwords.set(id, input.password);
      const profile = toProfile(id, input);
      state.profiles = [...state.profiles, profile];
      return json(profile, 201);
    }

    if (path === '/connections/test' && method === 'POST') {
      const password =
        (body?.password as string | undefined) ?? passwords.get(body?.id as string) ?? '';
      if (password !== state.validPassword) {
        return fail(502, 'DB_CONNECTION_FAILED', 'Access denied. Check the username and password.');
      }
      return json({
        ok: true,
        serverVersion: '8.0.45',
        authenticatedAs: `${String(body?.user)}@localhost`,
        latencyMs: 7,
      });
    }

    const match = /^\/connections\/([^/]+)(\/.*)?$/.exec(path);
    const profile = match ? state.profiles.find((p) => p.id === match[1]) : undefined;
    if (!match || !profile) return fail(404, 'NOT_FOUND', 'Connection not found');
    const rest = match[2] ?? '';
    const replace = (next: ConnectionProfile) => {
      state.profiles = state.profiles.map((p) => (p.id === next.id ? next : p));
      return json(next);
    };

    if (rest === '' && method === 'PUT') {
      const input = body as unknown as ConnectionCreateInput;
      if (input.password !== undefined) passwords.set(profile.id, input.password);
      return replace(toProfile(profile.id, input, profile));
    }
    if (rest === '' && method === 'DELETE') {
      state.profiles = state.profiles.filter((p) => p.id !== profile.id);
      return json({ deleted: true });
    }
    if (rest === '/connect') {
      if (passwords.get(profile.id) !== state.validPassword) {
        return fail(502, 'DB_CONNECTION_FAILED', 'Access denied. Check the username and password.');
      }
      return replace({
        ...profile,
        connected: true,
        serverVersion: '8.0.45',
        lastConnectedAt: '2026-01-02T00:00:00.000Z',
      });
    }
    if (rest === '/disconnect')
      return replace({ ...profile, connected: false, serverVersion: null });
    if (!profile.connected) return fail(409, 'NOT_CONNECTED', 'This connection is not open.');
    if (rest.startsWith('/manage/')) return fakeManage(state, profile, rest, body);
    if (rest === '/databases') return json({ databases: state.databases });
    if (rest === '/databases/shop/schema') return json(DEMO_SCHEMA);
    if (rest === '/databases/shop/overview') return json(state.library.overview);
    const ddl = /^\/databases\/shop\/objects\/([^/]+)\/([^/]+)\/ddl$/.exec(rest);
    if (ddl) {
      const kind = ddl[1]!;
      const name = decodeURIComponent(ddl[2]!);
      const exists =
        DEMO_SCHEMA.tables.some((t) => t.type === kind && t.name === name) ||
        DEMO_SCHEMA.routines.some((r) => r.type === kind && r.name === name) ||
        (kind === 'trigger' && DEMO_SCHEMA.triggers.some((t) => t.name === name));
      if (!exists) return fail(404, 'NOT_FOUND', `No ${kind} named "${name}"`);
      const hidden = state.hiddenDefinitions.includes(`${kind}:${name}`);
      return json({
        kind,
        name,
        ddl: hidden ? null : `CREATE ${kind.toUpperCase()} \`${name}\` (fake definition)`,
      });
    }
    const count = /^\/databases\/shop\/tables\/([^/]+)\/count$/.exec(rest);
    if (count && method === 'POST') {
      const table = decodeURIComponent(count[1]!);
      const rows = state.rowCounts[table];
      if (rows === undefined) return fail(404, 'NOT_FOUND', `No table named "${table}"`);
      return json({ table, rows, durationMs: 3 });
    }
    if (rest === '/databases/shop/query/compile') {
      const sql = describeSpec(body as unknown as QuerySpec);
      return json({ sql, params: [], displaySql: sql });
    }
    if (rest === '/databases/shop/query/execute') {
      if (state.queryError) {
        return fail(state.queryError.status, state.queryError.code, state.queryError.message);
      }
      const spec = (body as { query: QuerySpec }).query;
      const sql = describeSpec(spec);
      const rows = spec.from.alias === 't' ? state.tableRows[spec.from.table] : undefined;
      if (rows) return json(runOnRows(spec, rows, sql));
      return json({
        ...state.queryResult,
        sql,
        displaySql: sql,
        limit: spec.limit,
        offset: spec.offset,
      });
    }
    if (rest === '/databases/shop/sql/execute') {
      // Mirrors the server's guards: writes need confirmation and a writable connection.
      const request = body as { sql: string; confirmWrite?: boolean };
      const classification = classifySql(request.sql);
      if (classification.kind === 'write') {
        if (profile.readOnly) return fail(403, 'READ_ONLY', 'This connection is read-only.');
        if (!request.confirmWrite) {
          return json(
            {
              error: {
                code: 'CONFIRMATION_REQUIRED',
                message: 'needs confirmation',
                details: { statement: classification.statement, warnings: classification.warnings },
              },
            },
            428,
          );
        }
      }
      return json(state.sqlResult);
    }
    const changes = /^\/databases\/shop\/tables\/([^/]+)\/changes\/(preview|apply)$/.exec(rest);
    if (changes && method === 'POST') {
      // Record editing against the in-memory rows, keyed by `id` like the demo tables.
      if (profile.readOnly) return fail(403, 'READ_ONLY', 'This connection is read-only.');
      const tableName = decodeURIComponent(changes[1]!);
      const rows = state.tableRows[tableName];
      if (!rows) return fail(404, 'NOT_FOUND', `No table named "${tableName}"`);
      type FakeChange = {
        id: string;
        kind: 'insert' | 'update' | 'delete';
        keys?: Record<string, unknown>[];
        values?: Record<string, unknown>;
      };
      const request = body as { changes: FakeChange[]; confirm?: boolean };
      const matches = (row: Row, key: Record<string, unknown>) =>
        Object.entries(key).every(([k, v]) => String(row[k]) === String(v));
      const toCell = (v: unknown): Cell =>
        v === null || typeof v !== 'object'
          ? (v as Cell)
          : 'hex' in v
            ? {
                binary: String((v as { hex: string }).hex),
                bytes: String((v as { hex: string }).hex).length / 2,
              }
            : null;
      if (changes[2] === 'preview') {
        return json({
          table: tableName,
          warnings: [],
          durationMs: 3,
          statements: request.changes.map((c) => {
            const matched =
              c.kind === 'insert'
                ? 1
                : rows.filter((r) => c.keys!.some((k) => matches(r, k))).length;
            const requested = c.kind === 'insert' ? 1 : c.keys!.length;
            const sql = `${c.kind.toUpperCase()} \`${tableName}\` ${JSON.stringify(c.values ?? c.keys)}`;
            return {
              changeId: c.id,
              kind: c.kind,
              sql,
              displaySql: sql,
              requestedRows: requested,
              matchedRows: matched,
              cascades: [],
              warnings: matched === requested ? [] : ['No row matches this key any more.'],
            };
          }),
        });
      }
      if (!request.confirm) return fail(428, 'CONFIRMATION_REQUIRED', 'Confirm the changes.');
      const failure = state.rowChangeError;
      if (failure) {
        return json(
          { error: { code: failure.code, message: failure.message, details: failure.details } },
          failure.status,
        );
      }
      const results = request.changes.map((c) => {
        if (c.kind === 'insert') {
          const id = Math.max(0, ...rows.map((r) => Number(r.id))) + 1;
          const row: Row = { id };
          for (const [k, v] of Object.entries(c.values ?? {})) row[k] = toCell(v);
          rows.push(row);
          return { changeId: c.id, kind: c.kind, affectedRows: 1, changedRows: null, insertId: id };
        }
        const hit = rows.filter((r) => c.keys!.some((k) => matches(r, k)));
        if (c.kind === 'update') {
          for (const r of hit)
            for (const [k, v] of Object.entries(c.values ?? {})) r[k] = toCell(v);
        } else {
          for (const r of hit) rows.splice(rows.indexOf(r), 1);
        }
        return {
          changeId: c.id,
          kind: c.kind,
          affectedRows: hit.length,
          changedRows: null,
          insertId: null,
        };
      });
      return json({ table: tableName, results, durationMs: 4 });
    }
    if (rest === '/databases/shop/structure/preview' && method === 'POST') {
      const change = (body as { change: { kind: string; table: string; newName?: string } }).change;
      const table =
        change.kind === 'dropTable'
          ? null
          : change.kind === 'renameTable'
            ? change.newName!
            : change.table;
      return json({ ...state.structurePreview, table });
    }
    if (rest === '/databases/shop/structure/apply' && method === 'POST') {
      const request = body as {
        change: { kind: string; table: string; newName?: string };
        confirm?: boolean;
      };
      if (profile.readOnly) return fail(403, 'READ_ONLY', 'This connection is read-only.');
      if (!request.confirm) return fail(428, 'CONFIRMATION_REQUIRED', 'Needs confirmation.');
      const e = state.structureApplyError;
      if (e) return fail(e.status, e.code, e.message);
      const { change } = request;
      const table =
        change.kind === 'dropTable'
          ? null
          : change.kind === 'renameTable'
            ? change.newName!
            : change.table;
      return json({
        statements: state.structurePreview.statements,
        table,
        warningCount: 0,
        durationMs: 3,
      });
    }
    if (rest === '/databases/shop/exports' && method === 'POST') {
      state.exports.push(body);
      return json({ url: '/api/exports/fake-token', expiresAt: '2026-01-01T00:01:00.000Z' });
    }
    return fail(404, 'NOT_FOUND', 'Not found');
  };

  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => handler(String(input), init)),
  );
  return state;
}
