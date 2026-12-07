import type { Pool, RowDataPacket } from 'mysql2/promise';
import {
  OVERVIEW_SERVER_VARIABLES,
  OVERVIEW_STATUS_VARIABLES,
  type DatabaseOverview,
  type OverviewSection,
} from '@jarvis/shared';
import type { ConnectionManager } from '../db/connection-manager.js';
import { toQueryError } from '../db/mysql-errors.js';
import { AppError } from '../errors/app-error.js';
import { toCassandraQueryError } from '../db/cassandra.js';
import { toPgQueryError } from '../db/postgres.js';
import { loadKeyspaceOverview } from '../introspection/cassandra-introspector.js';
import { loadPgOverview } from '../introspection/postgres-introspector.js';
import { toClickHouseQueryError } from '../db/clickhouse.js';
import { toElasticQueryError } from '../db/elasticsearch.js';
import { loadClickHouseOverview } from '../introspection/clickhouse-introspector.js';
import { loadElasticOverview } from '../introspection/elasticsearch-introspector.js';

const SECTION_TIMEOUT_MS = 15_000;

const numberOrNull = (value: unknown): number | null => {
  if (value == null) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};
const textOrNull = (value: unknown): string | null => (value == null ? null : String(value));

/**
 * Server- and database-level metadata for the Overview dashboard (what the schema
 * itself does not hold). Each section is read on its own: one the account may not
 * read (e.g. SHOW GLOBAL STATUS without privileges on some servers) is reported in
 * `unavailable` instead of failing the whole dashboard. Lost connections still fail.
 * Every query is read-only and binds the database name as a parameter.
 */
export class OverviewService {
  constructor(private readonly manager: ConnectionManager) {}

  async overview(connectionId: string, database: string): Promise<DatabaseOverview> {
    const engine = this.manager.engine(connectionId);
    if (engine === 'postgres') {
      return loadPgOverview(this.manager.getPg(connectionId), database).catch((e: unknown) => {
        throw toPgQueryError(e);
      });
    }
    if (engine === 'cassandra') {
      return loadKeyspaceOverview(this.manager.getCassandra(connectionId), database).catch(
        (e: unknown) => {
          throw toCassandraQueryError(e);
        },
      );
    }
    if (engine === 'clickhouse') {
      return loadClickHouseOverview(this.manager.getClickHouse(connectionId), database).catch(
        (e: unknown) => {
          throw toClickHouseQueryError(e);
        },
      );
    }
    if (engine === 'elasticsearch') {
      return loadElasticOverview(this.manager.getElastic(connectionId), database).catch(
        (e: unknown) => {
          throw toElasticQueryError(e);
        },
      );
    }
    const pool = this.manager.getPool(connectionId);
    const unavailable: OverviewSection[] = [];
    const section = async <T>(name: OverviewSection, read: () => Promise<T>, fallback: T) => {
      try {
        return await read();
      } catch (error) {
        // An SQL error (it has an errno) means "may not read this"; anything else is a real failure.
        if (typeof (error as { errno?: unknown } | null)?.errno !== 'number') {
          throw error instanceof AppError ? error : toQueryError(error);
        }
        unavailable.push(name);
        return fallback;
      }
    };

    const schemata = await run(
      pool,
      `SELECT DEFAULT_CHARACTER_SET_NAME AS charset, DEFAULT_COLLATION_NAME AS collation
         FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = ?`,
      [database],
    ).catch((error: unknown) => {
      throw error instanceof AppError ? error : toQueryError(error);
    });
    if (schemata.length === 0) throw AppError.notFound(`Database "${database}" not found`);

    const [server, status, variables, sizes, columnCollations, eventCount] = await Promise.all([
      section(
        'server',
        async () => {
          const [row] = await run(
            pool,
            'SELECT VERSION() AS version, @@version_comment AS comment',
          );
          return { version: textOrNull(row?.version), versionComment: textOrNull(row?.comment) };
        },
        { version: null, versionComment: null },
      ),
      section('status', () => nameValues(pool, 'STATUS', OVERVIEW_STATUS_VARIABLES), []),
      section('variables', () => nameValues(pool, 'VARIABLES', OVERVIEW_SERVER_VARIABLES), []),
      section(
        'sizes',
        async () => {
          const [row] = await run(
            pool,
            `SELECT COALESCE(SUM(DATA_LENGTH), 0) AS dataBytes,
                    COALESCE(SUM(INDEX_LENGTH), 0) AS indexBytes,
                    COALESCE(SUM(DATA_FREE), 0) AS freeBytes
               FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_TYPE = 'BASE TABLE'`,
            [database],
          );
          return {
            dataBytes: numberOrNull(row?.dataBytes) ?? 0,
            indexBytes: numberOrNull(row?.indexBytes) ?? 0,
            freeBytes: numberOrNull(row?.freeBytes) ?? 0,
          };
        },
        null,
      ),
      section(
        'collations',
        async () => {
          const rows = await run(
            pool,
            `SELECT COLLATION_NAME AS collation, COUNT(*) AS columns
               FROM information_schema.COLUMNS
              WHERE TABLE_SCHEMA = ? AND COLLATION_NAME IS NOT NULL
              GROUP BY COLLATION_NAME ORDER BY columns DESC, collation`,
            [database],
          );
          return rows.map((r) => ({
            collation: String(r.collation),
            columns: numberOrNull(r.columns) ?? 0,
          }));
        },
        [],
      ),
      section(
        'events',
        async () => {
          const [row] = await run(
            pool,
            'SELECT COUNT(*) AS n FROM information_schema.EVENTS WHERE EVENT_SCHEMA = ?',
            [database],
          );
          return numberOrNull(row?.n);
        },
        null,
      ),
    ]);

    const uptime = status.find((s) => s.name === 'Uptime');
    return {
      database,
      server: { ...server, uptimeSeconds: uptime ? numberOrNull(uptime.value) : null },
      charset: textOrNull(schemata[0]?.charset),
      collation: textOrNull(schemata[0]?.collation),
      sizes,
      columnCollations,
      eventCount,
      status,
      variables,
      unavailable,
      loadedAt: new Date().toISOString(),
    };
  }
}

async function run(pool: Pool, sql: string, params: unknown[] = []): Promise<RowDataPacket[]> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new AppError('QUERY_TIMEOUT', 'Reading server metadata timed out.')),
      SECTION_TIMEOUT_MS,
    );
  });
  try {
    const [rows] = await Promise.race([pool.query<RowDataPacket[]>(sql, params), timeout]);
    return rows;
  } finally {
    clearTimeout(timer);
  }
}

/** `SHOW GLOBAL STATUS` / `SHOW GLOBAL VARIABLES` for a fixed list of names, in that order. */
async function nameValues(
  pool: Pool,
  kind: 'STATUS' | 'VARIABLES',
  names: readonly string[],
): Promise<{ name: string; value: string }[]> {
  const rows = await run(
    pool,
    `SHOW GLOBAL ${kind} WHERE Variable_name IN (${names.map(() => '?').join(', ')})`,
    [...names],
  );
  const values = new Map(rows.map((r) => [String(r.Variable_name), String(r.Value ?? '')]));
  return names.flatMap((name) => {
    const value = values.get(name);
    return value === undefined ? [] : [{ name, value }];
  });
}
