import { API_PREFIX, chatClientMessageSchema, type ChatServerMessage } from '@jarvis/shared';
import { WebSocketServer } from 'ws';
import type { Logger } from '../lib/logger.js';
import {
  refuseUpgrade,
  upgradeRefusal,
  type TerminalSocketDeps,
  type UpgradeRouter,
} from '../terminal/terminal-socket.js';
import type { ChatService } from './chat.service.js';

const SOCKET_PATH = new RegExp(`^${API_PREFIX}/chat/socket$`);

/** Serves `/api/chat/socket`: the browser's side of F.R.I.D.A.Y.'s chat with a coding agent CLI. */
export function attachChatSocket(
  router: UpgradeRouter,
  chat: ChatService,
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
      const send = (m: ChatServerMessage) => {
        if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(m));
      };
      const watching = new Map<string, () => void>();
      const watch = (id: string) => {
        if (watching.has(id)) return;
        const conv = chat.conversation(id);
        if (conv) watching.set(id, conv.watch(send));
      };
      const fail = (conversation: string, error: unknown) =>
        send({
          t: 'event',
          conversation,
          event: { kind: 'error', message: error instanceof Error ? error.message : String(error) },
        });

      ws.on('message', (raw) => {
        let parsed: unknown;
        try {
          parsed = JSON.parse(String(raw));
        } catch {
          return;
        }
        const result = chatClientMessageSchema.safeParse(parsed);
        if (!result.success) return;
        const m = result.data;
        switch (m.t) {
          case 'attach':
            if (chat.conversation(m.conversation)) watch(m.conversation);
            else send({ t: 'history', conversation: m.conversation, events: [], busy: false });
            break;
          case 'send':
            chat
              .send(m.conversation, {
                target: m.target,
                agent: m.agent,
                model: m.model,
                text: m.text,
                attachments: m.attachments,
                allowCommands: m.allowCommands,
              })
              .then(() => watch(m.conversation))
              .catch((error: unknown) => fail(m.conversation, error));
            break;
          case 'change': {
            const conv = chat.conversation(m.conversation);
            if (!conv) {
              fail(m.conversation, new Error('That conversation has ended'));
              break;
            }
            conv
              .resolve(m.action, m.path, m.hunk)
              .catch((error: unknown) => fail(m.conversation, error));
            break;
          }
          case 'stop':
            chat.conversation(m.conversation)?.stopTurn();
            break;
          case 'close':
            watching.get(m.conversation)?.();
            watching.delete(m.conversation);
            chat.close(m.conversation);
            break;
        }
      });
      ws.on('close', () => {
        for (const stop of watching.values()) stop();
        watching.clear();
      });
      ws.on('error', (error) => deps.logger.debug('Chat socket error', { error }));
    });
  });
  return wss;
}
