/**
 * jardopi-subagents/auth — provider auth detection + gated offering + the
 * fallback walk (T-057).
 *
 * Reads Pi's native credential store (`auth.json` via core `authPath()`, the
 * same file Pi's AuthStorage and jardopi-xai-oauth write through): Anthropic =
 * Pi's Claude sub OAuth ("anthropic"), Codex/ChatGPT = "openai-codex" OAuth,
 * Grok = "xai" (jardopi-xai-oauth device-code tokens), OpenRouter = api key.
 * Models are only offered for authed providers; when a primary's provider
 * isn't authed the ordered fallback chain (T-056) is walked, honouring the
 * per-preset routing policy (T-059): personal = OpenRouter-last, work =
 * OpenRouter-direct. "Authed but engine unavailable" (the GPT-5.6 Luna /
 * ChatGPT-OAuth quirk, openai/codex#31967) is a DISTINCT state from
 * "not-authed": quirked models are skipped by the walk with their own reason.
 */
import { readFileSync } from "node:fs";
import { authPath } from "../../core/index.ts";
import type { EffortLevel, FallbackStep } from "./agentdefs.ts";

/** Availability states. `engine-unavailable` ≠ `not-authed` (see header);
 * `cooling-down` = authed but runtime-exhausted (quota/429, T-181). */
export type AuthState = "authed" | "not-authed" | "engine-unavailable" | "cooling-down";

export type RoutingPolicy = "openrouter-last" | "openrouter-direct";

/** Raw auth.json contents keyed by provider ({} when missing/corrupt). */
export type AuthMap = Record<string, unknown>;

/** Read Pi's auth.json (never throws; {} on missing/corrupt). */
export function readAuthMap(path: string = authPath()): AuthMap {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      return parsed as AuthMap;
    }
  } catch {
    // missing or corrupt auth store — treat as no credentials
  }
  return {};
}

/** Is one stored credential currently usable? */
export function credentialValid(value: unknown, now: number): boolean {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  if (record["type"] === "api_key") {
    return typeof record["key"] === "string" && record["key"] !== "";
  }
  if (record["type"] === "oauth") {
    if (typeof record["access"] !== "string" || record["access"] === "") return false;
    const expires = record["expires"];
    if (typeof expires === "number" && expires > now) return true;
    // Expired access token still counts when a refresh token exists — Pi's
    // AuthStorage refreshes on use.
    return typeof record["refresh"] === "string" && record["refresh"] !== "";
  }
  return false;
}

/**
 * auth.json keys that can satisfy a provider. `openai` (API-key provider) is
 * also served by the Codex sub token; `openai-codex` needs its own OAuth.
 */
export function authKeysFor(provider: string): readonly string[] {
  return provider === "openai" ? ["openai", "openai-codex"] : [provider];
}

/** Is the provider authed right now (valid OAuth or API key)? */
export function providerAuthed(provider: string, auth: AuthMap, now: number): boolean {
  return authKeysFor(provider).some((key) => credentialValid(auth[key], now));
}

/**
 * Session-scoped registry of models observed "authed but engine unavailable"
 * (openai/codex#31967: GPT-5.6 Luna can resolve to a missing internal engine
 * for ChatGPT-OAuth originators). Noted models are walked past — with the
 * distinct `engine-unavailable` reason — until the session ends.
 */
export interface QuirkRegistry {
  noteEngineUnavailable(key: string): void;
  isEngineUnavailable(key: string): boolean;
}

export function createQuirkRegistry(): QuirkRegistry {
  const keys = new Set<string>();
  return {
    noteEngineUnavailable: (key) => {
      keys.add(key);
    },
    isEngineUnavailable: (key) => keys.has(key),
  };
}

/** Cooldown windows (T-181): first strike 5 min, doubling per repeat, cap 60. */
const COOLDOWN_BASE_MS = 5 * 60_000;
const COOLDOWN_MAX_MS = 60 * 60_000;

/**
 * Session-scoped registry of providers observed runtime-exhausted (quota /
 * rate-limit failures from child runs, T-181). A noted provider is walked past
 * — with the distinct `cooling-down` reason — until its TTL expires: 5 minutes
 * on the first strike, doubling per repeat up to 60 minutes. Keys are provider
 * ids (an exhausted window is a provider-wide condition, not per-model).
 */
export interface CooldownRegistry {
  noteExhausted(key: string): void;
  isCoolingDown(key: string, now: number): boolean;
}

export function createCooldownRegistry(clock: () => number = () => Date.now()): CooldownRegistry {
  const entries = new Map<string, { until: number; strikes: number }>();
  return {
    noteExhausted: (key) => {
      const strikes = (entries.get(key)?.strikes ?? 0) + 1;
      const ttl = Math.min(COOLDOWN_BASE_MS * 2 ** (strikes - 1), COOLDOWN_MAX_MS);
      entries.set(key, { until: clock() + ttl, strikes });
    },
    isCoolingDown: (key, now) => {
      const entry = entries.get(key);
      return entry !== undefined && entry.until > now;
    },
  };
}

/**
 * Does a child's failure text look like quota/rate-limit exhaustion (T-181)?
 * Matched against the captured failure reason (exit + stderr tail, T-178).
 */
export function isExhaustionSignal(text: string): boolean {
  const lower = text.toLowerCase();
  return ["429", "rate limit", "quota", "exhausted", "insufficient"].some((signal) =>
    lower.includes(signal),
  );
}

/** Stable `provider/model` key for one step. */
export function stepKey(step: FallbackStep): string {
  return `${step.provider ?? "?"}/${step.model}`;
}

/** Availability of one (resolved) step. */
export function stepAvailability(
  step: FallbackStep,
  auth: AuthMap,
  now: number,
  quirks?: QuirkRegistry,
  cooldowns?: CooldownRegistry,
): AuthState {
  if (quirks?.isEngineUnavailable(stepKey(step)) === true) return "engine-unavailable";
  if (step.provider === undefined || !providerAuthed(step.provider, auth, now)) {
    return "not-authed";
  }
  if (cooldowns?.isCoolingDown(step.provider, now) === true) return "cooling-down";
  return "authed";
}

export interface WalkSkip {
  step: FallbackStep;
  state: AuthState;
}

export interface WalkResult {
  step: FallbackStep;
  /** Steps passed over before the chosen one, each with its distinct reason. */
  skipped: WalkSkip[];
}

/**
 * Effort-decay ladder (rule 3, docs/subagent-routing-v4.md). Efforts below the
 * ladder (off/minimal) are already cheaper than the floor and never touched.
 */
const EFFORT_DECAY: readonly EffortLevel[] = ["max", "xhigh", "high", "medium", "low"];

/** Drop an effort `positions` levels down the decay ladder, floored at low. */
export function decayEffort(effort: EffortLevel, positions: number): EffortLevel {
  const index = EFFORT_DECAY.indexOf(effort);
  if (index === -1 || positions <= 0) return effort;
  return EFFORT_DECAY[Math.min(index + positions, EFFORT_DECAY.length - 1)] ?? effort;
}

/**
 * Walk primary → fallback chain, routing-policy aware: `openrouter-last`
 * (personal) defers every OpenRouter step until all sub providers are
 * exhausted — subs before money; `openrouter-direct` (work) keeps the given
 * order. Returns undefined when nothing is available.
 *
 * Effort-decay (T-182, rule 3): a chosen step that FELL below the walked
 * order's first position has its explicit effort dropped one ladder level per
 * position fallen (max→xhigh→high→medium→low, floor low) — fallback providers
 * absorb overflow, so don't compound their quota drain. A step with no
 * explicit effort is never given one; the input steps are never mutated.
 */
export function walkFallback(
  steps: readonly FallbackStep[],
  options: {
    auth: AuthMap;
    routing: RoutingPolicy;
    now?: number;
    quirks?: QuirkRegistry;
    cooldowns?: CooldownRegistry;
  },
): WalkResult | undefined {
  const now = options.now ?? Date.now();
  const ordered =
    options.routing === "openrouter-last"
      ? [
          ...steps.filter((step) => step.provider !== "openrouter"),
          ...steps.filter((step) => step.provider === "openrouter"),
        ]
      : [...steps];
  const skipped: WalkSkip[] = [];
  for (const step of ordered) {
    const state = stepAvailability(step, options.auth, now, options.quirks, options.cooldowns);
    if (state === "authed") {
      const chosen =
        skipped.length > 0 && step.effort !== undefined
          ? { ...step, effort: decayEffort(step.effort, skipped.length) }
          : step;
      return { step: chosen, skipped };
    }
    skipped.push({ step, state });
  }
  return undefined;
}

export interface ProviderModelLike {
  provider: string;
  id: string;
}

/**
 * Gate a model list to authed providers (T-057): with only a Claude sub the
 * offering collapses to Anthropic models; others unlock as subs are added.
 */
export function gateOfferedModels<M extends ProviderModelLike>(
  models: readonly M[],
  auth: AuthMap,
  now: number = Date.now(),
): M[] {
  return models.filter((model) => providerAuthed(model.provider, auth, now));
}
