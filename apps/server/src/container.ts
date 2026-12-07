import { ConnectionManager } from './db/connection-manager.js';
import type { Logger } from './lib/logger.js';
import { loadOrCreateKey, SecretBox } from './security/secret-box.js';
import { CassandraBrowseService } from './services/cassandra-browse.service.js';
import { ElasticBrowseService } from './services/elastic-browse.service.js';
import { EngineTextExecutor } from './query/engine-text-executor.js';
import { DEFAULT_QUERY_TIMEOUT_MS, QueryExecutor } from './query/executor.js';
import { ConnectionService } from './services/connection.service.js';
import { QueryService } from './services/query.service.js';
import { SchemaObjectService } from './services/schema-object.service.js';
import { ExportService } from './services/export.service.js';
import { SqlService } from './services/sql.service.js';
import { StructureService } from './services/structure.service.js';
import { ManageService } from './services/manage.service.js';
import { RowChangesService } from './services/row-changes.service.js';
import { ConnectionStore } from './storage/connection-store.js';
import { HistoryService } from './services/history.service.js';
import { SavedQueryService } from './services/saved-query.service.js';
import { OverviewService } from './services/overview.service.js';
import { HistoryStore } from './storage/history-store.js';
import { SavedQueryStore } from './storage/saved-query-store.js';
import { GitService } from './services/git.service.js';
import { RepoStore } from './storage/repo-store.js';
import { HomerService } from './homer/homer.service.js';
import { KarenService } from './karen/karen.service.js';

export interface Services {
  connectionService: ConnectionService;
  connectionManager: ConnectionManager;
  queryService: QueryService;
  schemaObjectService: SchemaObjectService;
  cassandraBrowseService: CassandraBrowseService;
  elasticBrowseService: ElasticBrowseService;
  exportService: ExportService;
  sqlService: SqlService;
  structureService: StructureService;
  manageService: ManageService;
  rowChangesService: RowChangesService;
  historyService: HistoryService;
  savedQueryService: SavedQueryService;
  overviewService: OverviewService;
  gitService: GitService;
  /** H.O.M.E.R.: Redis connections and commands. */
  homerService: HomerService;
  /** K.A.R.E.N.: the API playground. */
  karenService: KarenService;
  /** The 32-byte server key; also the root of the session-signing key. */
  masterKey: Buffer;
}

/** Builds the service graph. The one place where concrete classes are wired together. */
export function createServices(options: {
  dataDir: string;
  secretKey?: string;
  logger: Logger;
  queryTimeoutMs?: number;
}): Services {
  const masterKey = loadOrCreateKey(options.dataDir, options.secretKey);
  const secretBox = new SecretBox(masterKey);
  const store = new ConnectionStore(options.dataDir, secretBox);
  const connectionManager = new ConnectionManager(options.logger);
  const connectionService = new ConnectionService(store, connectionManager);
  const executor = new QueryExecutor(
    connectionManager,
    options.logger,
    options.queryTimeoutMs ?? DEFAULT_QUERY_TIMEOUT_MS,
  );
  const engineExecutor = new EngineTextExecutor(
    connectionManager,
    options.logger,
    options.queryTimeoutMs ?? DEFAULT_QUERY_TIMEOUT_MS,
  );
  return {
    masterKey,
    historyService: new HistoryService(new HistoryStore(options.dataDir), connectionService),
    savedQueryService: new SavedQueryService(
      new SavedQueryStore(options.dataDir),
      connectionService,
    ),
    overviewService: new OverviewService(connectionManager),
    gitService: new GitService(new RepoStore(options.dataDir)),
    homerService: new HomerService(options.dataDir, secretBox, options.logger),
    karenService: new KarenService(options.dataDir, secretBox, options.logger),
    connectionManager,
    connectionService,
    cassandraBrowseService: new CassandraBrowseService(connectionService, connectionManager),
    elasticBrowseService: new ElasticBrowseService(connectionService, engineExecutor),
    queryService: new QueryService(connectionService, executor, engineExecutor, connectionManager),
    schemaObjectService: new SchemaObjectService(
      connectionService,
      connectionManager,
      executor,
      engineExecutor,
    ),
    exportService: new ExportService(connectionService, connectionManager, options.logger),
    sqlService: new SqlService(connectionService, executor, engineExecutor),
    structureService: new StructureService(connectionService, connectionManager),
    manageService: new ManageService(connectionService, connectionManager, executor),
    rowChangesService: new RowChangesService(
      connectionService,
      connectionManager,
      options.logger,
      options.queryTimeoutMs ?? DEFAULT_QUERY_TIMEOUT_MS,
    ),
  };
}
