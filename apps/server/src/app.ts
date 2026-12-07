import fs from 'node:fs';
import path from 'node:path';
import express, { type Express } from 'express';
import helmet from 'helmet';
import { API_PREFIX } from '@jarvis/shared';
import type { ServerConfig } from './config/env.js';
import type { Logger } from './lib/logger.js';
import { createErrorHandler } from './middleware/error-handler.js';
import { localOnly } from './middleware/local-only.js';
import { requestId } from './middleware/request-id.js';
import { createApiRouter } from './routes/index.js';
import { LoginThrottle, type SessionAuth } from './security/session-auth.js';
import type { ConnectionService } from './services/connection.service.js';
import type { QueryService } from './services/query.service.js';
import type { ExportService } from './services/export.service.js';
import type { SqlService } from './services/sql.service.js';
import type { StructureService } from './services/structure.service.js';
import type { ManageService } from './services/manage.service.js';
import type { RowChangesService } from './services/row-changes.service.js';
import type { SchemaObjectService } from './services/schema-object.service.js';
import type { HistoryService } from './services/history.service.js';
import type { SavedQueryService } from './services/saved-query.service.js';
import type { OverviewService } from './services/overview.service.js';
import type { GitService } from './services/git.service.js';
import type { HomerService } from './homer/homer.service.js';
import type { KarenService } from './karen/karen.service.js';
import type { TerminalService } from './services/terminal.service.js';
import type { ZohoService } from './zoho/zoho.service.js';
import type { ClaudeIdeBridge } from './ide/claude-ide.js';
import type { CopilotService } from './copilot/copilot.service.js';
import type { ChatService } from './chat/chat.service.js';
import type { CassandraBrowseService } from './services/cassandra-browse.service.js';
import type { ElasticBrowseService } from './services/elastic-browse.service.js';

export interface AppDeps {
  config: Pick<ServerConfig, 'allowedOrigins' | 'env'> &
    Partial<Pick<ServerConfig, 'publicOrigins' | 'trustProxy'>>;
  logger: Logger;
  version: string;
  connectionService: ConnectionService;
  queryService: QueryService;
  schemaObjectService: SchemaObjectService;
  exportService: ExportService;
  sqlService: SqlService;
  structureService: StructureService;
  manageService: ManageService;
  rowChangesService: RowChangesService;
  historyService: HistoryService;
  savedQueryService: SavedQueryService;
  overviewService: OverviewService;
  /** V.E.R.O.N.I.C.A.'s Data Explorer for Cassandra; absent in tests that do not need it. */
  cassandraBrowseService?: CassandraBrowseService;
  elasticBrowseService: ElasticBrowseService;
  gitService: GitService;
  homerService?: HomerService;
  karenService?: KarenService;
  terminalService?: TerminalService;
  ideBridge?: ClaudeIdeBridge;
  copilotService?: CopilotService;
  chatService?: ChatService;
  zohoService?: ZohoService;
  startedAt?: number;
  /** Directory of the built web app. When present it is served with an SPA fallback. */
  staticDir?: string;
  /** Present when a login is required (`JARVIS_AUTH_PASSWORD`). */
  auth?: SessionAuth;
  loginThrottle?: LoginThrottle;
}

export function createApp({
  config,
  logger,
  version,
  connectionService,
  queryService,
  schemaObjectService,
  exportService,
  sqlService,
  structureService,
  manageService,
  rowChangesService,
  historyService,
  savedQueryService,
  overviewService,
  cassandraBrowseService,
  elasticBrowseService,
  gitService,
  homerService,
  karenService,
  terminalService,
  ideBridge,
  copilotService,
  chatService,
  zohoService,
  startedAt = Date.now(),
  staticDir,
  auth,
  loginThrottle = new LoginThrottle(),
}: AppDeps): Express {
  const publicOrigins = config.publicOrigins ?? [];
  const app = express();
  app.disable('x-powered-by');
  // Behind a hosting platform's proxy this makes req.ip / req.secure reflect the client.
  app.set('trust proxy', config.trustProxy ?? false);

  // helmet's default CSP upgrades every asset request to https, which leaves the page
  // blank when it is opened over plain http from another machine (e.g. on a LAN).
  const servedOverHttp = publicOrigins.some((origin) => origin.startsWith('http:'));
  // 'wasm-unsafe-eval' lets the page compile WebAssembly (F.R.I.D.A.Y.'s Java formatter)
  // without allowing eval() of JavaScript.
  const scriptSrc = ["'self'", "'wasm-unsafe-eval'"];
  app.use(
    helmet(
      servedOverHttp
        ? {
            contentSecurityPolicy: { directives: { upgradeInsecureRequests: null, scriptSrc } },
            strictTransportSecurity: false,
          }
        : { contentSecurityPolicy: { directives: { scriptSrc } } },
    ),
  );
  app.use(requestId);
  app.use(localOnly(config.allowedOrigins, publicOrigins));
  app.use(express.json({ limit: '2mb' }));

  app.use(
    API_PREFIX,
    createApiRouter({
      version,
      startedAt,
      connectionService,
      queryService,
      schemaObjectService,
      exportService,
      sqlService,
      structureService,
      manageService,
      rowChangesService,
      historyService,
      savedQueryService,
      overviewService,
      cassandraBrowseService,
      elasticBrowseService,
      gitService,
      homerService,
      karenService,
      terminalService,
      ideBridge,
      copilotService,
      chatService,
      zohoService,
      auth,
      loginThrottle,
    }),
  );

  if (staticDir && fs.existsSync(path.join(staticDir, 'index.html'))) {
    app.use(
      express.static(staticDir, { index: false, maxAge: config.env === 'production' ? '1h' : 0 }),
    );
    app.get(/^(?!\/api\/).*/, (_req, res) => {
      res.sendFile(path.join(staticDir, 'index.html'));
    });
  }

  app.use(createErrorHandler(logger));
  return app;
}
