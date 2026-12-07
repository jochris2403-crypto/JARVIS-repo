import type { ClickHouseClient } from '@clickhouse/client';
import type { Client as ElasticClient } from '@elastic/elasticsearch';
import cassandra from 'cassandra-driver';
import mysql, { type ConnectionOptions, type Pool, type RowDataPacket } from 'mysql2/promise';
import pg from 'pg';
import { getEngine, type DatabaseEngine, type SslConfig } from '@jarvis/shared';
import { AppError } from '../errors/app-error.js';
import type { Logger } from '../lib/logger.js';
import { cassandraIdentify, cassandraOptions, toCassandraConnectionError } from './cassandra.js';
import { clickhouseClient, clickhouseOpen, toClickHouseConnectionError } from './clickhouse.js';
import { elasticClient, elasticIdentify, toElasticConnectionError } from './elasticsearch.js';
import { toConnectionError } from './mysql-errors.js';
import { pgConfig, pgIdentify, toPgConnectionError } from './postgres.js';

/** Everything needed to open a session on any engine. Lives in server memory only. */
export interface ConnectionParams {
  /** Missing means MySQL (connections saved before engines existed). */
  engine?: DatabaseEngine;
  host: string;
  port: number;
  user: string;
  password: string;
  database?: string;
  ssl: SslConfig;
  connectTimeoutMs: number;
  /** Cassandra only: the data centre the driver treats as local. */
  localDataCenter?: string;
}

export interface ServerIdentity {
  serverVersion: string;
  /** The account MySQL authenticated, e.g. `app@localhost`. */
  authenticatedAs: string;
}

type LiveConnection = ServerIdentity &
  (
    | { engine: 'mysql'; pool: Pool }
    | { engine: 'postgres'; pool: pg.Pool }
    | { engine: 'cassandra'; client: cassandra.Client }
    | { engine: 'clickhouse'; client: ClickHouseClient }
    | { engine: 'elasticsearch'; client: ElasticClient; clusterName: string }
  );

const POOL_SIZE = 5;

function baseOptions(params: ConnectionParams): ConnectionOptions {
  return {
    host: params.host,
    port: params.port,
    user: params.user,
    password: params.password,
    database: params.database,
    connectTimeout: params.connectTimeoutMs,
    ssl: params.ssl.enabled
      ? {
          rejectUnauthorized: params.ssl.rejectUnauthorized,
          ...(params.ssl.ca ? { ca: params.ssl.ca } : {}),
        }
      : undefined,
    charset: 'utf8mb4',
    // Dates stay strings (no timezone shifting). Integers beyond JS precision and all
    // DECIMALs stay strings (no rounding); other numbers are numbers.
    dateStrings: true,
    supportBigNumbers: true,
    bigNumberStrings: false,
    // One statement per call: stacked statements can never be smuggled in.
    multipleStatements: false,
  };
}

async function identify(conn: { query: Pool['query'] }): Promise<ServerIdentity> {
  const [rows] = await conn.query<RowDataPacket[]>(
    'SELECT VERSION() AS serverVersion, CURRENT_USER() AS authenticatedAs',
  );
  const row = rows[0];
  return {
    serverVersion: String(row?.serverVersion ?? 'unknown'),
    authenticatedAs: String(row?.authenticatedAs ?? 'unknown'),
  };
}

/**
 * Owns every open database session (MySQL or PostgreSQL pool; Cassandra, ClickHouse or
 * Elasticsearch client), keyed by saved-connection id.
 * Pools are created on connect and destroyed on disconnect or shutdown.
 */
export class ConnectionManager {
  private readonly live = new Map<string, LiveConnection>();

  constructor(private readonly logger: Logger) {}

  /** Opens a single throwaway session to check that the settings work. */
  async test(params: ConnectionParams): Promise<ServerIdentity & { latencyMs: number }> {
    const started = performance.now();
    const latency = () => Math.round(performance.now() - started);
    if (params.engine === 'postgres') {
      const client = new pg.Client(pgConfig(params));
      try {
        await client.connect();
        return { ...(await pgIdentify(client)), latencyMs: latency() };
      } catch (error) {
        throw toPgConnectionError(error, params);
      } finally {
        await client.end().catch(() => undefined);
      }
    }
    if (params.engine === 'cassandra') {
      const client = new cassandra.Client(cassandraOptions(params));
      try {
        await client.connect();
        return { ...(await cassandraIdentify(client, params)), latencyMs: latency() };
      } catch (error) {
        throw toCassandraConnectionError(error, params);
      } finally {
        await client.shutdown().catch(() => undefined);
      }
    }
    if (params.engine === 'clickhouse') {
      const client = clickhouseClient(params);
      try {
        return { ...(await clickhouseOpen(client, params.connectTimeoutMs)), latencyMs: latency() };
      } catch (error) {
        throw toClickHouseConnectionError(error, params);
      } finally {
        await client.close().catch(() => undefined);
      }
    }
    if (params.engine === 'elasticsearch') {
      const client = elasticClient(params);
      try {
        const { clusterName: _cluster, ...identity } = await elasticIdentify(
          client,
          params,
          params.connectTimeoutMs,
        );
        return { ...identity, latencyMs: latency() };
      } catch (error) {
        throw toElasticConnectionError(error, params);
      } finally {
        await client.close().catch(() => undefined);
      }
    }
    let connection: mysql.Connection | undefined;
    try {
      connection = await mysql.createConnection(baseOptions(params));
      const identity = await identify(connection);
      return { ...identity, latencyMs: Math.round(performance.now() - started) };
    } catch (error) {
      throw toConnectionError(error, params);
    } finally {
      // destroy() rather than end(): a half-open socket must not keep the request waiting.
      connection?.destroy();
    }
  }

  /** Opens a pool for `id`, replacing any existing one. Verifies it before returning. */
  async connect(id: string, params: ConnectionParams): Promise<ServerIdentity> {
    await this.disconnect(id);
    const identity =
      params.engine === 'postgres'
        ? await this.connectPg(id, params)
        : params.engine === 'cassandra'
          ? await this.connectCassandra(id, params)
          : params.engine === 'clickhouse'
            ? await this.connectClickHouse(id, params)
            : params.engine === 'elasticsearch'
              ? await this.connectElastic(id, params)
              : await this.connectMysql(id, params);
    this.logger.info('Connection opened', {
      connectionId: id,
      engine: params.engine ?? 'mysql',
      host: params.host,
      port: params.port,
    });
    return identity;
  }

  private async connectPg(id: string, params: ConnectionParams): Promise<ServerIdentity> {
    const pool = new pg.Pool({ ...pgConfig(params), max: POOL_SIZE, idleTimeoutMillis: 60_000 });
    // An idle pooled session that dies (server restart) must not crash the process.
    pool.on('error', (error) =>
      this.logger.warn('PostgreSQL session error', { connectionId: id, error }),
    );
    try {
      const identity = await pgIdentify(pool);
      this.live.set(id, { engine: 'postgres', pool, ...identity });
      return identity;
    } catch (error) {
      await pool.end().catch(() => undefined);
      throw toPgConnectionError(error, params);
    }
  }

  private async connectCassandra(id: string, params: ConnectionParams): Promise<ServerIdentity> {
    const client = new cassandra.Client(cassandraOptions(params));
    try {
      await client.connect();
      const identity = await cassandraIdentify(client, params);
      this.live.set(id, { engine: 'cassandra', client, ...identity });
      return identity;
    } catch (error) {
      await client.shutdown().catch(() => undefined);
      throw toCassandraConnectionError(error, params);
    }
  }

  private async connectClickHouse(id: string, params: ConnectionParams): Promise<ServerIdentity> {
    const client = clickhouseClient(params);
    try {
      const identity = await clickhouseOpen(client, params.connectTimeoutMs);
      this.live.set(id, { engine: 'clickhouse', client, ...identity });
      return identity;
    } catch (error) {
      await client.close().catch(() => undefined);
      throw toClickHouseConnectionError(error, params);
    }
  }

  private async connectElastic(id: string, params: ConnectionParams): Promise<ServerIdentity> {
    const client = elasticClient(params);
    try {
      const { clusterName, ...identity } = await elasticIdentify(
        client,
        params,
        params.connectTimeoutMs,
      );
      this.live.set(id, { engine: 'elasticsearch', client, clusterName, ...identity });
      return identity;
    } catch (error) {
      await client.close().catch(() => undefined);
      throw toElasticConnectionError(error, params);
    }
  }

  private async connectMysql(id: string, params: ConnectionParams): Promise<ServerIdentity> {
    const pool = mysql.createPool({
      ...baseOptions(params),
      connectionLimit: POOL_SIZE,
      maxIdle: 2,
      idleTimeout: 60_000,
      waitForConnections: true,
      queueLimit: 0,
      enableKeepAlive: true,
    });
    try {
      const identity = await identify(pool);
      this.live.set(id, { engine: 'mysql', pool, ...identity });
      return identity;
    } catch (error) {
      await pool.end().catch(() => undefined);
      throw toConnectionError(error, params);
    }
  }

  async disconnect(id: string): Promise<void> {
    const connection = this.live.get(id);
    if (!connection) return;
    this.live.delete(id);
    const close =
      connection.engine === 'cassandra'
        ? connection.client.shutdown()
        : connection.engine === 'clickhouse' || connection.engine === 'elasticsearch'
          ? connection.client.close()
          : connection.pool.end();
    await close.catch((error: unknown) => {
      this.logger.warn('Error while closing pool', { connectionId: id, error });
    });
    this.logger.info('Connection closed', { connectionId: id });
  }

  isConnected(id: string): boolean {
    return this.live.has(id);
  }

  identity(id: string): ServerIdentity | null {
    const connection = this.live.get(id);
    return connection
      ? { serverVersion: connection.serverVersion, authenticatedAs: connection.authenticatedAs }
      : null;
  }

  /** The engine of an open connection. Throws NOT_CONNECTED when there is none. */
  engine(id: string): DatabaseEngine {
    return this.require(id).engine;
  }

  /** The MySQL pool for an open connection. Throws NOT_CONNECTED when there is none. */
  getPool(id: string): Pool {
    const connection = this.require(id);
    if (connection.engine !== 'mysql') throw notSupported(connection.engine);
    return connection.pool;
  }

  getPg(id: string): pg.Pool {
    const connection = this.require(id);
    if (connection.engine !== 'postgres')
      throw new AppError('BAD_REQUEST', 'This is not a PostgreSQL connection.');
    return connection.pool;
  }

  getCassandra(id: string): cassandra.Client {
    const connection = this.require(id);
    if (connection.engine !== 'cassandra')
      throw new AppError('BAD_REQUEST', 'This is not a Cassandra connection.');
    return connection.client;
  }

  getClickHouse(id: string): ClickHouseClient {
    const connection = this.require(id);
    if (connection.engine !== 'clickhouse')
      throw new AppError('BAD_REQUEST', 'This is not a ClickHouse connection.');
    return connection.client;
  }

  getElastic(id: string): ElasticClient {
    const connection = this.require(id);
    if (connection.engine !== 'elasticsearch')
      throw new AppError('BAD_REQUEST', 'This is not an Elasticsearch connection.');
    return connection.client;
  }

  private require(id: string): LiveConnection {
    const connection = this.live.get(id);
    if (!connection) {
      throw new AppError('NOT_CONNECTED', 'This connection is not open. Connect and try again.');
    }
    return connection;
  }

  async closeAll(): Promise<void> {
    await Promise.all([...this.live.keys()].map((id) => this.disconnect(id)));
  }
}

/** Raised by MySQL-only features (row editing, structure, manage, export…) on other engines. */
export function notSupported(engine: DatabaseEngine, what = 'This feature'): AppError {
  return new AppError(
    'BAD_REQUEST',
    `${what} is available for MySQL connections only, not ${getEngine(engine).label}.`,
  );
}
