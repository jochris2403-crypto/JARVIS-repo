import { API_PREFIX, debugClientMessageSchema, type DebugServerMessage } from '@jarvis/shared';
import { WebSocketServer } from 'ws';
import type { Logger } from '../lib/logger.js';
import {
  refuseUpgrade,
  upgradeRefusal,
  type TerminalSocketDeps,
  type UpgradeRouter,
} from '../terminal/terminal-socket.js';
import type { DebugService } from './debug.service.js';

const SOCKET_PATH = new RegExp(`^${API_PREFIX}/debug/socket$`);

/** Serves `/api/debug/socket`: breakpoints, JavaScript sessions and their output. */
export function attachDebugSocket(
  router: UpgradeRouter,
  debug: DebugService,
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
      const send = (message: DebugServerMessage) => {
        if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(message));
      };
      const unsubscribe = debug.subscribe(send);
      ws.on('message', (raw) => {
        let parsed: unknown;
        try {
          parsed = JSON.parse(String(raw));
        } catch {
          return;
        }
        const result = debugClientMessageSchema.safeParse(parsed);
        if (!result.success) return;
        debug.handleClient(result.data, send).catch((error: unknown) => {
          deps.logger.debug('Debug request failed', { error });
        });
      });
      ws.on('close', unsubscribe);
    });
  });
}
