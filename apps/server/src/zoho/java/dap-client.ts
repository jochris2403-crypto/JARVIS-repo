import net from 'node:net';

/**
 * A Debug Adapter Protocol client over TCP: how VS Code talks to the Java debugger
 * (java-debug listens on a port the language server opens for each session).
 */

export interface DapEvent {
  event: string;
  body?: Record<string, unknown>;
}

type ReverseHandler = (args: Record<string, unknown>) => Promise<unknown> | unknown;

export class DapClient {
  private socket: net.Socket | null = null;
  private buffer = Buffer.alloc(0);
  private seq = 1;
  private readonly pending = new Map<
    number,
    { resolve: (v: unknown) => void; reject: (e: Error) => void; command: string }
  >();
  private readonly eventListeners = new Set<(e: DapEvent) => void>();
  private readonly reverse = new Map<string, ReverseHandler>();
  private closeListeners: (() => void)[] = [];
  closed = false;

  connect(port: number, host = '127.0.0.1', timeoutMs = 20_000): Promise<void> {
    return new Promise((resolve, reject) => {
      const socket = net.createConnection({ port, host });
      const timer = setTimeout(() => {
        socket.destroy();
        reject(new Error('The Java debugger did not answer'));
      }, timeoutMs);
      socket.once('connect', () => {
        clearTimeout(timer);
        this.socket = socket;
        resolve();
      });
      socket.once('error', (error) => {
        clearTimeout(timer);
        if (!this.socket) reject(error);
      });
      socket.on('data', (chunk: Buffer) => this.onData(chunk));
      socket.on('close', () => this.handleClose());
    });
  }

  onEvent(listener: (e: DapEvent) => void): () => void {
    this.eventListeners.add(listener);
    return () => this.eventListeners.delete(listener);
  }

  /** Requests the adapter sends to the client (`runInTerminal`). */
  onReverseRequest(command: string, handler: ReverseHandler) {
    this.reverse.set(command, handler);
  }

  onClosed(listener: () => void) {
    this.closeListeners.push(listener);
  }

  private handleClose() {
    if (this.closed) return;
    this.closed = true;
    for (const { reject, command } of this.pending.values())
      reject(new Error(`${command}: the debugger disconnected`));
    this.pending.clear();
    for (const l of this.closeListeners) l();
  }

  request<T = Record<string, unknown>>(
    command: string,
    args?: unknown,
    timeoutMs = 60_000,
  ): Promise<T> {
    if (this.closed || !this.socket)
      return Promise.reject(new Error('The debug session has ended'));
    const seq = this.seq++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending.delete(seq)) reject(new Error(`${command}: the debugger did not answer`));
      }, timeoutMs);
      timer.unref?.();
      this.pending.set(seq, {
        command,
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v as T);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      this.write({
        seq,
        type: 'request',
        command,
        ...(args !== undefined ? { arguments: args } : {}),
      });
    });
  }

  close() {
    this.socket?.destroy();
    this.handleClose();
  }

  private write(message: object) {
    if (!this.socket || this.closed) return;
    const body = Buffer.from(JSON.stringify(message), 'utf8');
    this.socket.write(`Content-Length: ${body.length}\r\n\r\n`);
    this.socket.write(body);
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
    if (message.type === 'response') {
      const pending = this.pending.get(message.request_seq as number);
      if (!pending) return;
      this.pending.delete(message.request_seq as number);
      if (message.success) pending.resolve(message.body ?? {});
      else pending.reject(new Error(String(message.message ?? `${pending.command} failed`)));
      return;
    }
    if (message.type === 'event') {
      const event = {
        event: String(message.event),
        body: message.body as Record<string, unknown> | undefined,
      };
      for (const l of this.eventListeners) {
        try {
          l(event);
        } catch {
          // A listener's failure must not stop the others.
        }
      }
      return;
    }
    if (message.type === 'request') {
      const command = String(message.command);
      const handler = this.reverse.get(command);
      const respond = (success: boolean, body?: unknown, error?: string) =>
        this.write({
          seq: this.seq++,
          type: 'response',
          request_seq: message.seq,
          command,
          success,
          ...(body !== undefined ? { body } : {}),
          ...(error ? { message: error } : {}),
        });
      if (!handler) {
        respond(false, undefined, `${command} is not supported`);
        return;
      }
      Promise.resolve(handler((message.arguments ?? {}) as Record<string, unknown>)).then(
        (body) => respond(true, body ?? {}),
        (error: unknown) =>
          respond(false, undefined, error instanceof Error ? error.message : String(error)),
      );
    }
  }
}
