/**
 * test/bench/harness/mock-model is a deterministic local model server.
 *
 * Speaks the Anthropic Messages wire protocol (`POST /v1/messages`, SSE stream)
 * so the pi session under test can be pointed at it via a `models.json` custom
 * provider (`api: "anthropic-messages"`, `baseUrl: <this server>`). Every reply
 * is canned. It uses no network or nondeterminism, so the mock-tier harness never
 * depends on a live model.
 *
 * HARD BOUNDARY: like `driver.ts`, this file imports ZERO project code. It imports only
 * Node builtins. It previously lived under the (now-removed) e2e user tier and
 * was ported here verbatim since the bench tier (`test/bench`) is its only
 * remaining consumer.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

/** A canned assistant reply. Omitted fields fall back to a plain "OK" text turn. */
export interface CannedResponse {
  readonly text?: string;
  readonly toolCalls?: readonly ToolCall[];
  readonly stopReason?: "end_turn" | "tool_use";
  readonly inputTokens?: number;
  readonly outputTokens?: number;
  /** Hold the first text delta so a real TUI can render its streaming state. */
  readonly firstTextDeltaDelayMs?: number;
  /** Fine-grained stream controls for transport recovery tests. */
  readonly stream?: StreamScript;
  /** Return a provider-shaped HTTP error instead of opening an SSE stream. */
  readonly failure?: HttpFailure;
}

/** A deterministic way to shape one otherwise successful SSE response. */
export interface StreamScript {
  /** Text deltas to emit in order; when omitted, `text` is emitted as one delta. */
  readonly textChunks?: readonly string[];
  /** Wait between text deltas, including after the first one. */
  readonly paceMs?: number;
  /** Wait after this many text deltas have been written. */
  readonly stallAfterTextChunks?: number;
  /** The bounded wait used with `stallAfterTextChunks`. */
  readonly stallMs?: number;
  /** Raw event data to write in place of the normal Anthropic event payload. */
  readonly malformedEventData?: string;
}

/** A deterministic provider failure, including retry guidance when applicable. */
export interface HttpFailure {
  readonly status: number;
  readonly message: string;
  readonly retryAfterMs?: number;
}

export interface ToolCall {
  readonly id: string;
  readonly name: string;
  readonly input: Readonly<Record<string, unknown>>;
}

/** A recorded request, for a spec to assert what the session actually sent. */
export interface RecordedRequest {
  readonly attempt: number;
  readonly method: string;
  readonly path: string;
  readonly headers: Readonly<Record<string, string | readonly string[] | undefined>>;
  readonly body: unknown;
  outcome: "completed" | "failed" | "malformed" | "stalled";
}

export type Responder = CannedResponse | ((body: unknown) => CannedResponse);

export interface MockModelOptions {
  /** Ordered responses consumed by message requests. */
  readonly responses?: readonly Responder[];
  /** Reuse the final scripted response after the script has been consumed. */
  readonly repeatLast?: boolean;
}

export interface MockModel {
  readonly url: string;
  readonly port: number;
  readonly requests: readonly RecordedRequest[];
  close(): Promise<void>;
}

function isMockModelOptions(value: Responder | MockModelOptions): value is MockModelOptions {
  return (
    typeof value === "object" && value !== null && ("responses" in value || "repeatLast" in value)
  );
}

function sse(res: ServerResponse, event: string, data: unknown): void {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let raw = "";
    req.on("data", (chunk: Buffer) => {
      raw += chunk.toString("utf8");
    });
    req.on("end", () => resolve(raw));
    req.on("error", reject);
  });
}

function resolveResponse(responder: Responder | undefined, body: unknown): CannedResponse {
  return typeof responder === "function" ? responder(body) : (responder ?? {});
}

/** Stream a canned reply as an Anthropic Messages SSE event sequence. */
function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function streamAnthropic(res: ServerResponse, reply: CannedResponse): Promise<void> {
  res.writeHead(200, {
    "content-type": "text/event-stream",
    "cache-control": "no-cache",
    connection: "keep-alive",
  });

  const text = reply.text ?? "OK";
  const stream = reply.stream;
  const toolCalls = reply.toolCalls ?? [];
  const stopReason = reply.stopReason ?? (toolCalls.length > 0 ? "tool_use" : "end_turn");
  const inputTokens = reply.inputTokens ?? 8;
  const outputTokens = reply.outputTokens ?? 4;

  if (stream?.malformedEventData !== undefined) {
    res.write(`event: message_start\ndata: ${stream.malformedEventData}\n\n`);
    res.end();
    return;
  }

  sse(res, "message_start", {
    type: "message_start",
    message: {
      id: "msg_mock",
      type: "message",
      role: "assistant",
      model: "mock-model",
      content: [],
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: inputTokens, output_tokens: 0 },
    },
  });

  let index = 0;

  if (text.length > 0 && toolCalls.length === 0) {
    sse(res, "content_block_start", {
      type: "content_block_start",
      index,
      content_block: { type: "text", text: "" },
    });
    const firstTextDeltaDelayMs = reply.firstTextDeltaDelayMs ?? 0;
    if (firstTextDeltaDelayMs > 0) await delay(firstTextDeltaDelayMs);
    const chunks = stream?.textChunks ?? [text];
    for (const [chunkIndex, chunk] of chunks.entries()) {
      sse(res, "content_block_delta", {
        type: "content_block_delta",
        index,
        delta: { type: "text_delta", text: chunk },
      });
      if (stream?.stallAfterTextChunks === chunkIndex + 1) {
        const stallMs = stream.stallMs ?? 0;
        if (stallMs > 0) await delay(stallMs);
      }
      if (stream?.paceMs !== undefined && stream.paceMs > 0 && chunkIndex < chunks.length - 1) {
        await delay(stream.paceMs);
      }
    }
    sse(res, "content_block_stop", { type: "content_block_stop", index });
    index += 1;
  }

  for (const call of toolCalls) {
    sse(res, "content_block_start", {
      type: "content_block_start",
      index,
      content_block: { type: "tool_use", id: call.id, name: call.name, input: {} },
    });
    sse(res, "content_block_delta", {
      type: "content_block_delta",
      index,
      delta: { type: "input_json_delta", partial_json: JSON.stringify(call.input) },
    });
    sse(res, "content_block_stop", { type: "content_block_stop", index });
    index += 1;
  }

  sse(res, "message_delta", {
    type: "message_delta",
    delta: { stop_reason: stopReason, stop_sequence: null },
    usage: { output_tokens: outputTokens },
  });
  sse(res, "message_stop", { type: "message_stop" });
  res.end();
}

function sendFailure(res: ServerResponse, failure: HttpFailure): void {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (failure.retryAfterMs !== undefined) {
    headers["retry-after"] = String(Math.max(1, Math.ceil(failure.retryAfterMs / 1000)));
  }
  res.writeHead(failure.status, headers);
  res.end(JSON.stringify({ type: "error", error: { message: failure.message } }));
}

/** Start a local mock model server. Resolves once it is listening. */
export function startMockModel(responder?: Responder): Promise<MockModel>;
export function startMockModel(options?: MockModelOptions): Promise<MockModel>;
export function startMockModel(
  responderOrOptions?: Responder | MockModelOptions,
): Promise<MockModel> {
  const requests: RecordedRequest[] = [];
  const options =
    responderOrOptions !== undefined && isMockModelOptions(responderOrOptions)
      ? responderOrOptions
      : undefined;
  const fallback: Responder | undefined =
    responderOrOptions !== undefined && !isMockModelOptions(responderOrOptions)
      ? responderOrOptions
      : undefined;
  let messageAttempt = 0;

  function scriptedResponse(body: unknown): CannedResponse {
    const currentOptions = options;
    const script = currentOptions?.responses;
    const responder =
      script === undefined
        ? fallback
        : (script[messageAttempt] ??
          (currentOptions?.repeatLast === true ? script.at(-1) : undefined));
    messageAttempt += 1;
    return resolveResponse(responder, body);
  }

  const server: Server = createServer((req, res) => {
    void (async () => {
      const path = req.url ?? "";
      const raw = await readBody(req);
      let body: unknown;
      try {
        body = raw.length > 0 ? JSON.parse(raw) : undefined;
      } catch {
        body = raw;
      }
      const record: RecordedRequest = {
        attempt: requests.length + 1,
        method: req.method ?? "GET",
        path,
        headers: { ...req.headers },
        body,
        outcome: "completed",
      };
      requests.push(record);

      // Token counting endpoint — a flat estimate is enough for the session.
      if (path.endsWith("/count_tokens")) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ input_tokens: 8 }));
        return;
      }

      if (path.endsWith("/v1/messages") || path.endsWith("/messages")) {
        const reply = scriptedResponse(body);
        if (reply.failure !== undefined) {
          record.outcome = "failed";
          sendFailure(res, reply.failure);
          return;
        }
        if (reply.stream?.malformedEventData !== undefined) record.outcome = "malformed";
        else if (reply.stream?.stallAfterTextChunks !== undefined) record.outcome = "stalled";
        await streamAnthropic(res, reply);
        return;
      }

      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ type: "error", error: { message: `no mock route for ${path}` } }));
    })();
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address() as AddressInfo;
      resolve({
        url: `http://127.0.0.1:${address.port}`,
        port: address.port,
        requests,
        close: () =>
          new Promise<void>((res, rej) =>
            server.close((err) => {
              if (err) rej(err);
              else res();
            }),
          ),
      });
    });
  });
}
