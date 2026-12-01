import { isRecord, parseJsonObject } from "../../../../protocol/src/value-guards.ts";
import { randomBytes, randomUUID } from "node:crypto";
import { parseOAuthToken, type CodeLogin, type LoginEnv } from "./browser-login.ts";
import {
  NO_REDIRECT,
  bodyText,
  refuseDestination,
  type HostContext,
  type HostRequest,
  type HostTransport,
} from "./host-transport.ts";

/**
 * Google's Cloud Code Assist surface, which Gemini CLI and Antigravity share: the GenerateContent
 * body travels inside an envelope that names the Cloud project, and each stream event comes back
 * inside a `response` wrapper. The GenerateContent dialect keeps building and parsing the inner
 * documents; this module wraps the request and unwraps the stream.
 */
export interface CodeAssistProfile {
  readonly label: string;
  /** Hosts tried in order; a transient failure on one moves to the next. */
  readonly endpoints: readonly string[];
  readonly headers: Readonly<Record<string, string>>;
  /** Client identity `loadCodeAssist` and `onboardUser` are told about. */
  readonly metadata: Readonly<Record<string, string>>;
  /** Extra envelope fields (the agent surface names itself and numbers its requests). */
  readonly envelope?: (requestId: string) => Record<string, unknown>;
  /** Whether each request carries a session id the way the agent surface sends one. */
  readonly session?: boolean;
  /** Tier to onboard when the account has none and the host names no default. */
  readonly tier: string;
}

const DIALECT_URL =
  /^https:\/\/generativelanguage\.googleapis\.com\/v1beta\/models\/([^/:?]+):streamGenerateContent\?alt=sse$/u;
const REQUEST_MS = 30_000;
const ONBOARD_MS = 30_000;
const MAX_BODY = 262_144;
const PROJECT = /^[a-z][a-z0-9-]{4,60}[a-z0-9]$/u;

type Json = Record<string, unknown>;
const object = (value: unknown): Json | undefined => (isRecord(value) ? value : undefined);

class DiscoveryError extends Error {
  constructor(reason: string) {
    super(`Cloud Code Assist project discovery failed: ${reason}`);
  }
}

async function call(
  env: Pick<LoginEnv, "fetcher" | "signal">,
  profile: CodeAssistProfile,
  accessToken: string,
  path: string,
  body: Json | undefined,
  timeoutMs: number,
): Promise<Json> {
  const response = await env.fetcher(`${profile.endpoints[0]}/v1internal${path}`, {
    ...NO_REDIRECT,
    method: body === undefined ? "GET" : "POST",
    signal: AbortSignal.any([env.signal, AbortSignal.timeout(timeoutMs)]),
    headers: {
      authorization: `Bearer ${accessToken}`,
      "content-type": "application/json",
      ...profile.headers,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  const parsed = text.length > MAX_BODY ? undefined : object(safeJson(text));
  if (!response.ok || parsed === undefined) throw new DiscoveryError(`status ${response.status}`);
  return parsed;
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function projectOf(value: unknown): string | undefined {
  const id = typeof value === "string" ? value : object(value)?.["id"];
  return typeof id === "string" && PROJECT.test(id) ? id : undefined;
}

/**
 * Finds the Cloud project requests are billed to: the one the account is already onboarded with,
 * else the free tier is provisioned (a long-running operation that is polled until it finishes).
 */
async function discoverProject(
  profile: CodeAssistProfile,
  accessToken: string,
  env: LoginEnv,
  configured?: string,
): Promise<string> {
  const base = { metadata: profile.metadata };
  const loaded = await call(
    env,
    profile,
    accessToken,
    ":loadCodeAssist",
    { ...base, ...(configured === undefined ? {} : { cloudaicompanionProject: configured }) },
    REQUEST_MS,
  );
  const existing = projectOf(loaded["cloudaicompanionProject"]);
  if (object(loaded["currentTier"]) !== undefined && existing !== undefined) return existing;
  const tiers = Array.isArray(loaded["allowedTiers"]) ? loaded["allowedTiers"] : [];
  const offered = tiers.map(object).find((tier) => tier?.["isDefault"] === true);
  const tierId = typeof offered?.["id"] === "string" ? offered["id"] : profile.tier;
  const blocked = (Array.isArray(loaded["ineligibleTiers"]) ? loaded["ineligibleTiers"] : [])
    .map(object)
    .some((tier) => tier?.["tierId"] === tierId);
  if (existing === undefined && blocked && !tiers.some((tier) => object(tier)?.["id"] === tierId))
    throw new DiscoveryError("account is not eligible for the tier");
  const deadline = env.now() + ONBOARD_MS;
  let operation = await call(
    env,
    profile,
    accessToken,
    ":onboardUser",
    {
      tierId,
      ...base,
      // A free tier provisions its own managed project; a paid one bills the caller's.
      ...(tierId !== profile.tier && (configured ?? existing) !== undefined
        ? { cloudaicompanionProject: configured ?? existing }
        : {}),
    },
    REQUEST_MS,
  );
  while (operation["done"] !== true) {
    const name = operation["name"];
    if (typeof name !== "string" || !/^[\w./-]{1,256}$/u.test(name) || env.now() >= deadline)
      throw new DiscoveryError("onboarding did not finish");
    await env.sleep(1000, env.signal);
    operation = await call(env, profile, accessToken, `/${name}`, undefined, REQUEST_MS);
  }
  if (operation["error"] !== undefined && operation["error"] !== null)
    throw new DiscoveryError("onboarding was refused");
  const project = projectOf(object(operation["response"])?.["cloudaicompanionProject"]);
  if (project === undefined) throw new DiscoveryError("no project returned");
  return project;
}

/** The envelope for one request; the model comes from the dialect's own URL. */
function wrapRequest(
  profile: CodeAssistProfile,
  project: string,
  model: string,
  inner: string,
): string {
  const request = parseJsonObject(inner, "provider request body");
  if (profile.session === true)
    request["sessionId"] =
      `-${BigInt(`0x${randomBytes(8).toString("hex")}`) % 9_000_000_000_000_000_000n}`;
  return JSON.stringify({
    project,
    model: decodeURIComponent(model),
    request,
    ...profile.envelope?.(randomUUID()),
  });
}

/** Rewrites each SSE event's `{response: X}` wrapper to `X`; events without one pass unchanged. */
function unwrapStream(body: ReadableStream<Uint8Array>): ReadableStream<Uint8Array> {
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let buffer = "";
  const rewrite = (block: string): string =>
    block
      .split(/\r?\n/u)
      .map((line) => {
        if (!line.startsWith("data:")) return line;
        const parsed = object(safeJson(line.slice(5).trim()));
        const inner = object(parsed?.["response"]);
        return inner === undefined ? line : `data: ${JSON.stringify(inner)}`;
      })
      .join("\n");
  return body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        buffer += decoder.decode(chunk, { stream: true });
        let end = buffer.search(/\r?\n\r?\n/u);
        while (end >= 0) {
          const length = /^\r?\n\r?\n/u.exec(buffer.slice(end))?.[0].length ?? 2;
          controller.enqueue(encoder.encode(`${rewrite(buffer.slice(0, end))}\n\n`));
          buffer = buffer.slice(end + length);
          end = buffer.search(/\r?\n\r?\n/u);
        }
      },
      flush(controller) {
        buffer += decoder.decode();
        if (buffer.trim() !== "") controller.enqueue(encoder.encode(`${rewrite(buffer)}\n\n`));
      },
    }),
  );
}

const TRANSIENT = new Set([408, 429, 500, 502, 503, 504]);

/** Host transport for a Cloud Code Assist profile; the account's id is its Cloud project. */
export function codeAssistTransport(profile: CodeAssistProfile): HostTransport {
  return {
    label: profile.label,
    accepts: (url) => DIALECT_URL.test(url),
    routeSettings: {},
    async send(request: HostRequest, context: HostContext): Promise<Response> {
      const model = DIALECT_URL.exec(request.url)?.[1];
      if (model === undefined) return refuseDestination(profile.label);
      const project = context.binding.accountId;
      const body = wrapRequest(profile, project, model, bodyText(request.body));
      const headers = new Headers(request.headers);
      headers.delete("x-goog-api-key");
      headers.set("authorization", `Bearer ${context.token}`);
      headers.set("content-type", "application/json");
      for (const [name, value] of Object.entries(profile.headers)) headers.set(name, value);
      const last = profile.endpoints.length - 1;
      for (let index = 0; ; index++) {
        const response = await context.fetcher(
          `${profile.endpoints[index]}/v1internal:streamGenerateContent?alt=sse`,
          {
            ...NO_REDIRECT,
            method: "POST",
            headers,
            body,
            signal: request.signal ?? null,
          },
        );
        if (response.ok || !TRANSIENT.has(response.status) || index >= last) {
          if (!response.ok || response.body === null) return response;
          return new Response(unwrapStream(response.body), {
            status: response.status,
            headers: response.headers,
          });
        }
        await response.body?.cancel();
      }
    },
  };
}

/** Google installed-app sign-in; the account's id becomes the Cloud project discovery finds. */
export function googleCodeLogin(input: {
  readonly clientId: string;
  readonly clientSecret: string;
  readonly redirect: string;
  readonly scopes: readonly string[];
  readonly profile: CodeAssistProfile;
}): CodeLogin {
  return {
    mode: "code",
    authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth",
    tokenUrl: "https://oauth2.googleapis.com/token",
    clientId: input.clientId,
    clientSecret: input.clientSecret,
    redirect: input.redirect,
    listen: true,
    scopes: input.scopes,
    pkce: true,
    state: "random",
    authorizeParams: { access_type: "offline", prompt: "consent" },
    tokenBody: "form",
    parseToken: parseOAuthToken,
    refreshes: true,
    async complete(token, env) {
      const project = await discoverProject(
        input.profile,
        token.accessToken,
        env,
        process.env["GOOGLE_CLOUD_PROJECT"],
      );
      return {
        accountId: project,
        secret: {
          type: "oauth",
          accessToken: token.accessToken,
          refreshToken: token.refreshToken,
          expiresAt: env.now() + token.expiresInSeconds * 1000,
        },
      };
    },
  };
}
