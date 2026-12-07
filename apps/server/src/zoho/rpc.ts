/**
 * Request / notification messaging over a Node IPC channel (the server and the Zoho
 * Services host process). Either side can call the other.
 */

export interface Channel {
  send(message: unknown): void;
  onMessage(listener: (message: unknown) => void): void;
}

type Handler = (params: never) => unknown;

interface Wire {
  rpc: 1;
  id?: number;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: string;
  /** Set on a reply. */
  reply?: boolean;
}

export class RpcError extends Error {}

export class Rpc {
  private nextId = 1;
  private readonly pending = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (error: Error) => void }
  >();
  private readonly handlers = new Map<string, Handler>();
  private closed = false;

  constructor(private readonly channel: Channel) {
    channel.onMessage((raw) => this.receive(raw));
  }

  /** Handles `method` from the other side; the return value (or promise) is the reply. */
  handle<P, R>(method: string, handler: (params: P) => R | Promise<R>): void {
    this.handlers.set(method, handler as Handler);
  }

  request<R = unknown>(method: string, params?: unknown): Promise<R> {
    if (this.closed) return Promise.reject(new RpcError('The connection is closed'));
    const id = this.nextId++;
    return new Promise<R>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (value: unknown) => void, reject });
      this.post({ rpc: 1, id, method, params });
    });
  }

  notify(method: string, params?: unknown): void {
    if (!this.closed) this.post({ rpc: 1, method, params });
  }

  /** Fails every call still waiting (the other side went away). */
  close(reason = 'The connection is closed'): void {
    this.closed = true;
    for (const { reject } of this.pending.values()) reject(new RpcError(reason));
    this.pending.clear();
  }

  private post(message: Wire) {
    try {
      this.channel.send(message);
    } catch {
      // The channel closed; `close` reports it.
    }
  }

  private receive(raw: unknown) {
    const message = raw as Wire;
    if (!message || message.rpc !== 1) return;
    if (message.reply) {
      const waiting = this.pending.get(message.id ?? -1);
      if (!waiting) return;
      this.pending.delete(message.id ?? -1);
      if (message.error !== undefined) waiting.reject(new RpcError(message.error));
      else waiting.resolve(message.result);
      return;
    }
    if (!message.method) return;
    const handler = this.handlers.get(message.method);
    const id = message.id;
    let outcome: Promise<unknown>;
    try {
      outcome = Promise.resolve(
        handler
          ? handler(message.params as never)
          : Promise.reject(new Error(`No handler for ${message.method}`)),
      );
    } catch (error) {
      outcome = Promise.reject(error);
    }
    if (id === undefined) {
      outcome.catch(() => {});
      return;
    }
    outcome.then(
      (result) => this.post({ rpc: 1, id, reply: true, result: result ?? null }),
      (error: unknown) =>
        this.post({
          rpc: 1,
          id,
          reply: true,
          error: error instanceof Error ? error.message : String(error),
        }),
    );
  }
}
