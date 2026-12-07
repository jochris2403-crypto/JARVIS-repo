import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Express } from 'express';
import { createApp } from '../app.js';
import { createServices, type Services } from '../container.js';
import type { AuthConfig } from '../config/env.js';
import { silentLogger } from '../lib/logger.js';
import { SessionAuth } from '../security/session-auth.js';
import type { TerminalService } from '../services/terminal.service.js';
import type { CopilotService } from '../copilot/copilot.service.js';
import type { ChatService } from '../chat/chat.service.js';

export interface TestApp {
  app: Express;
  services: Services;
  dataDir: string;
  /** Closes pools and removes the temporary data directory. */
  cleanup: () => Promise<void>;
}

/** Builds the real app against a throwaway data directory. */
export function createTestApp(
  options: {
    version?: string;
    startedAt?: number;
    allowedOrigins?: string[];
    queryTimeoutMs?: number;
    publicOrigins?: string[];
    /** Enables the login requirement. */
    auth?: AuthConfig;
    terminalService?: TerminalService;
    copilotService?: CopilotService;
    chatService?: ChatService;
  } = {},
): TestApp {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-test-'));
  const services = createServices({
    dataDir,
    logger: silentLogger,
    queryTimeoutMs: options.queryTimeoutMs,
  });
  const app = createApp({
    config: {
      env: 'test',
      allowedOrigins: [
        ...(options.allowedOrigins ?? ['http://localhost:5173']),
        ...(options.publicOrigins ?? []),
      ],
      publicOrigins: options.publicOrigins,
    },
    auth: options.auth
      ? new SessionAuth(options.auth, services.masterKey, options.publicOrigins)
      : undefined,
    logger: silentLogger,
    version: options.version ?? '0.0.0-test',
    startedAt: options.startedAt,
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
    cassandraBrowseService: services.cassandraBrowseService,
    elasticBrowseService: services.elasticBrowseService,
    gitService: services.gitService,
    homerService: services.homerService,
    karenService: services.karenService,
    rowChangesService: services.rowChangesService,
    terminalService: options.terminalService,
    copilotService: options.copilotService,
    chatService: options.chatService,
  });
  return {
    app,
    services,
    dataDir,
    cleanup: async () => {
      await services.connectionManager.closeAll();
      await services.homerService.close();
      await services.karenService.close();
      fs.rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

export interface TestMysql {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
}

/**
 * Credentials of the project-local dev MySQL instance (`npm run db:init`),
 * or null when it is not set up — MySQL-backed tests are skipped in that case.
 */
export function testMysql(): TestMysql | null {
  const env = process.env;
  if (!env.JARVIS_TEST_MYSQL_HOST || !env.JARVIS_TEST_MYSQL_USER) return null;
  return {
    host: env.JARVIS_TEST_MYSQL_HOST,
    port: Number(env.JARVIS_TEST_MYSQL_PORT ?? 3306),
    user: env.JARVIS_TEST_MYSQL_USER,
    password: env.JARVIS_TEST_MYSQL_PASSWORD ?? '',
    database: env.JARVIS_TEST_MYSQL_DATABASE ?? 'jarvis_demo',
  };
}

export interface TestEngineServer {
  host: string;
  port: number;
  user: string;
  password: string;
}

/** The dev PostgreSQL from `npm run pg:init` (see .env.test), or null to skip. */
export function testPostgres(): (TestEngineServer & { database: string }) | null {
  const env = process.env;
  if (!env.JARVIS_TEST_PG_HOST || !env.JARVIS_TEST_PG_USER) return null;
  return {
    host: env.JARVIS_TEST_PG_HOST,
    port: Number(env.JARVIS_TEST_PG_PORT ?? 5432),
    user: env.JARVIS_TEST_PG_USER,
    password: env.JARVIS_TEST_PG_PASSWORD ?? '',
    database: env.JARVIS_TEST_PG_DATABASE ?? 'stark_demo',
  };
}

/** The dev Cassandra from `npm run cassandra:init` (see .env.test), or null to skip. */
export function testCassandra(): (TestEngineServer & { dataCenter: string }) | null {
  const env = process.env;
  if (!env.JARVIS_TEST_CASSANDRA_HOST) return null;
  return {
    host: env.JARVIS_TEST_CASSANDRA_HOST,
    port: Number(env.JARVIS_TEST_CASSANDRA_PORT ?? 9042),
    user: env.JARVIS_TEST_CASSANDRA_USER ?? '',
    password: env.JARVIS_TEST_CASSANDRA_PASSWORD ?? '',
    dataCenter: env.JARVIS_TEST_CASSANDRA_DC ?? 'datacenter1',
  };
}
