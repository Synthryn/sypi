import { isRecord, parseJsonObject } from "../../../../protocol/src/value-guards.ts";
import { createHash } from "node:crypto";
import { parseOAuthToken, type CodeLogin } from "../_shared/browser-login.ts";
import { builtInModel } from "../_shared/chat-provider.ts";
import {
  NO_REDIRECT,
  bodyText,
  refuseDestination,
  type HostContext,
  type HostRequest,
  type HostTransport,
} from "../_shared/host-transport.ts";
import { defineNativeProvider } from "../_shared/native-provider.ts";

const GITLAB = "https://gitlab.com";
const GATEWAY = "https://cloud.gitlab.com";
const DIRECT_ACCESS_MS = 25 * 60_000;

/** Duo's public aliases name a deployment; the upstream id is what the proxy's model host takes. */
const ALIASES: Readonly<Record<string, string>> = {
  "duo-chat-opus-4-6": "claude-opus-4-6",
  "duo-chat-sonnet-4-6": "claude-sonnet-4-6",
  "duo-chat-sonnet-4-5": "claude-sonnet-4-5-20250929",
  "duo-chat-haiku-4-5": "claude-haiku-4-5-20251001",
  "duo-chat-gpt-5-2": "gpt-5.2-2025-12-11",
  "duo-chat-gpt-5-mini": "gpt-5-mini-2025-08-07",
  "duo-chat-gpt-5-codex": "gpt-5-codex",
};

/** Browser sign-in with GitLab's PKCE client; a personal access token works through the key route. */
export const gitlabDuoLogin: CodeLogin = {
  mode: "code",
  authorizeUrl: `${GITLAB}/oauth/authorize`,
  tokenUrl: `${GITLAB}/oauth/token`,
  clientId: "da4edff2e6ebd2bc3208611e2768bc1c1dd7be791dc5ff26ca34ca9ee44f7d4b",
  redirect: "http://localhost:8080/callback",
  listen: true,
  scopes: ["api"],
  pkce: true,
  state: "random",
  tokenBody: "form",
  parseToken: parseOAuthToken,
  refreshes: true,
};

interface DirectAccess {
  readonly token: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly expiresAt: number;
}
const directAccess = new Map<string, DirectAccess>();
const cacheKey = (token: string) => createHash("sha256").update(token).digest("hex");

/** The short-lived gateway token (and the headers it travels with) GitLab hands out per account. */
async function accessFor(context: HostContext, fresh: boolean): Promise<DirectAccess> {
  const key = cacheKey(context.token);
  const cached = directAccess.get(key);
  if (!fresh && cached !== undefined && cached.expiresAt > context.now()) return cached;
  const response = await context.fetcher(`${GITLAB}/api/v4/ai/third_party_agents/direct_access`, {
    ...NO_REDIRECT,
    method: "POST",
    headers: {
      authorization: `Bearer ${context.token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ feature_flags: { DuoAgentPlatformNext: true } }),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(
      response.status === 403
        ? "GitLab Duo access denied: Duo must be enabled for this account"
        : `GitLab Duo direct access failed (status ${response.status})`,
    );
  }
  const payload: unknown = await response.json();
  const token = isRecord(payload) ? payload["token"] : undefined;
  const given = isRecord(payload) ? payload["headers"] : undefined;
  const headers: Record<string, string> = {};
  if (typeof token !== "string" || token === "" || !isRecord(given))
    throw new Error("GitLab Duo direct access answered without a token and headers");
  for (const [name, value] of Object.entries(given)) {
    if (typeof value !== "string")
      throw new Error("GitLab Duo direct access answered without a token and headers");
    headers[name] = value;
  }
  const access = {
    token,
    headers,
    expiresAt: context.now() + DIRECT_ACCESS_MS,
  };
  directAccess.set(key, access);
  return access;
}

/** Forgets cached gateway tokens; a test seam. */
export function clearDirectAccess(): void {
  directAccess.clear();
}

function proxy(label: string, from: string, to: string): HostTransport {
  return {
    label,
    accepts: (url) => url === from,
    routeSettings: {},
    async send(request: HostRequest, context: HostContext): Promise<Response> {
      if (request.url !== from) return refuseDestination(label);
      const parsed = parseJsonObject(bodyText(request.body), "GitLab Duo request body");
      const model = parsed["model"];
      const alias = typeof model === "string" ? ALIASES[model] : undefined;
      const body = JSON.stringify(alias === undefined ? parsed : { ...parsed, model: alias });
      for (const fresh of [false, true]) {
        const access = await accessFor(context, fresh);
        context.protect(access.token);
        const headers = new Headers(request.headers);
        headers.delete("x-api-key");
        for (const [name, value] of Object.entries(access.headers)) headers.set(name, value);
        headers.set("authorization", `Bearer ${access.token}`);
        const response = await context.fetcher(to, {
          ...NO_REDIRECT,
          method: request.method,
          headers,
          body,
          signal: request.signal ?? null,
        });
        // An expired gateway token answers 401: exchange once more, then report what the host says.
        if (response.status !== 401 || fresh) return response;
        await response.body?.cancel();
      }
      throw new Error("unreachable");
    },
  };
}

const claude = (id: string, name: string) => builtInModel(id, { name, vision: true });

export const gitlabDuoTransport = proxy(
  "GitLab Duo",
  "https://api.anthropic.com/v1/messages",
  `${GATEWAY}/ai/v1/proxy/anthropic/v1/messages`,
);
export const gitlabDuoOpenAiTransport = proxy(
  "GitLab Duo (OpenAI models)",
  "https://api.openai.com/v1/responses",
  `${GATEWAY}/ai/v1/proxy/openai/v1/responses`,
);

const QUIRKS = [
  "signs in with GitLab in the browser (loopback port 8080), or takes a personal access token with the api scope",
  "each request first exchanges the GitLab token for a short-lived gateway token, cached for 25 minutes",
  "Duo model aliases (duo-chat-*) are mapped to the upstream model id before sending",
  "gitlab.com only; self-managed instances are not supported",
];

/** GitLab Duo's Claude models, through its Anthropic-compatible gateway route. */
export const gitlabDuoProvider = defineNativeProvider({
  id: "gitlab-duo",
  label: "GitLab Duo (Claude)",
  wire: "messages",
  endpoint: `${GATEWAY}/ai/v1/proxy/anthropic/v1/messages`,
  auth: { envKeys: ["GITLAB_TOKEN"], key: "required" },
  login: "browser-code",
  models: [
    claude("duo-chat-sonnet-4-5", "Duo Chat Sonnet 4.5"),
    claude("duo-chat-sonnet-4-6", "Duo Chat Sonnet 4.6"),
    claude("duo-chat-opus-4-6", "Duo Chat Opus 4.6"),
    claude("duo-chat-haiku-4-5", "Duo Chat Haiku 4.5"),
  ],
  quirks: QUIRKS,
});

/** GitLab Duo's OpenAI models, through its Responses-compatible gateway route. */
export const gitlabDuoOpenAiProvider = defineNativeProvider({
  id: "gitlab-duo-openai",
  label: "GitLab Duo (OpenAI)",
  wire: "responses",
  endpoint: `${GATEWAY}/ai/v1/proxy/openai/v1/responses`,
  auth: { envKeys: ["GITLAB_TOKEN"], key: "required" },
  login: "browser-code",
  models: [
    builtInModel("duo-chat-gpt-5-2", { name: "Duo Chat GPT-5.2" }),
    builtInModel("duo-chat-gpt-5-mini", { name: "Duo Chat GPT-5 mini" }),
    builtInModel("duo-chat-gpt-5-codex", { name: "Duo Chat GPT-5 Codex" }),
  ],
  quirks: QUIRKS,
});
