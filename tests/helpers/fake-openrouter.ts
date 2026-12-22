import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

/** One entry of GET /api/v1/models, in the shape OpenRouter documents. */
export interface FakeModel {
  readonly id: string;
  readonly name?: string;
  readonly supported_parameters?: readonly string[];
  readonly context_length?: number;
}

export const DEFAULT_MODELS: readonly FakeModel[] = [
  {
    id: "deepseek/deepseek-v4.1-flash-1017",
    name: "DeepSeek: V4.1 Flash",
    supported_parameters: ["tools", "reasoning", "include_reasoning", "max_tokens"],
    context_length: 128_000,
  },
  {
    id: "z-ai/glm-5",
    name: "Z.AI: GLM 5",
    supported_parameters: ["tools", "reasoning", "include_reasoning"],
    context_length: 200_000,
  },
  {
    id: "anthropic/claude-sonnet-4.6",
    name: "Anthropic: Claude Sonnet 4.6",
    supported_parameters: ["tools", "reasoning", "include_reasoning"],
    context_length: 200_000,
  },
  {
    id: "openai/gpt-5.2",
    name: "OpenAI: GPT-5.2",
    supported_parameters: ["tools", "reasoning", "include_reasoning"],
    context_length: 400_000,
  },
  {
    id: "meta-llama/plain",
    name: "Plain model",
    supported_parameters: ["tools"],
    context_length: 8_000,
  },
];

/** A scripted model turn: what the fake streams back for one chat-completions request. */
export type Turn =
  | { readonly text: string; readonly reasoning?: string; readonly details?: boolean }
  | {
      readonly tool: { readonly name: string; readonly arguments: Record<string, unknown> };
      /** Prose and reasoning the model sends beside the call, as DeepSeek does through the router. */
      readonly text?: string;
      readonly reasoning?: string;
    }
  | { readonly status: number; readonly body: unknown };

export interface FakeOpenRouter {
  readonly origin: string;
  /** Every parsed POST /api/v1/chat/completions body, oldest first. */
  readonly requests: Record<string, unknown>[];
  /** Authorization headers seen on any request. */
  readonly authorizations: string[];
  /** Lists only these models at /api/v1/models/user, as an account whose provider settings narrow it. */
  allow(...ids: string[]): void;
  /** Queue the model's next answers; a request with nothing queued answers "pong". */
  script(...turns: Turn[]): void;
  /** Absolute path of a Node preload that sends openrouter.ai requests to this server. */
  preload(): string;
  close(): Promise<void>;
}

const chunk = (
  delta: Record<string, unknown>,
  finish: string | null,
  extra: Record<string, unknown> = {},
): string =>
  `data: ${JSON.stringify({
    id: "gen-1",
    provider: "DeepSeek",
    model: "deepseek/deepseek-v4.1-flash-1017",
    object: "chat.completion.chunk",
    created: 1_800_000_000,
    choices: [{ index: 0, delta, finish_reason: finish, native_finish_reason: finish }],
    ...extra,
  })}\n\n`;

/** The streaming bytes OpenRouter documents: comment keep-alive, deltas, a final usage chunk, [DONE]. */
function stream(turn: Exclude<Turn, { status: number }>): string {
  const usage = {
    prompt_tokens: 12,
    completion_tokens: 5,
    total_tokens: 17,
    cost: 0.00001,
    prompt_tokens_details: { cached_tokens: 0 },
    completion_tokens_details: { reasoning_tokens: 3 },
  };
  let body = ": OPENROUTER PROCESSING\n\n";
  if ("tool" in turn) {
    const call = {
      index: 0,
      id: "call_1",
      type: "function",
      function: { name: turn.tool.name, arguments: JSON.stringify(turn.tool.arguments) },
    };
    body += chunk({ role: "assistant", content: "", tool_calls: [call] }, null);
    body += chunk({ role: "assistant", content: "" }, "tool_calls");
  } else {
    body += chunk({ role: "assistant", content: "" }, null);
    if (turn.reasoning !== undefined) {
      body += chunk({ role: "assistant", content: "", reasoning: turn.reasoning }, null);
      if (turn.details === true)
        body += chunk(
          {
            role: "assistant",
            content: "",
            reasoning: null,
            reasoning_details: [
              { type: "reasoning.text", text: turn.reasoning, format: "unknown", index: 0 },
            ],
          },
          null,
        );
    }
    body += chunk({ role: "assistant", content: turn.text }, null);
    body += chunk({ role: "assistant", content: "" }, "stop");
  }
  body += `data: ${JSON.stringify({
    id: "gen-1",
    provider: "DeepSeek",
    model: "deepseek/deepseek-v4.1-flash-1017",
    object: "chat.completion.chunk",
    created: 1_800_000_000,
    choices: [],
    usage,
  })}\n\n`;
  return `${body}data: [DONE]\n\n`;
}

/** The single JSON document OpenRouter returns when the request says `stream: false`. */
function completion(turn: Exclude<Turn, { status: number }>): Record<string, unknown> {
  const message =
    "tool" in turn
      ? {
          role: "assistant",
          content: turn.text ?? null,
          refusal: null,
          ...(turn.reasoning === undefined ? {} : { reasoning: turn.reasoning }),
          tool_calls: [
            {
              index: 0,
              id: "call_1",
              type: "function",
              function: { name: turn.tool.name, arguments: JSON.stringify(turn.tool.arguments) },
            },
          ],
        }
      : {
          role: "assistant",
          content: turn.text,
          refusal: null,
          ...(turn.reasoning === undefined ? {} : { reasoning: turn.reasoning }),
          ...(turn.details === true && turn.reasoning !== undefined
            ? {
                reasoning_details: [
                  { type: "reasoning.text", text: turn.reasoning, format: "unknown", index: 0 },
                ],
              }
            : {}),
        };
  const finish = "tool" in turn ? "tool_calls" : "stop";
  return {
    id: "gen-1",
    provider: "DeepSeek",
    model: "deepseek/deepseek-v4.1-flash-1017",
    object: "chat.completion",
    created: 1_800_000_000,
    choices: [
      { logprobs: null, finish_reason: finish, native_finish_reason: finish, index: 0, message },
    ],
    usage: {
      prompt_tokens: 12,
      completion_tokens: 5,
      total_tokens: 17,
      cost: 0.00001,
      is_byok: false,
      prompt_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 },
      cost_details: { upstream_inference_cost: 0.00001 },
      completion_tokens_details: { reasoning_tokens: 3 },
    },
  };
}

const readBody = async (req: IncomingMessage): Promise<string> => {
  let text = "";
  for await (const part of req) text += String(part);
  return text;
};

/** A local OpenRouter: model listing, streaming chat completions, key info. */
export async function startFakeOpenRouter(
  models: readonly FakeModel[] = DEFAULT_MODELS,
): Promise<FakeOpenRouter> {
  const requests: Record<string, unknown>[] = [];
  const authorizations: string[] = [];
  const queue: Turn[] = [];
  let allowed: ReadonlySet<string> | undefined;
  const server: Server = createServer((req, res) => {
    const auth = req.headers.authorization;
    if (auth !== undefined) authorizations.push(auth);
    const url = req.url ?? "";
    if (req.method === "GET" && url.startsWith("/api/v1/models")) {
      res.setHeader("content-type", "application/json");
      const listed =
        url.startsWith("/api/v1/models/user") && allowed !== undefined
          ? models.filter((model) => allowed?.has(model.id))
          : models;
      return void res.end(JSON.stringify({ data: listed }));
    }
    if (req.method === "GET" && url.startsWith("/api/v1/key")) {
      res.setHeader("content-type", "application/json");
      return void res.end(JSON.stringify({ data: { label: "fake", limit: null, usage: 0 } }));
    }
    if (req.method === "POST" && url.startsWith("/api/v1/chat/completions")) {
      void (async () => {
        const text = await readBody(req);
        const body = JSON.parse(text) as Record<string, unknown>;
        requests.push(body);
        const turn = queue.shift() ?? { text: "pong" };
        if ("status" in turn) {
          res.statusCode = turn.status;
          res.setHeader("content-type", "application/json");
          res.end(JSON.stringify(turn.body));
          return;
        }
        if (body["stream"] !== true) {
          res.setHeader("content-type", "application/json");
          res.end(JSON.stringify(completion(turn)));
          return;
        }
        res.setHeader("content-type", "text/event-stream");
        res.end(stream(turn));
      })();
      return;
    }
    res.statusCode = 404;
    res.end("{}");
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  let preloadPath: string | undefined;
  return {
    origin,
    requests,
    authorizations,
    allow: (...ids) => void (allowed = new Set(ids)),
    script: (...turns) => void queue.push(...turns),
    preload: () => {
      if (preloadPath === undefined) {
        preloadPath = join(mkdtempSync(join(tmpdir(), "fake-or-")), "preload.mjs");
        writeFileSync(
          preloadPath,
          `const real = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const m = /^https:\\/\\/openrouter\\.ai(\\/.*)$/u.exec(url);
  return real(m ? ${JSON.stringify(origin)} + m[1] : input, init);
};
`,
        );
      }
      return preloadPath;
    },
    close: () =>
      new Promise<void>((done) => {
        if (preloadPath !== undefined)
          rmSync(dirname(preloadPath), { recursive: true, force: true });
        server.closeAllConnections();
        server.close(() => done());
      }),
  };
}
