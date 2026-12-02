import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { API_PREFIX, terminalClientMessageSchema } from '@jarvis/shared';
import { WebSocketServer, type WebSocket } from 'ws';
import type { Logger } from '../lib/logger.js';
import { allowedHostnames, hostnameOf } from '../middleware/local-only.js';
import { SESSION_COOKIE, readCookie, type SessionAuth } from '../security/session-auth.js';
import type { TerminalService } from '../services/terminal.service.js';

const SOCKET_PATH = new RegExp(`^${API_PREFIX}/terminal/sessions/([0-9a-f-]{36})/socket$`);

export interface TerminalSocketDeps {
  terminal: TerminalService;
  allowedOrigins: readonly string[];
  publicOrigins?: readonly string[];
  auth?: SessionAuth;
  logger: Logger;
}

function refuse(socket: Duplex, status: number, message: string) {
  socket.write(
    `HTTP/1.1 ${status} ${message}\r\nConnection: close\r\nContent-Type: text/plain\r\nContent-Length: ${Buffer.byteLength(message)}\r\n\r\n${message}`,
  );
  socket.destroy();
}

/**
 * Why an upgrade request may not open a shell, or null when it may. WebSocket
 * handshakes skip Express (and so `localOnly`, `requireSession` and CORS), so every
 * check is repeated here — and stricter: the Origin header is required.
 */
export function upgradeRefusal(
  req: Pick<IncomingMessage, 'headers'>,
  deps: Pick<TerminalSocketDeps, 'allowedOrigins' | 'publicOrigins' | 'auth'>,
): { status: number; message: string } | null {
  if (!allowedHostnames(deps.publicOrigins).has(hostnameOf(req.headers.host))) {
    return { status: 403, message: 'Forbidden host' };
  }
  // Browsers always send Origin on a WebSocket handshake, and no CORS applies to it:
  // without this check any web page could open a shell on this machine.
  const origin = req.headers.origin;
  if (!origin || !deps.allowedOrigins.includes(origin)) {
    return { status: 403, message: 'Forbidden origin' };
  }
  if (deps.auth && deps.auth.verifyToken(readCookie(req, SESSION_COOKIE)) === null) {
    return { status: 401, message: 'Sign in to continue' };
  }
  return null;
}

/** Answers an upgrade request that matched a socket route. */
export type UpgradeHandler = (
  req: IncomingMessage,
  socket: Duplex,
  head: Buffer,
  match: RegExpExecArray,
) => void;

/**
 * One `upgrade` listener for every WebSocket route on the HTTP server; anything that
 * matches no route is refused.
 */
export function createUpgradeRouter(server: Server) {
  const routes: { pattern: RegExp; handle: UpgradeHandler }[] = [];
  server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    for (const route of routes) {
      const match = route.pattern.exec(url.pathname);
      if (match) {
        route.handle(req, socket, head, match);
        return;
      }
    }
    refuse(socket, 404, 'Not found');
  });
  return {
    add(pattern: RegExp, handle: UpgradeHandler) {
      routes.push({ pattern, handle });
    },
  };
}

export type UpgradeRouter = ReturnType<typeof createUpgradeRouter>;

export { refuse as refuseUpgrade };

/** Serves `/api/terminal/sessions/:id/socket` on the HTTP server. */
export function attachTerminalSockets(
  server: Server,
  deps: TerminalSocketDeps,
  router = createUpgradeRouter(server),
): WebSocketServer {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 2 * 1024 * 1024 });
  router.add(SOCKET_PATH, (req, socket, head, match) => {
    const refusal = upgradeRefusal(req, deps);
    if (refusal) {
      refuse(socket, refusal.status, refusal.message);
      return;
    }
    const id = match[1]!;
    if (!deps.terminal.has(id)) {
      refuse(socket, 404, 'That terminal is no longer running');
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => serve(ws, id, deps));
  });
  return wss;
}

function serve(ws: WebSocket, id: string, deps: TerminalSocketDeps) {
  let detach: (() => void) | null = null;
  try {
    detach = deps.terminal.attach(id, {
      send: (message) => {
        if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(message));
      },
      close: () => ws.close(4000, 'closed'),
    });
  } catch {
    ws.close(4004, 'gone');
    return;
  }
  ws.on('message', (raw) => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(String(raw));
    } catch {
      return;
    }
    const message = terminalClientMessageSchema.safeParse(parsed);
    if (!message.success) return;
    if (message.data.t === 'in') deps.terminal.write(id, message.data.d);
    else deps.terminal.resize(id, message.data.cols, message.data.rows);
  });
  ws.on('close', () => detach?.());
  ws.on('error', (error) => deps.logger.debug('Terminal socket error', { error }));
}
