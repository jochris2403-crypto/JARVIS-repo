import { API_PREFIX, zohoClientMessageSchema, type ZohoServerMessage } from '@jarvis/shared';
import { WebSocketServer } from 'ws';
import type { Logger } from '../lib/logger.js';
import {
  refuseUpgrade,
  upgradeRefusal,
  type TerminalSocketDeps,
  type UpgradeRouter,
} from '../terminal/terminal-socket.js';
import type { ZohoService } from './zoho.service.js';

const SOCKET_PATH = new RegExp(`^${API_PREFIX}/zoho/socket$`);

/** Serves `/api/zoho/socket`: what Zoho Services shows, and what the user does with it. */
export function attachZohoSocket(
  router: UpgradeRouter,
  zoho: ZohoService,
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
      const send = (message: ZohoServerMessage) => {
        if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(message));
      };
      const unsubscribe = zoho.subscribe(send);
      void zoho.resync().catch(() => {});
      ws.on('message', (raw) => {
        let parsed: unknown;
        try {
          parsed = JSON.parse(String(raw));
        } catch {
          return;
        }
        const result = zohoClientMessageSchema.safeParse(parsed);
        if (!result.success) return;
        zoho.handleClient(result.data, send).catch((error: unknown) => {
          deps.logger.debug('Zoho Services request failed', { error });
          send({
            t: 'notify',
            level: 'error',
            message: error instanceof Error ? error.message : String(error),
          });
        });
      });
      ws.on('close', unsubscribe);
    });
  });
}
