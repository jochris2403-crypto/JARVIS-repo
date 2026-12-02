import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.js';
import { loadConfig } from './config/env.js';
import { createServices } from './container.js';
import { createLogger } from './lib/logger.js';
import { SessionAuth } from './security/session-auth.js';
import { TerminalService } from './services/terminal.service.js';
import { attachIdeSocket } from './ide/ide-socket.js';
import { ClaudeIdeBridge } from './ide/claude-ide.js';
import { CopilotService } from './copilot/copilot.service.js';
import { ChatService } from './chat/chat.service.js';
import { attachChatSocket } from './chat/chat-socket.js';
import { SecretBox } from './security/secret-box.js';
import { attachTerminalSockets, createUpgradeRouter } from './terminal/terminal-socket.js';
import { SERVER_VERSION } from './version.js';

const config = loadConfig();
const logger = createLogger(config.logLevel);

const here = path.dirname(fileURLToPath(import.meta.url));
const staticDir = path.resolve(here, '../../web/dist');

const services = createServices({
  dataDir: config.dataDir,
  secretKey: config.secretKey,
  queryTimeoutMs: config.queryTimeoutMs,
  logger,
});

const auth = config.auth
  ? new SessionAuth(config.auth, services.masterKey, config.publicOrigins)
  : undefined;

const terminalService = new TerminalService(config.terminal);
// Claude Code finds F.R.I.D.A.Y. only through the terminal, so the bridge follows it.
const ideBridge = config.terminal.enabled
  ? new ClaudeIdeBridge({ git: services.gitService, logger })
  : undefined;
if (ideBridge) {
  terminalService.setExtraEnv(() => ideBridge.terminalEnv());
  ideBridge.start().catch((error: unknown) => {
    logger.warn('Claude Code bridge did not start', { error });
  });
}

// Copilot signs in as the server's user, so it follows the terminal's exposure rule.
const copilotService = config.terminal.enabled
  ? new CopilotService({
      enabled: true,
      dataDir: config.dataDir,
      git: services.gitService,
      logger,
    })
  : undefined;

// The chat agent can edit files and run commands, so it follows the terminal's rule too.
const chatService = config.terminal.enabled
  ? new ChatService({
      enabled: true,
      dataDir: config.dataDir,
      secretBox: new SecretBox(services.masterKey),
      git: services.gitService,
      logger,
    })
  : undefined;

const app = createApp({
  config,
  logger,
  connectionService: services.connectionService,
  queryService: services.queryService,
  schemaObjectService: services.schemaObjectService,
  exportService: services.exportService,
  sqlService: services.sqlService,
  structureService: services.structureService,
  manageService: services.manageService,
  historyService: services.historyService,
  savedQueryService: services.savedQueryService,
  overviewService: services.overviewService,
  gitService: services.gitService,
  terminalService,
  ideBridge,
  copilotService,
  chatService,
  rowChangesService: services.rowChangesService,
  version: SERVER_VERSION,
  auth,
  staticDir: config.env === 'production' ? staticDir : undefined,
});

// Express 5 passes listen errors (e.g. EADDRINUSE) to this callback.
const server = app.listen(config.port, config.host, (error?: Error) => {
  if (error) {
    logger.error('Failed to start server', { host: config.host, port: config.port, error });
    process.exit(1);
  }
  logger.info('JARVIS API listening', {
    url: `http://${config.host}:${config.port}`,
    env: config.env,
    dataDir: config.dataDir,
    auth: auth ? `enabled (user "${auth.username}")` : 'disabled (local use only)',
    publicOrigins: config.publicOrigins,
    terminal: config.terminal.enabled ? 'on' : 'off',
  });
});

const upgrades = createUpgradeRouter(server);
attachTerminalSockets(
  server,
  {
    terminal: terminalService,
    allowedOrigins: config.allowedOrigins,
    publicOrigins: config.publicOrigins,
    auth,
    logger,
  },
  upgrades,
);
if (ideBridge) {
  attachIdeSocket(upgrades, ideBridge, {
    allowedOrigins: config.allowedOrigins,
    publicOrigins: config.publicOrigins,
    auth,
    logger,
  });
}

if (chatService) {
  attachChatSocket(upgrades, chatService, {
    allowedOrigins: config.allowedOrigins,
    publicOrigins: config.publicOrigins,
    auth,
    logger,
  });
}

function shutdown(signal: string) {
  logger.info('Shutting down', { signal });
  // No orphan shells after a restart.
  terminalService.shutdown();
  ideBridge?.stop();
  copilotService?.stop();
  chatService?.stop();
  // Force-exit if connections refuse to drain.
  setTimeout(() => process.exit(0), 5000).unref();
  server.close(() => {
    void services.connectionManager.closeAll().finally(() => process.exit(0));
  });
  server.closeIdleConnections();
}

// The lock file must not outlive the process, or Claude Code offers a dead IDE.
process.on('exit', () => {
  ideBridge?.stop();
  copilotService?.stop();
  chatService?.stop();
});
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
