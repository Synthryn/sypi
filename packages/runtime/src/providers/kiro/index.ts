import { randomUUID } from "node:crypto";
import { isRecord, parseJsonObject } from "../../../../protocol/src/value-guards.ts";
import type { PluginHostJson } from "../../../../protocol/src/plugin-host-contract.ts";
import type {
  ProviderPrepareInput,
  ToolOffer,
  TurnMessage,
} from "../../../../protocol/src/plugin-customization-contract.ts";
import { defineChatProvider } from "../_shared/chat-provider.ts";
import { errorResponse, startChatStream, type ChatEvent } from "../_shared/chat-sse.ts";
import {
  bodyText,
  refuseDestination,
  type HostContext,
  type HostListing,
  type HostRequest,
  type HostTransport,
} from "../_shared/host-transport.ts";
import {
  KIRO_API_KEY_PREFIX,
  KiroError,
  resolveKiroApiKeyRegion,
  type KiroErrorKind,
} from "./endpoint.ts";
import { decodeKiroLogin, KiroAuthError } from "./login.ts";
import { listKiroModels } from "./models.ts";
import { buildKiroRequest } from "./request.ts";
import { streamKiro, type KiroStreamEvent } from "./stream.ts";

const PLACEHOLDER = "https://kiro.invalid/v1/chat/completions";

/** Where a turn goes: an API key's region comes from KIRO_API_REGION or a probe, a sign-in's from itself. */
interface Access {
  readonly token: string;
  readonly region?: string;
  readonly profileArn?: string;
}

function accessOf(secret: string): Access {
  if (secret.startsWith(KIRO_API_KEY_PREFIX)) return { token: secret };
  const login = decodeKiroLogin(secret);
  return {
    token: login.accessToken,
    region: login.region,
    ...(login.profileArn === undefined ? {} : { profileArn: login.profileArn }),
  };
}

const text = (content: unknown): string =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content
          .map((part) => (isRecord(part) && typeof part["text"] === "string" ? part["text"] : ""))
          .join("")
      : "";

const offer = (name: string, description: string, schema: unknown): ToolOffer => ({
  target: { kind: "core", id: name },
  alias: name,
  description,
  inputSchema: (isRecord(schema) ? schema : { type: "object", properties: {} }) as never,
  schemaRevision: "1",
});

/** The chat body's turn as the normalized conversation the Kiro builder takes; tools are named by their alias. */
function normalize(body: Record<string, unknown>): {
  input: ProviderPrepareInput;
  historyTools: ToolOffer[];
} {
  const tools: ToolOffer[] = [];
  for (const tool of Array.isArray(body["tools"]) ? body["tools"] : []) {
    const fn = isRecord(tool) ? tool["function"] : undefined;
    if (isRecord(fn) && typeof fn["name"] === "string")
      tools.push(
        offer(
          fn["name"],
          typeof fn["description"] === "string" ? fn["description"] : "",
          fn["parameters"],
        ),
      );
  }
  const historyTools: ToolOffer[] = [];
  const messages: TurnMessage[] = [];
  for (const message of Array.isArray(body["messages"]) ? body["messages"] : []) {
    if (!isRecord(message)) continue;
    const role = message["role"];
    if (role === "system" || role === "developer" || role === "user" || role === "assistant") {
      const content = text(message["content"]);
      if (content !== "")
        messages.push({ kind: role === "developer" ? "system" : role, text: content });
      for (const call of Array.isArray(message["tool_calls"]) ? message["tool_calls"] : []) {
        const fn = isRecord(call) ? call["function"] : undefined;
        if (!isRecord(fn) || typeof fn["name"] !== "string" || typeof call["id"] !== "string")
          continue;
        const name = fn["name"];
        let args: unknown = {};
        try {
          args = JSON.parse(typeof fn["arguments"] === "string" ? fn["arguments"] : "{}");
        } catch {
          // An unreadable argument string is replayed as no arguments.
        }
        if (![...tools, ...historyTools].some((tool) => tool.alias === name))
          historyTools.push(offer(name, "", undefined));
        messages.push({
          kind: "tool-call",
          callId: call["id"],
          tool: { kind: "core", id: name },
          arguments: (isRecord(args) ? args : {}) as PluginHostJson,
        });
      }
    } else if (role === "tool" && typeof message["tool_call_id"] === "string") {
      messages.push({
        kind: "tool-result",
        callId: message["tool_call_id"],
        result: { status: "completed", text: text(message["content"]), artifacts: [] },
      });
    }
  }
  const limit = body["max_completion_tokens"] ?? body["max_tokens"];
  return {
    input: {
      requestId: randomUUID(),
      modelId: typeof body["model"] === "string" ? body["model"] : "",
      messages,
      tools,
      options: { effort: null, maxOutputTokens: typeof limit === "number" ? limit : 0 },
    },
    historyTools,
  };
}

const STATUS: Readonly<Record<KiroErrorKind, number>> = {
  auth: 401,
  "rate-limit": 429,
  server: 500,
  "context-overflow": 413,
  request: 400,
  region: 400,
  stream: 502,
};

/** The HTTP status a dialect classifies a failed turn by. */
export function kiroFailure(error: unknown): Response | undefined {
  if (error instanceof KiroAuthError) return errorResponse(401, error.message);
  if (!(error instanceof KiroError)) return undefined;
  const status =
    error.kind === "context-overflow" || error.status === undefined
      ? STATUS[error.kind]
      : error.status;
  return errorResponse(status, error.message);
}

async function* events(source: AsyncIterable<KiroStreamEvent>): AsyncGenerator<ChatEvent> {
  let index = 0;
  for await (const event of source) {
    switch (event.type) {
      case "text":
        yield { type: "text", text: event.text };
        break;
      case "thinking":
        yield { type: "reasoning", text: event.text };
        break;
      case "tool-call":
        yield {
          type: "tool",
          index: index++,
          id: event.id,
          name: event.name,
          arguments: JSON.stringify(event.arguments),
        };
        break;
      case "done":
        if (event.usage !== null)
          yield { type: "usage", input: event.usage.input, output: event.usage.output };
        if (event.finish === "limit") yield { type: "length" };
        break;
      default:
        break;
    }
  }
}

/** Regions an API key resolved to, so a probe happens once per key per process. */
const keyRegions = new Map<string, string>();

async function regionOf(
  access: Access,
  fetcher: typeof fetch,
  signal: AbortSignal | null | undefined,
): Promise<string> {
  if (access.region !== undefined) return access.region;
  const known = keyRegions.get(access.token);
  if (known !== undefined) return known;
  const { region } = await resolveKiroApiKeyRegion({
    token: access.token,
    fetcher,
    signal: signal ?? undefined,
  });
  keyRegions.set(access.token, region);
  return region;
}

async function listModels(input: HostListing) {
  const access = accessOf(input.token);
  const { models } = await listKiroModels({
    token: access.token,
    region: access.region,
    profileArn: access.profileArn,
    fetcher: input.fetcher,
    signal: input.signal,
  });
  return [...models];
}

export const kiroTransport: HostTransport = {
  label: "Kiro",
  accepts: (url) => url === PLACEHOLDER,
  routeSettings: {},
  listModels,
  async send(request: HostRequest, context: HostContext): Promise<Response> {
    if (request.url !== PLACEHOLDER) return refuseDestination("Kiro");
    const body = parseJsonObject(bodyText(request.body), "Kiro request body");
    try {
      const access = accessOf(context.token);
      context.protect(access.token);
      const { input, historyTools } = normalize(body);
      const region = await regionOf(access, context.fetcher, request.signal);
      const kiroRequest = buildKiroRequest(input, {
        conversationId: randomUUID(),
        profileArn: access.profileArn,
        historyTools,
      });
      return await startChatStream(
        events(
          streamKiro({
            region,
            token: access.token,
            request: kiroRequest,
            fetcher: context.fetcher,
            signal: request.signal ?? undefined,
          }),
        ),
        { model: input.modelId },
        kiroFailure,
      );
    } catch (error) {
      const rejected = kiroFailure(error);
      if (rejected === undefined) throw error;
      return rejected;
    }
  },
};

export const kiroProvider = defineChatProvider({
  id: "kiro",
  label: "Kiro",
  endpoint: PLACEHOLDER,
  options: { service: "kiro" },
  auth: { envKeys: ["KIRO_API_KEY"], key: "required" },
  login: "device-code",
  defaultModel: "auto",
  catalogs: { "models.dev": null, "pi.dev": null, openrouter: null },
  quirks: [
    "talks Amazon Kiro's CodeWhisperer streaming service (AWS event stream), translated to the chat dialect",
    "a ksk_ API key (KIRO_API_KEY) routes to KIRO_API_REGION, or to the one of us-east-1 and eu-central-1 that accepts it; a Builder ID, Google, GitHub or IAM Identity Center sign-in carries its own region and profile",
    "models are read from the account's own listing; nothing is bundled",
    "thinking effort is not sent",
  ],
});
