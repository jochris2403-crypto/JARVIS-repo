import type {
  ConnectionCreateInput,
  ConnectionProfile,
  ConnectionTestInput,
  ConnectionTestResult,
  ConnectionUpdateInput,
  DatabaseEngine,
  DatabaseInfo,
  DatabaseSchema,
} from '@jarvis/shared';
import { toCassandraQueryError } from '../db/cassandra.js';
import { toClickHouseQueryError } from '../db/clickhouse.js';
import { toElasticQueryError } from '../db/elasticsearch.js';
import {
  listClickHouseDatabases,
  loadClickHouseSchema,
} from '../introspection/clickhouse-introspector.js';
import {
  listElasticClusters,
  loadElasticSchema,
} from '../introspection/elasticsearch-introspector.js';
import type { ConnectionManager, ConnectionParams } from '../db/connection-manager.js';
import { toPgQueryError } from '../db/postgres.js';
import { listKeyspaces, loadKeyspaceSchema } from '../introspection/cassandra-introspector.js';
import { listPgSchemas, loadPgSchema } from '../introspection/postgres-introspector.js';
import { listDatabases, loadSchema } from '../introspection/schema-introspector.js';
import type { ConnectionStore, StoredConnection } from '../storage/connection-store.js';

/** Settings that require a new pool when they change. */
function sessionSettingsChanged(before: StoredConnection, after: StoredConnection): boolean {
  return (
    before.engine !== after.engine ||
    before.localDataCenter !== after.localDataCenter ||
    before.host !== after.host ||
    before.port !== after.port ||
    before.user !== after.user ||
    before.database !== after.database ||
    before.connectTimeoutMs !== after.connectTimeoutMs ||
    JSON.stringify(before.ssl) !== JSON.stringify(after.ssl)
  );
}

const cacheKey = (id: string, database: string) => `${id}:${database}`;

/**
 * Connection use-cases: saved profiles (store) + live sessions (manager).
 * This is the only place the two meet, and the only place a decrypted
 * password is handed to the driver.
 */
export class ConnectionService {
  /**
   * Last schema read per `connectionId:database`. The query compiler validates
   * against it on every keystroke-driven preview, so it must not hit MySQL each
   * time. Refreshed whenever the client asks for the schema; dropped on disconnect.
   */
  private readonly schemaCache = new Map<string, DatabaseSchema>();

  constructor(
    private readonly store: ConnectionStore,
    private readonly manager: ConnectionManager,
  ) {}

  list(): ConnectionProfile[] {
    return this.store.list().map((stored) => this.toProfile(stored));
  }

  create(input: ConnectionCreateInput): ConnectionProfile {
    return this.toProfile(this.store.create(input));
  }

  /** Saves changes. An open session is closed if the change would make it stale. */
  async update(id: string, input: ConnectionUpdateInput): Promise<ConnectionProfile> {
    const before = this.store.get(id);
    const after = this.store.update(id, input);
    if (input.password !== undefined || sessionSettingsChanged(before, after)) {
      await this.closeSession(id);
    }
    return this.toProfile(after);
  }

  async remove(id: string): Promise<void> {
    this.store.get(id);
    await this.closeSession(id);
    this.store.delete(id);
  }

  async test(input: ConnectionTestInput): Promise<ConnectionTestResult> {
    const { id, password, ...settings } = input;
    // Editing a saved connection without retyping the password: use the stored one.
    const effectivePassword = password ?? (id ? this.store.getPassword(id) : '');
    const result = await this.manager.test({ ...settings, password: effectivePassword });
    return { ok: true, ...result };
  }

  async connect(id: string): Promise<ConnectionProfile> {
    const stored = this.store.get(id);
    await this.manager.connect(id, this.paramsFor(stored));
    return this.toProfile(this.store.markConnected(id));
  }

  async disconnect(id: string): Promise<ConnectionProfile> {
    const stored = this.store.get(id);
    await this.closeSession(id);
    return this.toProfile(stored);
  }

  /** MySQL or ClickHouse databases, PostgreSQL schemas, Cassandra keyspaces, the Elasticsearch cluster. */
  async databases(id: string): Promise<DatabaseInfo[]> {
    this.store.get(id);
    switch (this.manager.engine(id)) {
      case 'postgres':
        return listPgSchemas(this.manager.getPg(id)).catch((e: unknown) => {
          throw toPgQueryError(e);
        });
      case 'cassandra':
        return listKeyspaces(this.manager.getCassandra(id)).catch((e: unknown) => {
          throw toCassandraQueryError(e);
        });
      case 'clickhouse':
        return listClickHouseDatabases(this.manager.getClickHouse(id)).catch((e: unknown) => {
          throw toClickHouseQueryError(e);
        });
      case 'elasticsearch':
        return listElasticClusters(this.manager.getElastic(id)).catch((e: unknown) => {
          throw toElasticQueryError(e);
        });
      default:
        return listDatabases(this.manager.getPool(id));
    }
  }

  /** Reads the schema from the server and refreshes the cache. */
  async schema(id: string, database: string): Promise<DatabaseSchema> {
    this.store.get(id);
    const engine = this.manager.engine(id);
    const schema = await this.readSchema(id, engine, database);
    this.schemaCache.set(cacheKey(id, database), schema);
    return schema;
  }

  private readSchema(
    id: string,
    engine: DatabaseEngine,
    database: string,
  ): Promise<DatabaseSchema> {
    switch (engine) {
      case 'postgres':
        return loadPgSchema(this.manager.getPg(id), database).catch((e: unknown) => {
          throw toPgQueryError(e);
        });
      case 'cassandra':
        return loadKeyspaceSchema(this.manager.getCassandra(id), database).catch((e: unknown) => {
          throw toCassandraQueryError(e);
        });
      case 'clickhouse':
        return loadClickHouseSchema(this.manager.getClickHouse(id), database).catch(
          (e: unknown) => {
            throw toClickHouseQueryError(e);
          },
        );
      case 'elasticsearch':
        return loadElasticSchema(this.manager.getElastic(id), database).catch((e: unknown) => {
          throw toElasticQueryError(e);
        });
      default:
        return loadSchema(this.manager.getPool(id), database);
    }
  }

  /** The cached schema, loading it first if this database has not been read yet. */
  async cachedSchema(id: string, database: string): Promise<DatabaseSchema> {
    this.store.get(id);
    // engine() throws NOT_CONNECTED, so a closed session never serves cached metadata.
    this.manager.engine(id);
    return this.schemaCache.get(cacheKey(id, database)) ?? this.schema(id, database);
  }

  /** The engine of an open connection (throws NOT_CONNECTED otherwise). */
  engine(id: string) {
    this.store.get(id);
    return this.manager.engine(id);
  }

  /** Whether the saved connection forbids writes (enforced for typed SQL). */
  isReadOnly(id: string): boolean {
    return this.store.get(id).readOnly;
  }

  /** Forgets the cached schema after a statement that may have changed it. */
  invalidateSchema(id: string, database: string): void {
    this.schemaCache.delete(cacheKey(id, database));
  }

  private async closeSession(id: string): Promise<void> {
    await this.manager.disconnect(id);
    for (const key of this.schemaCache.keys()) {
      if (key.startsWith(`${id}:`)) this.schemaCache.delete(key);
    }
  }

  private paramsFor(stored: StoredConnection): ConnectionParams {
    return {
      engine: stored.engine,
      localDataCenter: stored.localDataCenter,
      host: stored.host,
      port: stored.port,
      user: stored.user,
      password: this.store.getPassword(stored.id),
      database: stored.database,
      ssl: stored.ssl,
      connectTimeoutMs: stored.connectTimeoutMs,
    };
  }

  private toProfile(stored: StoredConnection): ConnectionProfile {
    return {
      ...stored,
      connected: this.manager.isConnected(stored.id),
      serverVersion: this.manager.identity(stored.id)?.serverVersion ?? null,
    };
  }
}
