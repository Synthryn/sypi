import { AsyncLocalStorage } from "node:async_hooks";
import { REQUEST_SENT_HEADER } from "../_shared/transient-retry.ts";
import { deltaInput, staleAnchor, type ResponsesAnchor } from "./responses-chain.ts";

const OPENAI_URL = "https://api.openai.com/v1/responses";
const OPENAI_SOCKET = "wss://api.openai.com/v1/responses";
/** A socket nobody sent on for this long is closed. */
export const SOCKET_IDLE_MS = 30_000;
const TERMINAL = new Set(["response.completed", "response.failed", "response.incomplete", "error"]);

/** The session a request belongs to, set by whoever knows it; a request outside one never rides a socket. */
export const socketSession = new AsyncLocalStorage<string>();

/** One reused socket and what its last reply left to chain from. */
interface Entry {
  readonly key: string;
  readonly session: string;
  /** Account and credential generation the socket was opened under. */
  readonly owner: string;
  ws?: WebSocket;
  busy: boolean;
  anchor?: ResponsesAnchor | undefined;
  idle?: ReturnType<typeof setTimeout>;
  /** Ends the reply in flight on this socket with an error. */
  fail?: ((error: Error) => void) | undefined;
}

interface Health {
  /** Sockets that never opened; the second ends the session's use of sockets. */
  refused: number;
  /** Anchors the server rejected; the third ends the session's chaining. */
  stale: number;
}

function open(url: string, authorization: string, signal: AbortSignal | null | undefined) {
  return new Promise<WebSocket>((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    // Node's WebSocket takes request headers in place of the protocols list.
    const ws = new WebSocket(url, { headers: { authorization } });
    const stop = () => {
      ws.close();
      reject(signal?.reason);
    };
    signal?.addEventListener("abort", stop, { once: true });
    ws.addEventListener("open", () => {
      signal?.removeEventListener("abort", stop);
      resolve(ws);
    });
    // The upgrade's HTTP status is not exposed: a refusal is an error event, and a close only
    // sometimes follows it.
    const refused = (detail: string) => () => {
      signal?.removeEventListener("abort", stop);
      reject(new Error(`WebSocket did not open (${detail})`));
    };
    ws.addEventListener("error", refused("upgrade refused or connection failed"));
    ws.addEventListener("close", (event) => refused(`code ${event.code}`)());
  });
}

/** What the transport knows of the account a request is sent for. */
export interface SocketTarget {
  readonly provider: string;
  readonly accountId: string;
  /** Whether the account signs in with a plan rather than a key. */
  readonly oauth: boolean;
  /** Changes whenever the account's key does. */
  readonly generation: string | number;
  /** The destination the request would be sent to over HTTP. */
  readonly url: string;
  /** Where the socket goes; the OpenAI endpoint unless a test says otherwise. */
  readonly socketUrl?: string;
}

/** The target of a request sent for `binding` under `credential`. */
export function socketTarget(
  binding: { readonly provider: string; readonly accountId: string },
  credential: { readonly revision: string | number; readonly secret: { readonly type: string } },
  destination: string | URL | Request,
): SocketTarget {
  return {
    provider: binding.provider,
    accountId: binding.accountId,
    generation: credential.revision,
    url: destination instanceof Request ? destination.url : String(destination),
    oauth: credential.secret.type === "oauth",
  };
}

/**
 * The OpenAI Responses sockets of one runtime application: its setting, its open sockets and how
 * each session fared. Nothing is shared between applications in one process.
 */
export class ResponsesSockets {
  private enabled = false;
  private readonly entries = new Map<string, Entry>();
  private readonly health = new Map<string, Health>();

  private drop(entry: Entry): void {
    clearTimeout(entry.idle);
    if (this.entries.get(entry.key) === entry) this.entries.delete(entry.key);
    entry.ws?.close(1000);
  }

  /** Turns sockets on or off; off closes idle sockets now and a busy one when its reply ends. */
  set(on: boolean): void {
    this.enabled = on;
    if (!on) for (const entry of this.entries.values()) if (!entry.busy) this.drop(entry);
  }

  /** Closes every socket, busy or not, and forgets how each session fared. */
  close(): void {
    for (const entry of this.entries.values()) this.drop(entry);
    this.health.clear();
  }

  /**
   * Sends the OpenAI Responses request over the session's reused socket when sockets are on, and
   * over `http` otherwise. The reply resolves once `response.create` is written, so everything
   * after the send is the idle wait's to judge; a sent request is never sent again, except to
   * replay in full when the server no longer holds the anchor (nothing was generated then).
   */
  fetch(target: SocketTarget, http: typeof fetch): typeof fetch {
    return async (input, init) => {
      const session = socketSession.getStore();
      const body = init?.body;
      if (
        !this.enabled ||
        session === undefined ||
        target.provider !== "responses" ||
        target.oauth ||
        target.url !== OPENAI_URL ||
        typeof body !== "string"
      )
        return http(input, init);
      const known = this.health.get(session) ?? { refused: 0, stale: 0 };
      this.health.set(session, known);
      if (known.refused >= 2) return http(input, init);
      const payload = JSON.parse(body) as Record<string, unknown>;
      const model = String(payload["model"]);
      const key = `${session}\0${model}`;
      const owner = `${target.accountId}\0${target.generation}`;
      let entry = this.entries.get(key);
      // One request at a time owns a socket and its anchor; another goes the usual way.
      if (entry?.busy) return http(input, init);
      if (entry && entry.owner !== owner) {
        this.drop(entry);
        entry = undefined;
      }
      const signal = init?.signal;
      const authorization = new Headers(init?.headers).get("authorization") ?? "";
      const held = entry ?? { key, session, owner, busy: true };
      held.busy = true;
      clearTimeout(held.idle);
      this.entries.set(key, held);
      if (!held.ws) {
        try {
          held.ws = await open(target.socketUrl ?? OPENAI_SOCKET, authorization, signal);
        } catch (error) {
          this.entries.delete(key);
          // An abort is the caller's, not the socket's failing.
          if (signal?.aborted) throw error;
          known.refused++;
          return http(input, init);
        }
        const ws = held.ws;
        ws.addEventListener("close", (event) => {
          if (this.entries.get(key) === held) this.entries.delete(key);
          held.fail?.(
            new Error(
              `Provider \`${target.provider}\` model \`${model}\`: WebSocket closed mid-reply (code ${event.code}); the request was not sent again.`,
            ),
          );
        });
      }
      const ws = held.ws;
      if (signal?.aborted) {
        this.drop(held);
        throw signal.reason;
      }
      const { stream: _stream, ...create } = payload;
      const anchor = known.stale >= 3 ? undefined : held.anchor;
      const delta = anchor && deltaInput(anchor, payload);
      held.anchor = undefined;
      let chained = delta !== undefined;
      ws.send(
        JSON.stringify({
          type: "response.create",
          ...create,
          ...(delta === undefined ? {} : { previous_response_id: anchor?.id, input: delta }),
        }),
      );
      const encoder = new TextEncoder();
      let output: unknown[] = [];
      let ended = false;
      let controller!: ReadableStreamDefaultController<Uint8Array>;
      const end = (error?: Error) => {
        if (ended) return;
        ended = true;
        held.fail = undefined;
        signal?.removeEventListener("abort", abort);
        ws.removeEventListener("message", onMessage);
        if (error) {
          this.drop(held);
          controller.error(error);
        } else {
          held.busy = false;
          // Sockets were turned off during the reply: it finished, now the socket goes.
          if (!this.enabled) this.drop(held);
          else {
            held.idle = setTimeout(() => this.drop(held), SOCKET_IDLE_MS);
            held.idle.unref();
          }
          controller.close();
        }
      };
      const abort = () => end(signal?.reason as Error);
      held.fail = end;
      signal?.addEventListener("abort", abort, { once: true });
      const onMessage = (event: MessageEvent) => {
        if (ended) return;
        const text = String(event.data);
        const message = JSON.parse(text) as Record<string, unknown>;
        const type = String(message["type"]);
        const error = message["error"];
        if (chained && type === "error" && staleAnchor(error)) {
          // The server lost the anchor before generating anything: replay the whole request once.
          chained = false;
          known.stale++;
          ws.send(JSON.stringify({ type: "response.create", ...create }));
          return;
        }
        chained = false;
        const completed = message["response"] as Record<string, unknown> | undefined;
        if (type === "response.output_item.done") output.push(message["item"]);
        controller.enqueue(encoder.encode(`data: ${text}\n\n`));
        if (!TERMINAL.has(type)) return;
        if (type === "response.completed" && typeof completed?.["id"] === "string") {
          const items = Array.isArray(completed["output"]) ? completed["output"] : output;
          held.anchor = { id: completed["id"], request: payload, output: items };
        }
        output = [];
        end();
      };
      ws.addEventListener("message", onMessage);
      const stream = new ReadableStream<Uint8Array>({
        start: (c) => {
          controller = c;
        },
        // The reader gave up before the reply ended: the socket cannot be reused.
        cancel: () => {
          if (!ended) {
            ended = true;
            signal?.removeEventListener("abort", abort);
            ws.removeEventListener("message", onMessage);
            this.drop(held);
          }
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { "content-type": "text/event-stream", [REQUEST_SENT_HEADER]: "1" },
      });
    };
  }
}
