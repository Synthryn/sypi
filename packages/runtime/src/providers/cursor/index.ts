import { parseJsonObject } from "../../../../protocol/src/value-guards.ts";
import { randomUUID } from "node:crypto";
import { jwtExpiry, type PollLogin, type TokenExchange } from "../_shared/browser-login.ts";
import { builtInModel, defineChatProvider } from "../_shared/chat-provider.ts";
import { errorResponse, startChatStream, type ChatEvent } from "../_shared/chat-sse.ts";
import {
  ConnectDecoder,
  ConnectError,
  FLAG_END_STREAM,
  connectErrorOf,
  frameConnect,
  statusOfConnect,
} from "../_shared/connect.ts";
import {
  NO_REDIRECT,
  bodyText,
  refuseDestination,
  type HostContext,
  type HostRequest,
  type HostTransport,
} from "../_shared/host-transport.ts";
import {
  blobReply,
  bidiAppend,
  buildRun,
  handoffReply,
  heartbeat,
  hex,
  readServerMessage,
  requestContextReply,
  setBlobReply,
  toolId,
} from "./wire.ts";
import { ProtoWriter } from "../_shared/protobuf.ts";

const BASE = "https://api2.cursor.sh";
const RUN_URL = `${BASE}/agent.v1.AgentService/RunSSE`;
const APPEND_URL = `${BASE}/aiserver.v1.BidiService/BidiAppend`;
/** The released CLI build whose protocol surface this mirrors; the service gates features on it. */
const CLIENT_VERSION = "cli-2026.09.02-c22c1a3";
/** Only tool calls handed to the client: the runtime runs every tool itself. */
const ALLOWED_TOOLS = "mcp_tool_call,get_mcp_tools_tool_call";
const HEARTBEAT_MS = 5000;
const MIN_LIFETIME_S = 60;

const grantOf = (json: unknown, previous: string, now: number): TokenExchange | undefined => {
  const raw = (json ?? {}) as Record<string, unknown>;
  const access = raw["accessToken"] ?? raw["access_token"];
  const refresh = raw["refreshToken"] ?? raw["refresh_token"];
  if (typeof access !== "string" || access === "" || raw["shouldLogout"] === true) return undefined;
  const exp = jwtExpiry(access);
  return {
    accessToken: access,
    refreshToken: typeof refresh === "string" && refresh !== "" ? refresh : previous,
    // The IDE renews five minutes before the token's own expiry.
    expiresInSeconds:
      exp === undefined ? 3600 : Math.max(MIN_LIFETIME_S, Math.floor((exp - 300_000 - now) / 1000)),
    raw,
  };
};

/** The person approves in the browser; the client polls for the grant under a PKCE verifier. */
export const cursorLogin: PollLogin = {
  mode: "poll",
  loginUrl: ({ uuid, challenge }) =>
    `https://cursor.com/loginDeepControl?${new URLSearchParams({
      challenge,
      uuid,
      mode: "login",
      redirectTarget: "cli",
    }).toString()}`,
  pollUrl: ({ uuid, verifier }) =>
    `${BASE}/auth/poll?${new URLSearchParams({ uuid, verifier }).toString()}`,
  refreshUrl: `${BASE}/oauth/token`,
  clientId: "KbZUR41cY7W6zRSdpSUJ7I7mLYBKOCmB",
  parseGrant: (json, now) => {
    const grant = grantOf(json, "", now);
    return grant === undefined || grant.refreshToken === "" ? undefined : grant;
  },
  parseRefresh: grantOf,
};

function headersFor(token: string, requestId: string, contentType: string): Headers {
  return new Headers({
    "content-type": contentType,
    authorization: `Bearer ${token}`,
    "x-cursor-client-type": "cli",
    "x-cursor-client-version": CLIENT_VERSION,
    "x-ghost-mode": "true",
    "connect-protocol-version": "1",
    "x-request-id": requestId,
    "x-cursor-agent-allowed-tools": ALLOWED_TOOLS,
  });
}

class Run {
  private seqno = 0;
  private chain: Promise<void> = Promise.resolve();
  failure: unknown;
  private readonly context: HostContext;
  private readonly requestId: string;
  private readonly signal: AbortSignal;

  constructor(context: HostContext, requestId: string, signal: AbortSignal) {
    this.context = context;
    this.requestId = requestId;
    this.signal = signal;
  }

  /** Appends are unary calls the service orders by sequence number; they are sent one at a time. */
  append(data: Uint8Array): void {
    const seqno = this.seqno++;
    this.chain = this.chain.then(() => this.post(seqno, data));
  }

  private async post(seqno: number, data: Uint8Array): Promise<void> {
    if (this.failure !== undefined || this.signal.aborted) return;
    try {
      const response = await this.context.fetcher(APPEND_URL, {
        ...NO_REDIRECT,
        method: "POST",
        headers: headersFor(this.context.token, this.requestId, "application/proto"),
        body: bidiAppend(this.requestId, seqno, data),
        signal: this.signal,
      });
      await response.body?.cancel();
      if (!response.ok) this.failure = new HostRejected(response.status);
    } catch (error) {
      if (!this.signal.aborted) this.failure = error;
    }
  }

  settled(): Promise<void> {
    return this.chain;
  }
}

class HostRejected extends Error {
  readonly status: number;
  constructor(status: number) {
    super(`Cursor rejected the request (status ${status})`);
    this.status = status;
  }
}

async function* pump(
  response: Response,
  run: Run,
  built: ReturnType<typeof buildRun>,
  tools: readonly unknown[],
  stop: () => void,
): AsyncGenerator<ChatEvent> {
  const decoder = new ConnectDecoder();
  const blobs = built.blobs;
  const reader = response.body?.getReader();
  if (reader === undefined) throw new Error("Cursor answered without a body");
  let expected: number | undefined;
  let handed = 0;
  const timer = setInterval(() => run.append(heartbeat()), HEARTBEAT_MS);
  timer.unref();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (run.failure !== undefined) throw run.failure;
      if (value !== undefined)
        for (const frame of decoder.decode(value)) {
          if (frame.flags & FLAG_END_STREAM) {
            const error = connectErrorOf(new TextDecoder().decode(frame.payload));
            if (error !== undefined) throw error;
            return;
          }
          for (const event of readServerMessage(frame.payload)) {
            if (event.kind === "text") yield { type: "text", text: event.text };
            else if (event.kind === "reasoning") yield { type: "reasoning", text: event.text };
            else if (event.kind === "listed") expected = event.count;
            else if (event.kind === "context")
              run.append(requestContextReply(event, built.rules, tools));
            else if (event.kind === "getBlob")
              run.append(blobReply(event.id, blobs.get(hex(event.blob))));
            else if (event.kind === "setBlob") {
              blobs.set(hex(event.blob), event.data);
              run.append(setBlobReply(event.id));
            } else if (event.kind === "call") {
              yield {
                type: "tool",
                index: handed,
                id: toolId(event.callId),
                name: event.name,
                arguments: JSON.stringify(event.args),
              };
              run.append(handoffReply(event));
              handed++;
              if (expected !== undefined && handed >= expected) return;
            } else if (event.kind === "ended") {
              yield { type: "usage", input: event.input, output: event.output };
              return;
            }
          }
        }
      if (done) {
        if (decoder.leftover > 0) throw new Error("Cursor stream ended inside a frame");
        return;
      }
    }
  } finally {
    clearInterval(timer);
    // Replies to the last frames are in flight; the service needs them before the stream is dropped.
    await run.settled();
    stop();
    await reader.cancel().catch(() => undefined);
  }
}

/** The stream, then a failure of the run's own messages: an answer to a run that never started is not one. */
async function* events(
  response: Response,
  run: Run,
  built: ReturnType<typeof buildRun>,
  tools: readonly unknown[],
  stop: () => void,
): AsyncGenerator<ChatEvent> {
  yield* pump(response, run, built, tools, stop);
  if (run.failure !== undefined) throw run.failure;
}

function classify(error: unknown): Response | undefined {
  if (error instanceof ConnectError)
    return errorResponse(statusOfConnect(error.code), error.message);
  if (error instanceof HostRejected) return errorResponse(error.status, error.message);
  return undefined;
}

export const cursorTransport: HostTransport = {
  label: "Cursor",
  accepts: (url) => url === RUN_URL,
  routeSettings: {},
  async send(request: HostRequest, context: HostContext): Promise<Response> {
    if (request.url !== RUN_URL) return refuseDestination("Cursor");
    const body = parseJsonObject(bodyText(request.body), "Cursor request body");
    const model = typeof body["model"] === "string" ? body["model"] : "";
    const requestId = randomUUID();
    const built = buildRun(body, { model, conversationId: randomUUID(), messageId: randomUUID() });
    const abort = new AbortController();
    const signal = request.signal ? AbortSignal.any([request.signal, abort.signal]) : abort.signal;
    const run = new Run(context, requestId, signal);
    try {
      const headers = headersFor(context.token, requestId, "application/connect+proto");
      headers.set("x-cursor-streaming", "true");
      const open = context.fetcher(RUN_URL, {
        ...NO_REDIRECT,
        method: "POST",
        headers,
        body: frameConnect(new ProtoWriter().string(1, requestId).finish()),
        signal,
      });
      run.append(built.message);
      const response = await open;
      if (!response.ok) {
        abort.abort();
        await response.body?.cancel().catch(() => undefined);
        return errorResponse(response.status, `Cursor error (status ${response.status})`);
      }
      const tools = Array.isArray(body["tools"]) ? body["tools"] : [];
      return await startChatStream(
        events(response, run, built, tools, () => abort.abort()),
        { model, onCancel: () => abort.abort() },
        classify,
      );
    } catch (error) {
      abort.abort();
      const rejected = classify(error);
      if (rejected === undefined) throw error;
      return rejected;
    }
  },
};

export const cursorProvider = defineChatProvider({
  id: "cursor",
  label: "Cursor",
  endpoint: RUN_URL,
  options: { service: "cursor" },
  auth: { envKeys: ["CURSOR_API_KEY"], key: "required" },
  login: "browser-poll",
  models: [
    builtInModel("composer-2.5", { name: "Composer 2.5" }),
    builtInModel("claude-sonnet-4-6", { name: "Claude Sonnet 4.6" }),
  ],
  quirks: [
    "talks Cursor's agent service: protobuf over the Connect protocol on two HTTP/1.1 calls, translated to the chat dialect",
    "signs in by approving in the browser while the client polls; a Cursor access token or API key can also be pasted",
    "tools are offered to the service as external tools and handed back: Cursor never runs them, SyPi does",
    "history is replayed as chat messages each turn; the model id is a Cursor model id, and no listing is read",
  ],
});
