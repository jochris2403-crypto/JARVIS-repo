import { API_PREFIX, ideClientMessageSchema } from '@jarvis/shared';
import { WebSocketServer } from 'ws';
import type { Logger } from '../lib/logger.js';
import {
  refuseUpgrade,
  upgradeRefusal,
  type TerminalSocketDeps,
  type UpgradeRouter,
} from '../terminal/terminal-socket.js';
import type { ClaudeIdeBridge } from './claude-ide.js';

const SOCKET_PATH = new RegExp(`^${API_PREFIX}/ide/socket$`);

/** Serves `/api/ide/socket`, F.R.I.D.A.Y.'s side of the Claude Code bridge. */
export function attachIdeSocket(
  router: UpgradeRouter,
  bridge: ClaudeIdeBridge,
  deps: Pick<TerminalSocketDeps, 'allowedOrigins' | 'publicOrigins' | 'auth'> & { logger: Logger },
) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 4 * 1024 * 1024 });
  router.add(SOCKET_PATH, (req, socket, head) => {
    const refusal = upgradeRefusal(req, deps);
    if (refusal) {
      refuseUpgrade(socket, refusal.status, refusal.message);
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      const link = bridge.attachBrowser((message) => {
        if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(message));
      });
      ws.on('message', (raw) => {
        let parsed: unknown;
        try {
          parsed = JSON.parse(String(raw));
        } catch {
          return;
        }
        const message = ideClientMessageSchema.safeParse(parsed);
        if (message.success) link.receive(message.data);
      });
      ws.on('close', () => link.detach());
      ws.on('error', (error) => deps.logger.debug('IDE socket error', { error }));
    });
  });
  return wss;
}
