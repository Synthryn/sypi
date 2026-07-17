/**
 * jardopi-anthropic-billing — jardopi-owned Claude Pro/Max OAuth
 * (PLAN ext #2, B2, L6; T-039).
 *
 * Pi's native Claude login proved unreliable, so this extension owns the full
 * Anthropic OAuth flow end to end: browser/paste login (auth.ts), a 0600
 * token store in jardopi state (store.ts, L3), token refresh, and a
 * registered anthropic provider whose streamSimple handler drives the
 * official @anthropic-ai/sdk client with the exact Claude Code identity on
 * OAuth requests (stream.ts/prompt.ts/convert.ts) — deliberately replacing
 * Pi's native anthropic OAuth + streaming path. Every wire detail presents as
 * Anthropic's first-party client (client id, UA, betas, x-app, identity
 * system block, tool-name shims); `jardopi` never appears in a request (L6).
 * Tokens are never logged.
 */
import {
  AuthStorage,
  ModelRegistry,
  type ExtensionAPI,
  type ProviderConfig,
} from "@earendil-works/pi-coding-agent";
import { loginAnthropic, refreshAnthropicToken } from "./auth.ts";
import type { AnthropicCredentials } from "./store.ts";
import { buildAnthropicOAuthStream, defaultStreamDeps, type StreamDeps } from "./stream.ts";

export const ANTHROPIC_BASE_URL = "https://api.anthropic.com";

type ProviderModels = NonNullable<ProviderConfig["models"]>;

/** Current Claude subscription models, added when Pi's registry lacks them. */
const DEFAULT_MODELS: ProviderModels = [
  {
    id: "claude-opus-4-8",
    name: "Claude Opus 4.8",
    api: "anthropic-messages",
    reasoning: true,
    thinkingLevelMap: { xhigh: "xhigh" },
    input: ["text", "image"],
    cost: { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
    contextWindow: 1_000_000,
    maxTokens: 128_000,
  },
  {
    id: "claude-fable-5",
    name: "Claude Fable 5",
    api: "anthropic-messages",
    reasoning: true,
    thinkingLevelMap: { xhigh: "xhigh" },
    input: ["text", "image"],
    cost: { input: 10, output: 50, cacheRead: 1, cacheWrite: 12.5 },
    contextWindow: 1_000_000,
    maxTokens: 128_000,
  },
];

/** Pi's built-in anthropic models plus the DEFAULT_MODELS it doesn't know yet. */
export function collectAnthropicModels(): ProviderModels {
  let models: ProviderModels = [];
  // This runs at extension LOAD (buildProviderConfig is eager), so a Pi host
  // that predates the AuthStorage/ModelRegistry exports must degrade to the
  // pinned DEFAULT_MODELS instead of failing the whole extension ("Cannot read
  // properties of undefined (reading 'inMemory')"). Registry-known extras are
  // simply absent on such hosts; billing itself still works.
  try {
    const registry = ModelRegistry.create(AuthStorage.inMemory());
    models = registry
      .getAll()
      .filter((model) => model.provider === "anthropic")
      // Spread the full registry model so every field (thinkingLevelMap,
      // headers, compat, …) propagates instead of being hand-picked.
      .map((model) => ({ ...model, api: model.api ?? "anthropic-messages" }));
  } catch {
    models = []; // old host — DEFAULT_MODELS below carry the provider
  }
  for (const fallback of DEFAULT_MODELS) {
    if (!models.some((model) => model.id === fallback.id)) models.push(fallback);
  }
  return models;
}

/** Full provider config; the stream/auth transports stay injectable for tests. */
export function buildProviderConfig(deps: StreamDeps): ProviderConfig {
  const oauth = {
    name: "Claude Pro/Max (jardopi)",
    usesCallbackServer: true,
    login: (callbacks: Parameters<NonNullable<ProviderConfig["oauth"]>["login"]>[0]) =>
      loginAnthropic(callbacks),
    refreshToken: (credentials: AnthropicCredentials) => refreshAnthropicToken(credentials),
    getApiKey: (credentials: AnthropicCredentials) => credentials.access,
  };
  return {
    baseUrl: ANTHROPIC_BASE_URL,
    api: "anthropic-messages",
    models: collectAnthropicModels(),
    // Double-cast: our credential shape is structurally compatible with Pi's
    // OAuthCredentials, and `usesCallbackServer` (honored by the registry,
    // which spreads this object) is missing from ProviderConfig's oauth type.
    oauth: oauth as unknown as NonNullable<ProviderConfig["oauth"]>,
    streamSimple: buildAnthropicOAuthStream(deps),
  };
}

export default function (pi: ExtensionAPI): void {
  // Registering under "anthropic" deliberately replaces Pi's native Claude
  // OAuth provider and anthropic-messages stream handler with jardopi's own.
  pi.registerProvider("anthropic", buildProviderConfig(defaultStreamDeps()));
}
