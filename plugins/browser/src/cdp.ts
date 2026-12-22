type Params = Record<string, unknown>;
export type Listener = (params: Params, sessionId: string | undefined) => void;

export const str = (value: unknown) => (typeof value === "string" ? value : undefined);
const asParams = (value: unknown): Params | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : undefined;
/** The part of a WebSocket the connection uses. */
export interface CdpSocket {
  addEventListener(type: "message" | "close", listener: (event: { data?: unknown }) => void): void;
  send(data: string): void;
  close(): void;
}
/** A DevTools protocol connection: request/response by id, events by method name. */
export class Cdp {
  private serial = 0;
  private readonly pending = new Map<
    number,
    { resolve(value: Params): void; reject(error: Error): void; timer: NodeJS.Timeout }
  >();
  private readonly listeners = new Map<string, Set<Listener>>();
  private closed = false;
  private constructor(
    private readonly socket: CdpSocket,
    private readonly timeoutMs: number,
  ) {
    socket.addEventListener("message", (event) => this.receive(String(event.data)));
    socket.addEventListener("close", () => this.fail(new Error("Browser connection closed")));
  }
  /** A DevTools connection over a socket that is not a browser's own (the Chrome relay). */
  static over(socket: CdpSocket, timeoutMs: number): Cdp {
    return new Cdp(socket, timeoutMs);
  }
  static connect(url: string, timeoutMs: number): Promise<Cdp> {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(url);
      const timer = setTimeout(() => {
        socket.close();
        reject(new Error("Browser did not accept the DevTools connection"));
      }, timeoutMs);
      socket.addEventListener("open", () => {
        clearTimeout(timer);
        resolve(new Cdp(socket, timeoutMs));
      });
      socket.addEventListener("error", () => {
        clearTimeout(timer);
        reject(new Error("Browser DevTools connection failed"));
      });
    });
  }
  get open(): boolean {
    return !this.closed;
  }
  send(
    method: string,
    params: Params = {},
    sessionId?: string,
    timeoutMs = this.timeoutMs,
  ): Promise<Params> {
    if (this.closed) return Promise.reject(new Error("Browser connection closed"));
    const id = ++this.serial;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Browser did not answer ${method}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  }
  on(method: string, listener: Listener): () => void {
    const set = this.listeners.get(method) ?? new Set();
    set.add(listener);
    this.listeners.set(method, set);
    return () => set.delete(listener);
  }
  /** Resolves with the next `method` event accepted by `match`. */
  once(
    method: string,
    match: (params: Params, sessionId: string | undefined) => boolean,
    timeoutMs: number,
  ): Promise<Params> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        off();
        reject(new Error(`Timed out waiting for ${method}`));
      }, timeoutMs);
      const off = this.on(method, (params, sessionId) => {
        if (!match(params, sessionId)) return;
        clearTimeout(timer);
        off();
        resolve(params);
      });
    });
  }
  close(): void {
    this.fail(new Error("Browser connection closed"));
    this.socket.close();
  }
  private receive(text: string): void {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed !== "object" || parsed === null) return;
    const field = (name: string): unknown => Reflect.get(parsed, name);
    const failure = asParams(field("error"));
    const id = field("id");
    const message = {
      id: typeof id === "number" ? id : undefined,
      result: asParams(field("result")),
      error: failure ? { message: str(failure["message"]) } : undefined,
      method: str(field("method")),
      params: asParams(field("params")),
      sessionId: str(field("sessionId")),
    };
    if (message.id !== undefined) {
      const waiter = this.pending.get(message.id);
      if (!waiter) return;
      clearTimeout(waiter.timer);
      this.pending.delete(message.id);
      if (message.error) waiter.reject(new Error(message.error.message ?? "Browser refused"));
      else waiter.resolve(message.result ?? {});
    } else if (message.method)
      for (const listener of this.listeners.get(message.method) ?? [])
        listener(message.params ?? {}, message.sessionId);
  }
  private fail(error: Error): void {
    this.closed = true;
    for (const waiter of this.pending.values()) {
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }
    this.pending.clear();
  }
}
