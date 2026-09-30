export type RpcId = number | string;

interface PendingRequest {
  resolve(value: unknown): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout>;
}

interface JsonLineRpcPeerOptions {
  write(line: string): void;
  onNotification?(method: string, params: unknown): void;
  onServerRequest?(id: RpcId, method: string, params: unknown): void;
  onProtocolError?(error: Error): void;
  requestTimeoutMs?: number;
}

export class JsonLineRpcPeer {
  private buffer = '';
  private nextId = 1;
  private closed = false;
  private readonly pending = new Map<RpcId, PendingRequest>();

  constructor(private readonly options: JsonLineRpcPeerOptions) {}

  request<T>(method: string, params: unknown): Promise<T> {
    if (this.closed) return Promise.reject(new Error('JSON-RPC peer is closed'));
    const id = this.nextId++;

    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`codex app-server request timed out: ${method}`));
      }, this.options.requestTimeoutMs ?? 15_000);
      this.pending.set(id, { resolve: resolve as (value: unknown) => void, reject, timer });

      try {
        this.options.write(`${JSON.stringify({ id, method, params })}\n`);
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  notify(method: string, params: unknown = {}): void {
    if (!this.closed) this.options.write(`${JSON.stringify({ method, params })}\n`);
  }

  respond(id: RpcId, result: unknown): void {
    if (!this.closed) this.options.write(`${JSON.stringify({ id, result })}\n`);
  }

  respondError(id: RpcId, code: number, message: string): void {
    if (!this.closed) this.options.write(`${JSON.stringify({ id, error: { code, message } })}\n`);
  }

  feed(chunk: string): void {
    if (this.closed) return;
    this.buffer += chunk;

    for (;;) {
      const newline = this.buffer.indexOf('\n');
      if (newline < 0) return;
      const line = this.buffer.slice(0, newline).trim();
      this.buffer = this.buffer.slice(newline + 1);
      if (!line) continue;

      try {
        this.route(JSON.parse(line));
      } catch (error) {
        this.options.onProtocolError?.(error instanceof Error ? error : new Error(String(error)));
      }
    }
  }

  close(error: Error): void {
    if (this.closed) return;
    this.closed = true;
    for (const request of this.pending.values()) {
      clearTimeout(request.timer);
      request.reject(error);
    }
    this.pending.clear();
    this.buffer = '';
  }

  private route(message: unknown): void {
    if (!message || typeof message !== 'object') throw new Error('Invalid JSON-RPC message');
    const value = message as {
      id?: RpcId;
      method?: string;
      params?: unknown;
      result?: unknown;
      error?: { message?: string };
    };

    if (typeof value.method === 'string' && value.id !== undefined) {
      this.options.onServerRequest?.(value.id, value.method, value.params);
      return;
    }
    if (typeof value.method === 'string') {
      this.options.onNotification?.(value.method, value.params);
      return;
    }
    if (value.id === undefined) throw new Error('JSON-RPC response has no id');

    const pending = this.pending.get(value.id);
    if (!pending) return;
    clearTimeout(pending.timer);
    this.pending.delete(value.id);
    if (value.error) pending.reject(new Error(value.error.message || 'codex app-server error'));
    else pending.resolve(value.result);
  }
}
