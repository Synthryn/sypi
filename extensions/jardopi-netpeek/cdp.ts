/**
 * jardopi-netpeek/cdp — a minimal Chrome DevTools Protocol client over an
 * injectable transport.
 *
 * CDP is JSON-RPC-shaped (`{id, method, params}` requests, `{id, result|error}`
 * responses, `{method, params}` events) carried over a WebSocket, where each
 * WebSocket message is exactly one complete JSON object — so, unlike MCP's
 * NDJSON or LSP's `Content-Length` framing, there is nothing to re-frame. All
 * I/O goes through the `CdpTransport` seam (mirroring `jardopi-mcp`'s
 * `McpTransport`), so tests drive the whole client with an in-memory fake and
 * no real browser. The one production transport, `createWebSocketTransport`,
 * wraps the host's global `WebSocket` (Node 22+); it is feature-detected so a
 * host without it degrades to a clear error instead of crashing (HAR import
 * still works without any browser).
 */

/**
 * Transport seam: a duplex message pipe to one CDP target. `send` writes one
 * already-serialized JSON frame; `onMessage` delivers each complete inbound
 * frame (WebSocket message boundaries are message boundaries); `onClose` fires
 * when the socket ends.
 */
export interface CdpTransport {
  send(frame: string): void;
  onMessage(listener: (frame: string) => void): void;
  onClose(listener: () => void): void;
  close(): void;
}

/** One CDP domain event (e.g. `Network.requestWillBeSent`). */
export interface CdpEvent {
  method: string;
  params: Record<string, unknown>;
}

/** A debuggable target as reported by `http://<host>:<port>/json`. */
export interface CdpTarget {
  id: string;
  type: string;
  title: string;
  url: string;
  webSocketDebuggerUrl: string;
}

/** Response of `Network.getResponseBody`. */
export interface ResponseBody {
  body: string;
  base64Encoded: boolean;
}

const DEFAULT_TIMEOUT_MS = 10_000;

/** Error carrying a CDP error code from the browser. */
export class CdpError extends Error {
  readonly code: number;

  constructor(code: number, message: string) {
    super(message);
    this.name = "CdpError";
    this.code = code;
  }
}

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export interface CdpClientOptions {
  timeoutMs?: number;
}

/**
 * A CDP client bound to one target's WebSocket. Correlates requests to
 * responses by id and fans domain events out to registered listeners (the
 * capture buffer subscribes here). Mirrors `jardopi-mcp`'s `McpClient`.
 */
export class CdpClient {
  private readonly transport: CdpTransport;
  private readonly pending = new Map<number, PendingRequest>();
  private readonly eventListeners: Array<(event: CdpEvent) => void> = [];
  private readonly timeoutMs: number;
  private nextId = 1;
  private closed = false;

  constructor(transport: CdpTransport, options?: CdpClientOptions) {
    this.transport = transport;
    this.timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    transport.onMessage((frame) => {
      this.receive(frame);
    });
    transport.onClose(() => {
      this.failAll(new Error("CDP transport closed"));
    });
  }

  /** Subscribe to CDP domain events (e.g. Network.*). */
  onEvent(listener: (event: CdpEvent) => void): void {
    this.eventListeners.push(listener);
  }

  /** Subscribe to the Network domain so request/response events start flowing. */
  async enableNetwork(): Promise<void> {
    await this.request("Network.enable", {});
  }

  /** Fetch one response's body (may be base64 for binary payloads). */
  async getResponseBody(requestId: string): Promise<ResponseBody> {
    const result = await this.request("Network.getResponseBody", { requestId });
    if (isRecord(result) && typeof result["body"] === "string") {
      return { body: result["body"], base64Encoded: result["base64Encoded"] === true };
    }
    return { body: "", base64Encoded: false };
  }

  /** Reject all in-flight requests and terminate the transport. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.failAll(new Error("CDP client closed"));
    this.transport.close();
  }

  private request(method: string, params: Record<string, unknown>): Promise<unknown> {
    if (this.closed) return Promise.reject(new Error("CDP client closed"));
    const id = this.nextId;
    this.nextId += 1;
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending.delete(id)) reject(new Error(`CDP request "${method}" timed out`));
      }, this.timeoutMs);
      if (typeof timer.unref === "function") timer.unref();
      this.pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
      this.transport.send(JSON.stringify({ id, method, params }));
    });
  }

  private receive(frame: string): void {
    let message: unknown;
    try {
      message = JSON.parse(frame);
    } catch {
      return; // non-JSON noise — drop it
    }
    if (!isRecord(message)) return;
    const id = message["id"];
    if (typeof id === "number") {
      const waiter = this.pending.get(id);
      if (waiter === undefined) return;
      this.pending.delete(id);
      const error = message["error"];
      if (isRecord(error)) {
        const code = typeof error["code"] === "number" ? error["code"] : -1;
        const msg = typeof error["message"] === "string" ? error["message"] : "CDP error";
        waiter.reject(new CdpError(code, msg));
      } else {
        waiter.resolve(message["result"]);
      }
      return;
    }
    const method = message["method"];
    if (typeof method === "string") {
      const params = isRecord(message["params"]) ? message["params"] : {};
      for (const listener of this.eventListeners) listener({ method, params });
    }
  }

  private failAll(error: Error): void {
    for (const waiter of this.pending.values()) waiter.reject(error);
    this.pending.clear();
  }
}

function isTarget(value: unknown): value is CdpTarget {
  return (
    isRecord(value) &&
    typeof value["id"] === "string" &&
    typeof value["type"] === "string" &&
    typeof value["webSocketDebuggerUrl"] === "string"
  );
}

/**
 * List a browser's debuggable targets via its HTTP endpoint
 * (`http://<host>:<port>/json`). Uses the injected `fetch` so target discovery
 * is testable without a live browser. Throws on a non-OK response so `attach`
 * can turn a refused connection into a launch hint.
 */
export async function fetchTargets(base: string, fetchImpl: typeof fetch): Promise<CdpTarget[]> {
  const response = await fetchImpl(`${base}/json`);
  if (!response.ok) throw new Error(`CDP HTTP ${response.status} from ${base}/json`);
  const data: unknown = await response.json();
  if (!Array.isArray(data)) return [];
  const targets: CdpTarget[] = [];
  for (const entry of data) {
    if (isTarget(entry)) {
      targets.push({
        id: entry.id,
        type: entry.type,
        title: typeof entry.title === "string" ? entry.title : "",
        url: entry.url,
        webSocketDebuggerUrl: entry.webSocketDebuggerUrl,
      });
    }
  }
  return targets;
}

/** The slice of the WHATWG WebSocket the transport uses (host global, Node 22+). */
interface MinimalWebSocket {
  send(data: string): void;
  close(): void;
  readyState: number;
  addEventListener(type: string, listener: (event: unknown) => void): void;
}
type WebSocketCtor = new (url: string) => MinimalWebSocket;

const WS_OPEN = 1;

function frameData(event: unknown): string | undefined {
  if (!isRecord(event)) return undefined;
  const data = event["data"];
  return typeof data === "string" ? data : undefined;
}

/**
 * Production transport: one WebSocket to a CDP target's `webSocketDebuggerUrl`.
 * The host's global `WebSocket` is feature-detected (Node 22+); its absence
 * throws a clear, actionable error rather than a `ReferenceError`. Frames sent
 * before the socket opens are queued and flushed on open. Never used by tests
 * (they inject a fake) — it only has to stay type-clean and not crash the host.
 */
export function createWebSocketTransport(url: string): CdpTransport {
  const ctor = (globalThis as { WebSocket?: WebSocketCtor }).WebSocket;
  if (ctor === undefined) {
    throw new Error(
      'netpeek: this host has no global WebSocket (needs Node 22+); use `op:"har"` to import a DevTools HAR export instead',
    );
  }
  const socket = new ctor(url);
  const messageListeners: Array<(frame: string) => void> = [];
  const closeListeners: Array<() => void> = [];
  const outbox: string[] = [];
  let open = false;
  let closed = false;

  socket.addEventListener("open", () => {
    open = true;
    for (const frame of outbox.splice(0)) socket.send(frame);
  });
  socket.addEventListener("message", (event) => {
    const data = frameData(event);
    if (data !== undefined) for (const listener of messageListeners) listener(data);
  });
  const emitClose = (): void => {
    if (closed) return;
    closed = true;
    for (const listener of closeListeners) listener();
  };
  socket.addEventListener("close", emitClose);
  // A socket error (refused, reset) must degrade to a disconnect, never an
  // uncaught host crash — same discipline as jardopi-mcp's stdio transport.
  socket.addEventListener("error", emitClose);

  return {
    send(frame: string): void {
      if (closed) return;
      if (open && socket.readyState === WS_OPEN) socket.send(frame);
      else outbox.push(frame);
    },
    onMessage(listener: (frame: string) => void): void {
      messageListeners.push(listener);
    },
    onClose(listener: () => void): void {
      closeListeners.push(listener);
    },
    close(): void {
      if (closed) return;
      closed = true;
      try {
        socket.close();
      } catch {
        // already closing/closed — nothing to do
      }
    },
  };
}
