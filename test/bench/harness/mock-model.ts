/**
 * test/bench/harness/mock-model — a deterministic local model server.
 *
 * Speaks the Anthropic Messages wire protocol (`POST /v1/messages`, SSE stream)
 * so the pi session under test can be pointed at it via a `models.json` custom
 * provider (`api: "anthropic-messages"`, `baseUrl: <this server>`). Every reply
 * is canned — no network, no nondeterminism — so the mock-tier harness never
 * depends on a live model.
 *
 * HARD BOUNDARY: like `driver.ts`, this file imports ZERO project code — only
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
}

export interface ToolCall {
  readonly id: string;
  readonly name: string;
  readonly input: Readonly<Record<string, unknown>>;
}

/** A recorded request, for a spec to assert what the session actually sent. */
export interface RecordedRequest {
  readonly path: string;
  readonly body: unknown;
}

export type Responder = CannedResponse | ((body: unknown) => CannedResponse);

export interface MockModel {
  readonly url: string;
  readonly port: number;
  readonly requests: readonly RecordedRequest[];
  close(): Promise<void>;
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
  const base = typeof responder === "function" ? responder(body) : (responder ?? {});
  return base;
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
  const toolCalls = reply.toolCalls ?? [];
  const stopReason = reply.stopReason ?? (toolCalls.length > 0 ? "tool_use" : "end_turn");
  const inputTokens = reply.inputTokens ?? 8;
  const outputTokens = reply.outputTokens ?? 4;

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
    sse(res, "content_block_delta", {
      type: "content_block_delta",
      index,
      delta: { type: "text_delta", text },
    });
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

/** Start a local mock model server. Resolves once it is listening. */
export function startMockModel(responder?: Responder): Promise<MockModel> {
  const requests: RecordedRequest[] = [];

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
      requests.push({ path, body });

      // Token counting endpoint — a flat estimate is enough for the session.
      if (path.endsWith("/count_tokens")) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ input_tokens: 8 }));
        return;
      }

      if (path.endsWith("/v1/messages") || path.endsWith("/messages")) {
        await streamAnthropic(res, resolveResponse(responder, body));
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
