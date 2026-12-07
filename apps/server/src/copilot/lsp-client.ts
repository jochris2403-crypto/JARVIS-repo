import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';

/** A JSON-RPC error answered by the language server. */
export class LspError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
  }
}

type Handler = (params: unknown) => unknown;

/**
 * A small Language Server Protocol client over stdio: `Content-Length` framing,
 * requests with ids, notifications, and server-to-client requests.
 */
export class LspClient {
  private readonly child: ChildProcessWithoutNullStreams;
  private buffer = Buffer.alloc(0);
  private nextId = 1;
  private readonly pending = new Map<
    number,
    { resolve: (v: unknown) => void; reject: (e: Error) => void }
  >();
  private readonly notificationHandlers = new Map<string, Handler>();
  private readonly requestHandlers = new Map<string, Handler>();
  private exitListeners: ((code: number | null) => void)[] = [];
  exited = false;

  private readonly name: string;

  constructor(
    command: string,
    args: string[],
    env: NodeJS.ProcessEnv,
    cwd: string,
    options: { name?: string; onStderr?: (text: string) => void } = {},
  ) {
    this.name = options.name ?? 'Copilot';
    this.child = spawn(command, args, { env, cwd, stdio: ['pipe', 'pipe', 'pipe'] });
    this.child.stdout.on('data', (chunk: Buffer) => this.onData(chunk));
    // Warnings (e.g. node:sqlite being experimental) go to stderr; they are not protocol.
    this.child.stderr.on('data', (chunk: Buffer) => options.onStderr?.(chunk.toString('utf8')));
    this.child.on('exit', (code) => {
      this.exited = true;
      for (const { reject } of this.pending.values()) reject(new Error(`${this.name} stopped`));
      this.pending.clear();
      for (const l of this.exitListeners) l(code);
    });
    this.child.on('error', () => {
      this.exited = true;
    });
  }

  onExit(listener: (code: number | null) => void) {
    this.exitListeners.push(listener);
  }

  onNotification(method: string, handler: Handler) {
    this.notificationHandlers.set(method, handler);
  }

  onRequest(method: string, handler: Handler) {
    this.requestHandlers.set(method, handler);
  }

  request<T>(method: string, params: unknown, signal?: AbortSignal): Promise<T> {
    if (this.exited) return Promise.reject(new Error(`${this.name} is not running`));
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      signal?.addEventListener('abort', () => {
        if (this.pending.delete(id)) {
          this.notify('$/cancelRequest', { id });
          reject(new LspError(-32800, 'Cancelled'));
        }
      });
      this.write({ jsonrpc: '2.0', id, method, params });
    });
  }

  notify(method: string, params: unknown) {
    if (!this.exited) this.write({ jsonrpc: '2.0', method, params });
  }

  /** The process id, to stop exactly this process. */
  get pid(): number | undefined {
    return this.child.pid;
  }

  stop() {
    if (this.exited) return;
    try {
      this.notify('exit', null);
    } finally {
      this.child.kill();
    }
  }

  private write(message: object) {
    const body = Buffer.from(JSON.stringify(message), 'utf8');
    this.child.stdin.write(`Content-Length: ${body.length}\r\n\r\n`);
    this.child.stdin.write(body);
  }

  private onData(chunk: Buffer) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    for (;;) {
      const headerEnd = this.buffer.indexOf('\r\n\r\n');
      if (headerEnd < 0) return;
      const header = this.buffer.subarray(0, headerEnd).toString('ascii');
      const length = Number(/Content-Length:\s*(\d+)/i.exec(header)?.[1] ?? NaN);
      if (!Number.isFinite(length)) {
        this.buffer = this.buffer.subarray(headerEnd + 4);
        continue;
      }
      if (this.buffer.length < headerEnd + 4 + length) return;
      const body = this.buffer.subarray(headerEnd + 4, headerEnd + 4 + length).toString('utf8');
      this.buffer = this.buffer.subarray(headerEnd + 4 + length);
      try {
        this.dispatch(JSON.parse(body) as Record<string, unknown>);
      } catch {
        // Ignore a malformed message.
      }
    }
  }

  private dispatch(message: Record<string, unknown>) {
    const id = message.id as number | string | undefined;
    const method = message.method as string | undefined;
    if (method && id !== undefined) {
      // A request from the server.
      const handler = this.requestHandlers.get(method);
      Promise.resolve(handler ? handler(message.params) : null).then(
        (result) => this.write({ jsonrpc: '2.0', id, result: result ?? null }),
        (error: unknown) =>
          this.write({ jsonrpc: '2.0', id, error: { code: -32603, message: String(error) } }),
      );
      return;
    }
    if (method) {
      this.notificationHandlers.get(method)?.(message.params);
      return;
    }
    const pending = this.pending.get(id as number);
    if (!pending) return;
    this.pending.delete(id as number);
    const error = message.error as { code: number; message: string } | undefined;
    if (error) pending.reject(new LspError(error.code, error.message));
    else pending.resolve(message.result);
  }
}
