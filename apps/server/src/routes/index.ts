import { Router } from 'express';
import { createHealthController } from '../controllers/health.controller.js';
import { notFoundHandler } from '../middleware/error-handler.js';
import { createQueryController } from '../controllers/query.controller.js';
import type { ConnectionService } from '../services/connection.service.js';
import type { LoginThrottle, SessionAuth } from '../security/session-auth.js';
import type { QueryService } from '../services/query.service.js';
import type { SchemaObjectService } from '../services/schema-object.service.js';
import { createSchemaObjectController } from '../controllers/schema-object.controller.js';
import { createExportController } from '../controllers/export.controller.js';
import type { ExportService } from '../services/export.service.js';
import type { SqlService } from '../services/sql.service.js';
import { createSqlController } from '../controllers/sql.controller.js';
import type { StructureService } from '../services/structure.service.js';
import { createStructureController } from '../controllers/structure.controller.js';
import type { ManageService } from '../services/manage.service.js';
import { createManageController } from '../controllers/manage.controller.js';
import type { RowChangesService } from '../services/row-changes.service.js';
import { createRowChangesController } from '../controllers/row-changes.controller.js';
import { createAuthRouter, requireSession } from './auth.routes.js';
import type { HistoryService } from '../services/history.service.js';
import type { SavedQueryService } from '../services/saved-query.service.js';
import type { OverviewService } from '../services/overview.service.js';
import { createHistoryController } from '../controllers/history.controller.js';
import { createSavedQueryController } from '../controllers/saved-query.controller.js';
import { createOverviewController } from '../controllers/overview.controller.js';
import { createConnectionsRouter } from './connections.routes.js';
import { createGitRouter } from './git.routes.js';
import type { GitService } from '../services/git.service.js';
import type { TerminalService } from '../services/terminal.service.js';
import { createTerminalRouter } from './terminal.routes.js';
import { createIdeRouter } from './ide.routes.js';
import { createCopilotRouter } from './copilot.routes.js';
import { createChatRouter } from './chat.routes.js';
import type { ChatService } from '../chat/chat.service.js';
import type { CopilotService } from '../copilot/copilot.service.js';
import type { ClaudeIdeBridge } from '../ide/claude-ide.js';

export interface ApiRouterDeps {
  version: string;
  startedAt: number;
  connectionService: ConnectionService;
  queryService: QueryService;
  schemaObjectService: SchemaObjectService;
  exportService: ExportService;
  sqlService: SqlService;
  structureService: StructureService;
  manageService: ManageService;
  historyService: HistoryService;
  savedQueryService: SavedQueryService;
  overviewService: OverviewService;
  rowChangesService: RowChangesService;
  gitService: GitService;
  /** F.R.I.D.A.Y.'s terminal; absent in tests that do not need it. */
  terminalService?: TerminalService;
  /** The Claude Code bridge; absent when the terminal is off. */
  ideBridge?: ClaudeIdeBridge;
  /** GitHub Copilot; absent when the terminal is off (same exposure rule). */
  copilotService?: CopilotService;
  /** Claude chat; absent when the terminal is off (same exposure rule). */
  chatService?: ChatService;
  /** Present when a login is required. */
  auth?: SessionAuth;
  loginThrottle: LoginThrottle;
}

/** Mounts every API route. New feature routers are registered here. */
export function createApiRouter(deps: ApiRouterDeps): Router {
  const router = Router();
  // Public: the health check (used by hosting platforms and the status bar) and sign-in.
  router.get('/health', createHealthController(deps));
  router.use('/auth', createAuthRouter(deps.auth, deps.loginThrottle));

  // Everything below requires a session when authentication is enabled.
  router.use(requireSession(deps.auth));
  router.use('/connections', createConnectionsRouter(deps.connectionService));
  // E.D.I.T.H.: Git repositories on the server machine.
  router.use('/git', createGitRouter(deps.gitService));
  // F.R.I.D.A.Y.: shells on the server machine (their I/O is a WebSocket, see terminal-socket).
  router.use('/terminal', createTerminalRouter(deps.terminalService, deps.gitService));
  // F.R.I.D.A.Y.: Claude Code's IDE link (its traffic is a WebSocket, see ide-socket).
  router.use('/ide', createIdeRouter(deps.ideBridge));
  // F.R.I.D.A.Y.: GitHub Copilot completions through GitHub's language server.
  router.use('/copilot', createCopilotRouter(deps.copilotService, deps.gitService));
  // F.R.I.D.A.Y.: the Claude chat panel (its conversation is a WebSocket, see chat-socket).
  router.use('/chat', createChatRouter(deps.chatService));

  const query = createQueryController(deps.queryService);
  router.post('/connections/:id/databases/:database/query/compile', query.compile);
  router.post('/connections/:id/databases/:database/query/execute', query.execute);
  // Typed SQL; cancelled through the same /query-executions endpoint.
  router.post(
    '/connections/:id/databases/:database/sql/execute',
    createSqlController(deps.sqlService).execute,
  );
  router.post('/query-executions/:executionId/cancel', query.cancel);

  const objects = createSchemaObjectController(deps.schemaObjectService);
  router.get('/connections/:id/databases/:database/objects/:kind/:name/ddl', objects.ddl);
  router.post('/connections/:id/databases/:database/tables/:table/count', objects.count);

  const exports = createExportController(deps.exportService);
  router.post('/connections/:id/databases/:database/exports', exports.prepare);
  router.get('/exports/:token', exports.download);

  // Record editing: preview, then apply in one transaction.
  const rowChanges = createRowChangesController(deps.rowChangesService);
  router.post(
    '/connections/:id/databases/:database/tables/:table/changes/preview',
    rowChanges.preview,
  );
  router.post('/connections/:id/databases/:database/tables/:table/changes/apply', rowChanges.apply);

  router.get(
    '/connections/:id/databases/:database/overview',
    createOverviewController(deps.overviewService).get,
  );

  // Query history and saved queries (stored in the data directory, not in MySQL).
  const history = createHistoryController(deps.historyService);
  router.get('/history', history.list);
  router.post('/history', history.record);
  router.delete('/history', history.clear);
  router.delete('/history/:entryId', history.remove);

  const saved = createSavedQueryController(deps.savedQueryService);
  router.get('/saved-queries', saved.library);
  router.post('/saved-queries', saved.create);
  router.patch('/saved-queries/:queryId', saved.update);
  router.post('/saved-queries/:queryId/duplicate', saved.duplicate);
  router.delete('/saved-queries/:queryId', saved.remove);
  router.post('/saved-query-folders', saved.createFolder);
  router.patch('/saved-query-folders/:folderId', saved.renameFolder);
  router.delete('/saved-query-folders/:folderId', saved.removeFolder);

  // Database Management: databases, views, routines, triggers; truncate/copy tables.
  const manage = createManageController(deps.manageService);
  router.get('/connections/:id/manage/databases', manage.databases);
  router.get('/connections/:id/manage/charsets', manage.charsets);
  router.post('/connections/:id/manage/preview', manage.preview);
  router.post('/connections/:id/manage/apply', manage.apply);

  // Any unmatched /api/* route is a JSON 404, never the SPA fallback.
  const structure = createStructureController(deps.structureService);
  router.post('/connections/:id/databases/:database/structure/preview', structure.preview);
  router.post('/connections/:id/databases/:database/structure/apply', structure.apply);

  router.use(notFoundHandler);
  return router;
}
