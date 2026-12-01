export interface Preview {
  readonly overflow: boolean;
  readonly properties: readonly {
    name: string;
    type: string;
    subtype?: string;
    value?: string;
  }[];
  readonly entries?: readonly { key?: { description?: string }; value: { description?: string } }[];
}
export interface RemoteObject {
  readonly type: string;
  readonly subtype?: string;
  readonly className?: string;
  readonly value?: unknown;
  readonly unserializableValue?: string;
  readonly description?: string;
  readonly objectId?: string;
  readonly preview?: Preview;
}
export interface Scope {
  readonly type: string;
  readonly name?: string;
  readonly object: RemoteObject;
}
export interface CallFrame {
  readonly callFrameId: string;
  readonly functionName: string;
  readonly location: { scriptId: string; lineNumber: number; columnNumber?: number };
  readonly url?: string;
  readonly scopeChain: readonly Scope[];
  readonly this: RemoteObject;
}
export interface Paused {
  readonly callFrames: readonly CallFrame[];
  readonly reason: string;
  readonly data?: { description?: string; value?: unknown };
  readonly hitBreakpoints?: readonly string[];
}
export interface Property {
  readonly name: string;
  readonly value?: RemoteObject;
  readonly get?: RemoteObject;
  readonly set?: RemoteObject;
}
export interface Properties {
  readonly result: readonly Property[];
  readonly internalProperties?: readonly { name: string; value?: RemoteObject }[];
}
export interface Evaluated {
  readonly result: RemoteObject;
  readonly exceptionDetails?: { text: string; exception?: RemoteObject };
}

type Listener = (params: never) => void;

/** A Chrome DevTools Protocol session over the inspector's WebSocket (Node 22 has one built in). */
export class Cdp {
  private serial = 0;
  private readonly waiting = new Map<
    number,
    { resolve(value: unknown): void; reject(error: Error): void }
  >();
  private readonly listeners = new Map<string, Listener[]>();
  private closed = false;
  private readonly closers: (() => void)[] = [];

  private constructor(private readonly socket: WebSocket) {
    socket.addEventListener("message", (event) => {
      const parsed: unknown = JSON.parse(String(event.data));
      if (typeof parsed !== "object" || parsed === null) return;
      const id: unknown = Reflect.get(parsed, "id");
      const method: unknown = Reflect.get(parsed, "method");
      const failure: unknown = Reflect.get(parsed, "error");
      const reason: unknown =
        typeof failure === "object" && failure !== null ? Reflect.get(failure, "message") : failure;
      const message = {
        id: typeof id === "number" ? id : undefined,
        method: typeof method === "string" ? method : undefined,
        params: Reflect.get(parsed, "params"),
        result: Reflect.get(parsed, "result"),
        error: failure === undefined ? undefined : { message: String(reason) },
      };
      if (message.id !== undefined) {
        const entry = this.waiting.get(message.id);
        this.waiting.delete(message.id);
        if (message.error) entry?.reject(new Error(message.error.message));
        else entry?.resolve(message.result);
      } else if (message.method)
        for (const listener of this.listeners.get(message.method) ?? [])
          (listener as (params: unknown) => void)(message.params);
    });
    socket.addEventListener("close", () => this.end());
    socket.addEventListener("error", () => this.end());
  }

  static connect(url: string): Promise<Cdp> {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(url);
      socket.addEventListener("open", () => resolve(new Cdp(socket)), { once: true });
      socket.addEventListener("error", () => reject(new Error(`Cannot connect to ${url}`)), {
        once: true,
      });
    });
  }

  private end() {
    if (this.closed) return;
    this.closed = true;
    for (const entry of this.waiting.values()) entry.reject(new Error("Inspector closed"));
    this.waiting.clear();
    for (const closer of this.closers) closer();
  }

  send<T = unknown>(method: string, params: object = {}): Promise<T> {
    if (this.closed) return Promise.reject(new Error("Inspector closed"));
    return new Promise<T>((resolve, reject) => {
      const id = ++this.serial;
      this.waiting.set(id, { resolve: resolve as (value: unknown) => void, reject });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  on(method: string, listener: Listener) {
    this.listeners.set(method, [...(this.listeners.get(method) ?? []), listener]);
  }

  onClose(closer: () => void) {
    this.closers.push(closer);
  }

  close() {
    this.socket.close();
    this.end();
  }
}
