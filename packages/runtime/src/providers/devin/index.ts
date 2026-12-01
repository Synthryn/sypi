import { parseJsonObject } from "../../../../protocol/src/value-guards.ts";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { gzip } from "node:zlib";
import type { CodeLogin } from "../_shared/browser-login.ts";
import { builtInModel, defineChatProvider } from "../_shared/chat-provider.ts";
import { errorResponse, startChatStream, type ChatEvent } from "../_shared/chat-sse.ts";
import {
  ConnectDecoder,
  ConnectError,
  FLAG_COMPRESSED,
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
  chatEventsOf,
  chatMessageRequest,
  newStreamState,
  parseUserJwt,
  userJwtRequest,
} from "./wire.ts";

const BASE = "https://server.codeium.com";
const CHAT_PATH = "/exa.api_server_pb.ApiServerService/GetChatMessage";
const AUTH_PATH = "/exa.auth_pb.AuthService/GetUserJwt";
const CHAT_URL = `${BASE}${CHAT_PATH}`;
const COMPRESS_FROM = 64 * 1024;
const gzipAsync = promisify(gzip);

/** Browser sign-in on a loopback port; the grant is a session token that does not expire on a clock. */
export const devinLogin: CodeLogin = {
  mode: "code",
  authorizeUrl: "https://app.devin.ai/auth/cli/continue",
  tokenUrl: "https://api.devin.ai/auth/cli/token",
  redirect: "http://127.0.0.1:59653/callback",
  listen: true,
  scopes: [],
  pkce: true,
  state: "random",
  authorizeParams: { prompt: "select_account" },
  tokenBody: "json",
  tokenFields: ({ code, verifier }) => ({ code, code_verifier: verifier }),
  parseToken(json) {
    const token = (json as { token?: unknown } | null)?.token;
    return typeof token === "string" && token !== ""
      ? { accessToken: token, refreshToken: token, expiresInSeconds: 31_536_000, raw: {} }
      : undefined;
  },
  refreshes: false,
  async complete(token) {
    return { secret: { type: "api-key", apiKey: token.accessToken } };
  },
};

async function userJwt(
  context: HostContext,
  signal: AbortSignal | null | undefined,
): Promise<{ jwt: string; base: string }> {
  const response = await context.fetcher(`${BASE}${AUTH_PATH}`, {
    ...NO_REDIRECT,
    method: "POST",
    headers: {
      "content-type": "application/proto",
      "connect-protocol-version": "1",
      accept: "*/*",
    },
    body: userJwtRequest(context.token),
    signal: signal ?? null,
  });
  if (!response.ok) throw new HostRejected(response.status);
  const parsed = parseUserJwt(new Uint8Array(await response.arrayBuffer()));
  if (parsed === undefined) throw new Error("Devin auth answered without a user token");
  context.protect(parsed.jwt);
  return {
    jwt: parsed.jwt,
    base: parsed.server === "" ? BASE : parsed.server.replace(/\/+$/u, ""),
  };
}

class HostRejected extends Error {
  readonly status: number;
  constructor(status: number) {
    super(`Devin rejected the request (status ${status})`);
    this.status = status;
  }
}

async function* events(response: Response): AsyncGenerator<ChatEvent> {
  const decoder = new ConnectDecoder();
  const state = newStreamState();
  const reader = response.body?.getReader();
  if (reader === undefined) throw new Error("Devin answered without a body");
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (value !== undefined)
        for (const frame of decoder.decode(value)) {
          if (frame.flags & FLAG_END_STREAM) {
            const error = connectErrorOf(new TextDecoder().decode(frame.payload));
            if (error !== undefined) throw error;
            continue;
          }
          yield* chatEventsOf(frame.payload, state);
        }
      if (done) break;
    }
    if (decoder.leftover > 0) throw new Error("Devin stream ended inside a frame");
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

function classify(error: unknown): Response | undefined {
  if (error instanceof ConnectError)
    return errorResponse(statusOfConnect(error.code), error.message);
  if (error instanceof HostRejected) return errorResponse(error.status, error.message);
  return undefined;
}

export const devinTransport: HostTransport = {
  label: "Devin",
  accepts: (url) => url === CHAT_URL,
  routeSettings: {},
  async send(request: HostRequest, context: HostContext): Promise<Response> {
    if (request.url !== CHAT_URL) return refuseDestination("Devin");
    const body = parseJsonObject(bodyText(request.body), "Devin request body");
    try {
      const auth = await userJwt(context, request.signal);
      const message = chatMessageRequest(body, {
        token: context.token,
        userJwt: auth.jwt,
        cascadeId: randomUUID(),
        executionId: randomUUID(),
      });
      const compress = message.length >= COMPRESS_FROM;
      const response = await context.fetcher(`${auth.base}${CHAT_PATH}`, {
        ...NO_REDIRECT,
        method: "POST",
        headers: {
          "content-type": "application/connect+proto",
          "connect-protocol-version": "1",
          "accept-encoding": "identity",
          "connect-accept-encoding": "gzip",
          ...(compress ? { "connect-content-encoding": "gzip" } : {}),
        },
        body: frameConnect(
          compress ? await gzipAsync(message) : message,
          compress ? FLAG_COMPRESSED : 0,
        ),
        signal: request.signal ?? null,
      });
      if (!response.ok) {
        await response.body?.cancel();
        return errorResponse(response.status, `Devin error (status ${response.status})`);
      }
      return await startChatStream(
        events(response),
        { model: typeof body["model"] === "string" ? body["model"] : "" },
        classify,
      );
    } catch (error) {
      const rejected = classify(error);
      if (rejected === undefined) throw error;
      return rejected;
    }
  },
};

export const devinProvider = defineChatProvider({
  id: "devin",
  label: "Devin",
  endpoint: CHAT_URL,
  options: { service: "devin" },
  auth: { envKeys: ["DEVIN_API_KEY"], key: "required" },
  login: "browser-code",
  models: [
    builtInModel("claude-sonnet-4-6", { name: "Claude Sonnet 4.6" }),
    builtInModel("gpt-5.5", { name: "GPT-5.5" }),
  ],
  quirks: [
    "talks Cascade, the Devin and Windsurf chat service: protobuf over the Connect protocol, translated to the chat dialect",
    "signs in with the browser (loopback port 59653); every request first exchanges the session token for a user JWT",
    "the model id is a Cascade model uid; no listing is read, so type the uid your plan offers",
    "history is sent whole each turn under a fresh conversation id",
  ],
});
