/**
 * sypi-anthropic-billing: sypi-owned Claude Pro/Max OAuth.
 *
 * This extension owns the full Anthropic OAuth flow (browser/paste login, a
 * 0600 token store in sypi state, refresh) and registers an anthropic
 * provider whose streamSimple handler drives the official @anthropic-ai/sdk
 * client. Every wire detail presents as Anthropic's first-party client
 * (client id, UA, betas, x-app, identity system block, tool-name shims);
 * `sypi` never appears in a request. Tokens are never logged.
 */
import { ModelRegistry, ModelRuntime } from "@synthryn/sypi-coding-agent";
import type {
  BuildSystemPromptOptions,
  ExtensionAPI,
  ExtensionContext,
  ProviderConfig,
} from "@synthryn/sypi-coding-agent";
import {
  findCcCredentials,
  hasAnthropicAuth,
  readAuthForSeed,
  writeSeededAuth,
} from "../../core/cc-seed.ts";
import { activeProfile, cacheAttributionEnabled, readProfile } from "../../core/profile.ts";
import {
  buildProviderOAuth,
  installProviderAuth,
  type GrantContext,
  type ProviderAuthSpec,
  type ProviderAuthTransport,
  type ProviderCredentials,
  type ProviderLoginCallbacks,
  type ProviderOAuth,
  type RefreshContext,
} from "../../core/provider-auth.ts";
import {
  CLIENT_ID,
  loginAnthropic,
  refreshAnthropicToken,
  TOKEN_URL,
  type CallbackServer,
  type LoginCallbacks,
} from "./auth.ts";
import {
  CacheAttributionTracker,
  CAUSE_LABEL,
  formatAttributionLine,
  type AttributionSample,
  type CacheAttributionEntry,
} from "./cache-attribution.ts";
import {
  anthropicConfigBlock,
  resolveRewriteMode,
  setIdentityRunState,
  type IdentityRunState,
} from "./prompt.ts";
import type { AnthropicCredentials } from "./store.ts";
import { buildAnthropicOAuthStream, defaultStreamDeps, type StreamDeps } from "./stream.ts";

/**
 * Map this host's run onto the state the first-party identity selector reads.
 *
 * `hasUI` is the host's own answer to "can this turn reach a human", which is
 * what the first-party notion of a non-interactive session encodes, so it is
 * the discriminator rather than `mode === "tui"`. That is exact for `tui`
 * (interactive) and for `print`/`json` (neither can prompt anyone). It is a
 * judgement call for `rpc`, which is driven programmatically like an SDK run
 * yet keeps a human reachable through dialogs; `hasUI` puts it on the
 * interactive side, and a reachable human is the stronger signal.
 *
 * The appended-prompt half is exact: the host's `appendSystemPrompt` appends
 * to the assembled prompt where `customPrompt` replaces it, the same split the
 * first-party flag reports.
 */
export function readIdentityRunState(
  options: BuildSystemPromptOptions,
  ctx: Pick<ExtensionContext, "hasUI">,
): IdentityRunState {
  return {
    nonInteractive: ctx.hasUI !== true,
    hasAppendSystemPrompt: (options.appendSystemPrompt ?? "").trim() !== "",
  };
}

/** Session-entry type carrying one turn's cache-break attribution. */
export const CACHE_ATTRIBUTION_ENTRY = "sypi.billing.cache-attribution";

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

/** Cache-break attribution sink; `tracker` holds the previous-turn fingerprint in memory only. */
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

/**
 * Offer to seed the host's anthropic auth entry from local Claude Code
 * credentials (core/cc-seed owns lookup, parsing and the 0600 write). Pure
 * convenience: never runs without a UI, never overwrites an existing entry,
 * and every failure is a silent no-op.
 */
async function seedFromClaudeCode(pi: ExtensionAPI, ctx: ExtensionContext): Promise<void> {
  if (!ctx.hasUI) return; // never probe credentials for a headless run
  const auth = readAuthForSeed();
  if (auth === undefined || hasAnthropicAuth(auth)) return;
  let creds: Awaited<ReturnType<typeof findCcCredentials>>;
  try {
    creds = await findCcCredentials(pi.exec);
  } catch {
    return;
  }
  if (creds === undefined) return;
  const confirmed = await ctx.ui.confirm(
    "Seed Pi auth?",
    "Claude Code credentials were found on this machine. Copy them into Pi's auth.json so /login can be skipped?",
  );
  if (!confirmed) return;
  try {
    if (await writeSeededAuth(creds)) {
      ctx.ui.notify("anthropic auth seeded from Claude Code", "info");
    }
  } catch {
    // Seeding is a convenience; an unavailable auth store must not block startup.
  }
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

/**
 * Fresh registry so it reads the host's stock models, not the provider this
 * extension itself registers (reading `ctx.modelRegistry` post-registration
 * would be circular).
 */
async function builtinRegistry(): Promise<{ getAll(): RegistryModel[] }> {
  const registry = new ModelRegistry(await ModelRuntime.create());
  // The facade lazy-loads models.json; refresh before synchronous reads.
  await registry.refresh();
  return registry;
}

/**
 * Pi's built-in anthropic catalog plus the DEFAULT_MODELS it doesn't know yet.
 * The HOST registry is the source of truth, never a pinned list.
 */
export async function collectAnthropicModels(): Promise<ProviderModels> {
  let models: ProviderModels = [];
  try {
    const registry = await builtinRegistry();
    models = registry
      .getAll()
      .filter((model) => model.provider === "anthropic")
      // Spread the full registry model so every field (thinkingLevelMap,
      // headers, compat, …) propagates instead of being hand-picked.
      .map((model) => ({ ...model, api: model.api ?? "anthropic-messages" }));
  } catch {
    models = []; // unreadable catalog; the additions below still register
  }
  for (const fallback of DEFAULT_MODELS) {
    if (!models.some((model) => model.id === fallback.id)) models.push(fallback);
  }
  return models;
}

/**
 * The seams the compiled grant context does not carry: the loopback capture
 * and sypi-owned 0600 token store. Production uses `auth.ts` defaults; suites
 * inject.
 */
export interface AnthropicAuthSeams {
  openCallbackServer?: (state: string) => Promise<CallbackServer>;
  persist?: (credentials: AnthropicCredentials) => void;
}

export interface AnthropicOAuthDeps extends ProviderAuthTransport, AnthropicAuthSeams {}

/**
 * Widen the compiled callbacks to the shape `loginAnthropic` needs: the host
 * always supplies `onPrompt`, so a missing one only means the caller has no
 * input surface and the paste fallback cannot finish.
 */
function asLoginCallbacks(callbacks: ProviderLoginCallbacks): LoginCallbacks {
  return {
    onAuth: callbacks.onAuth,
    onPrompt: async (prompt) => {
      const answer = await callbacks.onPrompt?.(prompt);
      if (typeof answer !== "string") {
        throw new Error("anthropic login needs an input surface to paste the callback into");
      }
      return answer;
    },
    ...(callbacks.onManualCodeInput !== undefined
      ? { onManualCodeInput: callbacks.onManualCodeInput }
      : {}),
    ...(callbacks.signal !== undefined ? { signal: callbacks.signal } : {}),
  };
}

function seamTransport(seams: AnthropicAuthSeams): AnthropicAuthSeams {
  return {
    ...(seams.openCallbackServer !== undefined
      ? { openCallbackServer: seams.openCallbackServer }
      : {}),
    ...(seams.persist !== undefined ? { persist: seams.persist } : {}),
  };
}

function anthropicLogin(
  seams: AnthropicAuthSeams,
): (ctx: GrantContext) => Promise<ProviderCredentials> {
  return (ctx) =>
    loginAnthropic(asLoginCallbacks(ctx.callbacks), {
      fetchImpl: ctx.fetchImpl,
      now: ctx.now,
      random: ctx.random,
      sleep: ctx.sleep,
      ...seamTransport(seams),
    });
}

function anthropicRefresh(
  seams: AnthropicAuthSeams,
): (input: RefreshContext) => Promise<ProviderCredentials> {
  return (input) => {
    const { credentials } = input;
    // Unreachable through the host, which only refreshes stored logins (and a
    // login always yields a refresh token) - but the hook runs before the
    // compiler's own guard, so it owns this check.
    if (credentials.refresh === undefined) return Promise.resolve(credentials);
    return refreshAnthropicToken(
      {
        access: credentials.access,
        refresh: credentials.refresh,
        expires: credentials.expires ?? 0,
      },
      {
        fetchImpl: input.fetchImpl,
        now: input.now,
        sleep: input.sleep,
        ...seamTransport(seams),
      },
    );
  };
}

/**
 * The Claude Pro/Max subscription login, described rather than implemented.
 * The exchange is JSON-bodied with `state` restated and a bespoke retry/grace
 * policy, none of which is RFC 6749 as `core/oauth-code` speaks it, so the
 * whole flow stays in `auth.ts` behind a `custom` grant and a refresh hook.
 */
export function anthropicAuthSpec(seams: AnthropicAuthSeams = {}): ProviderAuthSpec {
  return {
    provider: "anthropic",
    name: "Claude Pro/Max (sypi)",
    clientId: CLIENT_ID,
    tokenUrl: TOKEN_URL,
    grant: { kind: "custom", login: anthropicLogin(seams) },
    refresh: anthropicRefresh(seams),
  };
}

/** Build the provider OAuth config (login/refresh/getApiKey). Deps injectable. */
export function buildAnthropicOAuth(deps: AnthropicOAuthDeps = {}): ProviderOAuth {
  return buildProviderOAuth(anthropicAuthSpec(deps), deps);
}

/** Provider config minus oauth, which `installProviderAuth` compiles and attaches. */
export function buildProviderConfig(
  deps: StreamDeps,
  models: ProviderModels = DEFAULT_MODELS,
): Omit<ProviderConfig, "oauth"> {
  return {
    baseUrl: ANTHROPIC_BASE_URL,
    api: "anthropic-messages",
    models,
    streamSimple: buildAnthropicOAuthStream(deps),
  };
}

export default function (pi: ExtensionAPI): void {
  const deps = defaultStreamDeps();

  // Fingerprint state stays in memory only, never touches disk.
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

  // stream.ts has no UI surface to warn on a mistyped rewriteMode value.
  pi.on("context", (_event, ctx) => {
    resolveRewriteMode({
      block: anthropicConfigBlock(),
      env: process.env,
      onBadKey: (message) => ctx.ui.notify(message, "warning"),
    });
  });

  // The identity block varies with the run, but the request path holds no host
  // context, so the state is read here once per turn and handed to prompt.ts.
  pi.on("before_agent_start", (event, ctx) => {
    setIdentityRunState(readIdentityRunState(event.systemPromptOptions, ctx));
    return undefined;
  });

  pi.on("session_start", async (_event, ctx): Promise<void> => {
    await seedFromClaudeCode(pi, ctx);
  });

  // Two-phase: register instantly with DEFAULT_MODELS so the provider is
  // usable immediately, then re-register once the async catalog read lands.
  installProviderAuth(pi, anthropicAuthSpec(), { config: buildProviderConfig(deps) });
  void collectAnthropicModels()
    .then((models) => {
      return installProviderAuth(pi, anthropicAuthSpec(), {
        config: buildProviderConfig(deps, models),
      });
    })
    .catch(() => {
      // Catalog unreadable; the phase-1 registration stays in effect.
    });
}
