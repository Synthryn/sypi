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
// Namespace import: the registry-construction surface differs across Pi hosts
// (≤0.80.6 exports AuthStorage + ModelRegistry.create; ≥0.80.10 dropped the
// AuthStorage root export and made ModelRegistry wrap a ModelRuntime). A named
// import of a symbol a host doesn't export arrives as `undefined` under jiti —
// the "Cannot read properties of undefined (reading 'inMemory')" load crash —
// so everything version-dependent is feature-detected off the namespace.
import * as piHost from "@earendil-works/pi-coding-agent";
import type { ExtensionAPI, ProviderConfig } from "@earendil-works/pi-coding-agent";
import { activeProfile, cacheAttributionEnabled, readProfile } from "../../core/index.ts";
import { loginAnthropic, refreshAnthropicToken } from "./auth.ts";
import {
  CacheAttributionTracker,
  CAUSE_LABEL,
  formatAttributionLine,
  type AttributionSample,
  type CacheAttributionEntry,
} from "./cache-attribution.ts";
import { anthropicConfigBlock, resolveRewriteMode } from "./prompt.ts";
import type { AnthropicCredentials } from "./store.ts";
import { buildAnthropicOAuthStream, defaultStreamDeps, type StreamDeps } from "./stream.ts";

/** Session-entry type carrying one turn's cache-break attribution (T-188). */
export const CACHE_ATTRIBUTION_ENTRY = "jardopi.billing.cache-attribution";

/** Narrow an entry's data to the attribution shape (renderer is fed `unknown`). */
function isCacheAttributionEntry(value: unknown): value is CacheAttributionEntry {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record["label"] === "string" &&
    typeof record["savedUsd"] === "number" &&
    typeof record["lostUsd"] === "number"
  );
}

/**
 * Build the cache-break attribution sink (T-188). Profile-gated (off unless the
 * active profile sets `cacheAttribution: true`); on each completed anthropic
 * request it diffs the fingerprint against the previous turn, values the miss
 * from REAL usage, and records a display-only session entry. `tracker` holds
 * the previous-turn fingerprint in memory only (L3).
 */
export function createAttributionSink(
  pi: ExtensionAPI,
  tracker: CacheAttributionTracker,
): (sample: AttributionSample) => void {
  return (sample) => {
    if (!cacheAttributionEnabled(readProfile(activeProfile()))) return;
    const result = tracker.attribute(sample.model, sample);
    const data: CacheAttributionEntry = {
      cause: result.cause,
      label: CAUSE_LABEL[result.cause],
      savedUsd: result.dollars.savedUsd,
      lostUsd: result.dollars.lostUsd,
      model: sample.model,
      cacheReadTokens: sample.usage.cacheReadTokens,
      cacheWriteTokens: sample.usage.cacheWriteTokens,
    };
    pi.appendEntry<CacheAttributionEntry>(CACHE_ATTRIBUTION_ENTRY, data);
  };
}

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

/** A registry catalog entry: a provider model plus the registry's `provider` tag. */
type RegistryModel = ProviderModels[number] & { provider?: string };

/** The registry surface both host generations satisfy (structural, cross-version). */
type RegistryLike = {
  getAll(): RegistryModel[];
  refresh?: () => Promise<void>;
};

/**
 * Build a FRESH registry over Pi's builtin model catalog — fresh so it reads
 * the host's stock anthropic models, not the provider this extension itself
 * registers (reading `ctx.modelRegistry` after registration would be circular).
 * Feature-detected per host generation; `undefined` when neither API exists.
 */
async function builtinRegistry(): Promise<RegistryLike | undefined> {
  // Cross-version host access: symbols exist on one generation or the other,
  // so each is looked up and narrowed rather than imported (see header note).
  const host = piHost as unknown as Record<string, unknown>;
  const registryCtor = host["ModelRegistry"];
  // ≥0.80.10: ModelRegistry wraps an async-constructed ModelRuntime.
  const runtimeCtor = host["ModelRuntime"] as
    | { create?: (options?: object) => Promise<unknown> }
    | undefined;
  if (typeof runtimeCtor?.create === "function" && typeof registryCtor === "function") {
    const runtime = await runtimeCtor.create();
    const registry = new (registryCtor as new (runtime: unknown) => RegistryLike)(runtime);
    // The facade may lazy-load models.json; refresh before synchronous reads.
    await registry.refresh?.();
    return registry;
  }
  // ≤0.80.6: static ModelRegistry.create(AuthStorage.inMemory()).
  const authCtor = host["AuthStorage"] as { inMemory?: () => unknown } | undefined;
  const staticCreate = (registryCtor as { create?: (auth: unknown) => RegistryLike } | undefined)
    ?.create;
  if (typeof authCtor?.inMemory === "function" && typeof staticCreate === "function") {
    return staticCreate(authCtor.inMemory());
  }
  return undefined;
}

/**
 * Pi's built-in anthropic catalog plus the DEFAULT_MODELS it doesn't know yet.
 * The HOST registry is the source of truth (never a pinned list); DEFAULT_MODELS
 * only add models newer than the host's catalog. Async because ≥0.80.10 builds
 * its runtime asynchronously.
 */
export async function collectAnthropicModels(): Promise<ProviderModels> {
  let models: ProviderModels = [];
  try {
    const registry = await builtinRegistry();
    models = (registry?.getAll() ?? [])
      .filter((model) => model.provider === "anthropic")
      // Spread the full registry model so every field (thinkingLevelMap,
      // headers, compat, …) propagates instead of being hand-picked.
      .map((model) => ({ ...model, api: model.api ?? "anthropic-messages" }));
  } catch {
    models = []; // unreadable catalog — the additions below still register
  }
  for (const fallback of DEFAULT_MODELS) {
    if (!models.some((model) => model.id === fallback.id)) models.push(fallback);
  }
  return models;
}

/** Full provider config; the stream/auth transports stay injectable for tests. */
export function buildProviderConfig(
  deps: StreamDeps,
  models: ProviderModels = DEFAULT_MODELS,
): ProviderConfig {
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
    models,
    // Double-cast: our credential shape is structurally compatible with Pi's
    // OAuthCredentials, and `usesCallbackServer` (honored by the registry,
    // which spreads this object) is missing from ProviderConfig's oauth type.
    oauth: oauth as unknown as NonNullable<ProviderConfig["oauth"]>,
    streamSimple: buildAnthropicOAuthStream(deps),
  };
}

export default function (pi: ExtensionAPI): void {
  const deps = defaultStreamDeps();

  // Cache-break attribution (T-188): off unless the active profile opts in.
  // The tracker keeps the previous turn's fingerprint in memory only (L3); the
  // sink diffs, values the miss from REAL usage, and records a session entry
  // the renderer below paints. Fingerprint state never touches disk.
  const tracker = new CacheAttributionTracker();
  deps.onAttribution = createAttributionSink(pi, tracker);

  // Display-only entry: a custom entry is ignored by buildSessionContext, so
  // the attribution line never re-enters the model's context on later turns.
  pi.registerEntryRenderer<unknown>(CACHE_ATTRIBUTION_ENTRY, (entry, _options, _theme) => {
    if (!isCacheAttributionEntry(entry.data)) return undefined;
    const line = formatAttributionLine(entry.data);
    return {
      render: (): string[] => [line],
      invalidate: (): void => {},
    };
  });

  // Rewrite-mode config warning (T-271): the request path (stream.ts) resolves
  // `profile.anthropic.rewriteMode` (env-overridable) but has no UI to warn on a
  // mistyped value. This hook re-resolves per turn purely to surface that warning
  // via ctx.ui.notify — deduped once per session by readExtConfig / the env guard.
  pi.on("context", (_event, ctx) => {
    resolveRewriteMode({
      block: anthropicConfigBlock(),
      env: process.env,
      onBadKey: (message) => ctx.ui.notify(message, "warning"),
    });
  });

  // Registering under "anthropic" deliberately replaces Pi's native Claude
  // OAuth provider and anthropic-messages stream handler with jardopi's own.
  // Two-phase: register instantly (DEFAULT_MODELS keep the provider usable),
  // then re-register with the host's full catalog once the async read lands —
  // re-registration replaces the config in place on every host generation.
  pi.registerProvider("anthropic", buildProviderConfig(deps));
  void collectAnthropicModels()
    .then((models) => {
      pi.registerProvider("anthropic", buildProviderConfig(deps, models));
    })
    .catch(() => {
      // Catalog unreadable — the phase-1 registration stays in effect.
    });
}
