import { Router } from 'express';
import type { IdeInfo } from '@jarvis/shared';
import type { ClaudeIdeBridge } from '../ide/claude-ide.js';

/** `/api/ide`: whether Claude Code can connect to F.R.I.D.A.Y., and how many sessions are. */
export function createIdeRouter(bridge: ClaudeIdeBridge | undefined): Router {
  const router = Router();
  router.get('/', (_req, res) => {
    const info: IdeInfo = bridge
      ? {
          available: bridge.port !== null,
          port: bridge.port,
          clients: bridge.clientCount,
          claudeCommand: bridge.claudeCommand(),
        }
      : {
          available: false,
          reason: 'Claude Code can connect only when the terminal is on.',
          port: null,
          clients: 0,
          claudeCommand: null,
        };
    res.json(info);
  });
  return router;
}
