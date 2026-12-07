import WebSocket from 'ws';

/**
 * A Chrome DevTools Protocol client: how Node's inspector (`node --inspect`) and Chrome's
 * remote debugging are driven. Commands are answered by id; events go to listeners.
 */
export class CdpClient {
  private ws: WebSocket | null = null;
  private seq = 1;
  private readonly pending = new Map<
    number,
    { resolve: (v: unknown) => void; reject: (e: Error) => void; method: string }
  >();
  private readonly listeners = new Set<(method: string, params: Record<string, unknown>) => void>();
  private readonly closeListeners: (() => void)[] = [];
  closed = false;

  connect(url: string, timeoutMs = 15_000): Promise<void> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url, { perMessageDeflate: false, maxPayload: 256 * 1024 * 1024 });
      const timer = setTimeout(() => {
        ws.terminate();
        reject(new Error('The debugger did not answer'));
      }, timeoutMs);
      ws.once('open', () => {
        clearTimeout(timer);
        this.ws = ws;
        resolve();
      });
      ws.once('error', (error) => {
        clearTimeout(timer);
        if (!this.ws) reject(error);
      });
      ws.on('message', (raw) => this.onMessage(String(raw)));
      ws.on('close', () => this.handleClose());
    });
  }

  send<T = Record<string, unknown>>(
    method: string,
    params: Record<string, unknown> = {},
    timeoutMs = 30_000,
  ): Promise<T> {
    if (this.closed || !this.ws) return Promise.reject(new Error('The debug session has ended'));
    const id = this.seq++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending.delete(id)) reject(new Error(`${method}: the debugger did not answer`));
      }, timeoutMs);
      timer.unref?.();
      this.pending.set(id, {
        method,
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v as T);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      this.ws!.send(JSON.stringify({ id, method, params }));
    });
  }

  onEvent(listener: (method: string, params: Record<string, unknown>) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  onClosed(listener: () => void) {
    this.closeListeners.push(listener);
  }

  close() {
    this.ws?.close();
    this.handleClose();
  }

  private handleClose() {
    if (this.closed) return;
    this.closed = true;
    for (const { reject, method } of this.pending.values())
      reject(new Error(`${method}: the debugger disconnected`));
    this.pending.clear();
    for (const l of this.closeListeners) l();
  }

  private onMessage(raw: string) {
    let message: {
      id?: number;
      result?: unknown;
      error?: { message?: string };
      method?: string;
      params?: Record<string, unknown>;
    };
    try {
      message = JSON.parse(raw) as typeof message;
    } catch {
      return;
    }
    if (typeof message.id === 'number') {
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      if (message.error)
        pending.reject(new Error(message.error.message ?? `${pending.method} failed`));
      else pending.resolve(message.result ?? {});
      return;
    }
    if (message.method) {
      for (const l of this.listeners) {
        try {
          l(message.method, message.params ?? {});
        } catch {
          // One listener's failure must not stop the others.
        }
      }
    }
  }
}
