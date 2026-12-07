import path from 'node:path';
import type {
  DebugClientMessage,
  DebugLaunch,
  DebugServerMessage,
  DebugSessionInfo,
} from '@jarvis/shared';
import { AppError } from '../errors/app-error.js';
import type { Logger } from '../lib/logger.js';
import { BreakpointStore } from './breakpoint-store.js';
import { JsDebugSession } from './js-session.js';

type Listener = (message: DebugServerMessage) => void;

/**
 * F.R.I.D.A.Y.'s debugger, always on (Zoho Services or not): the breakpoints every
 * debugger shares, and the JavaScript sessions (Node.js, Chrome). Java sessions run in
 * Zoho Services' Java tooling, which reads the same breakpoint store.
 */
export class DebugService {
  readonly breakpoints: BreakpointStore;
  private readonly sessions = new Map<string, JsDebugSession>();
  private readonly listeners = new Set<Listener>();

  constructor(
    private readonly options: {
      dataDir: string;
      logger: Logger;
      /** Starting programs runs code, so it follows the terminal's rule. */
      allowLaunch: boolean;
    },
  ) {
    this.breakpoints = new BreakpointStore(
      options.dataDir,
      path.join(options.dataDir, 'zoho-services', 'breakpoints.json'),
    );
    this.breakpoints.onChange((file) => {
      this.broadcast({ t: 'breakpoints', breakpoints: this.breakpoints.all() });
      if (!file) return;
      for (const s of this.sessions.values()) if (s.state !== 'ended') void s.sendBreakpoints(file);
    });
    this.breakpoints.onFiltersChange((kind) => {
      this.broadcast({
        t: 'exceptionFilters',
        exceptionFilters: this.breakpoints.exceptionFilters(),
      });
      for (const s of this.sessions.values()) {
        if (s.state !== 'ended' && s.kind === kind) void s.sendExceptionFilters();
      }
    });
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    listener({
      t: 'snapshot',
      snapshot: {
        sessions: this.sessionList(),
        breakpoints: this.breakpoints.all(),
        exceptionFilters: this.breakpoints.exceptionFilters(),
      },
    });
    return () => this.listeners.delete(listener);
  }

  private broadcast(message: DebugServerMessage) {
    for (const l of this.listeners) l(message);
  }

  sessionList(): DebugSessionInfo[] {
    return [...this.sessions.values()].map((s) => s.info());
  }

  private publishSessions() {
    for (const [id, s] of this.sessions) {
      if (s.state === 'ended') {
        // Ended sessions leave the Call Stack after a moment (their output stays).
        setTimeout(() => {
          if (this.sessions.get(id)?.state === 'ended') {
            this.sessions.delete(id);
            this.broadcast({ t: 'sessions', sessions: this.sessionList() });
          }
        }, 4000).unref();
      }
    }
    this.broadcast({ t: 'sessions', sessions: this.sessionList() });
  }

  /** Starts a JavaScript session; resolves once it runs (or stops on entry). */
  async launch(config: DebugLaunch): Promise<DebugSessionInfo> {
    if (!this.options.allowLaunch) {
      throw new AppError(
        'FORBIDDEN',
        'Debugging is off on this server (the terminal is disabled).',
      );
    }
    const name =
      config.name ??
      (config.type === 'chrome'
        ? `Chrome: ${config.url}`
        : config.request === 'attach'
          ? `Attach to Node (port ${config.port})`
          : `Node: ${path.basename(config.program)}`);
    const session = new JsDebugSession(name, config, {
      breakpoints: () => this.breakpoints.all(),
      breakpointsVerified: (file, result) => this.breakpoints.verified(file, result),
      exceptionFilters: () => this.breakpoints.exceptionFilters()[config.type],
      changed: () => this.publishSessions(),
      output: (s, category, text) => this.broadcast({ t: 'output', session: s.id, category, text }),
    });
    this.sessions.set(session.id, session);
    this.publishSessions();
    try {
      await session.start();
    } catch (error) {
      await session.stop();
      throw error;
    }
    return session.info();
  }

  private get(id: string): JsDebugSession {
    const s = this.sessions.get(id);
    if (!s) throw AppError.notFound('That debug session has ended');
    return s;
  }

  request(id: string, command: string, args: Record<string, unknown>) {
    return this.get(id).request(command, args);
  }

  async action(id: string, action: string) {
    const s = this.get(id);
    if (action === 'restart') {
      await s.stop();
      await this.launch(s.config);
      return;
    }
    await s.action(action);
  }

  async handleClient(message: DebugClientMessage, reply: Listener): Promise<void> {
    switch (message.t) {
      case 'setBreakpoints':
        this.breakpoints.set(path.resolve(message.path), message.breakpoints);
        return;
      case 'exceptionFilters':
        this.breakpoints.setExceptionFilters(message.kind, message.filters);
        return;
      case 'launch':
        try {
          const body = await this.launch(message.config);
          reply({ t: 'reply', req: message.req, body });
        } catch (error) {
          reply({ t: 'reply', req: message.req, error: errorText(error) });
        }
        return;
      case 'request':
        try {
          const body = await this.request(message.session, message.command, message.args);
          reply({ t: 'reply', req: message.req, body });
        } catch (error) {
          reply({ t: 'reply', req: message.req, error: errorText(error) });
        }
        return;
      case 'action':
        try {
          await this.action(message.session, message.action);
        } catch (error) {
          reply({ t: 'notify', level: 'error', message: errorText(error) });
        }
        return;
      default:
        return;
    }
  }

  async stopAll() {
    await Promise.all([...this.sessions.values()].map((s) => s.stop()));
  }
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));
