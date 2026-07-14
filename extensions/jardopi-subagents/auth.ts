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
import type { FallbackStep } from "./agentdefs.ts";

/** Tri-state availability. `engine-unavailable` ≠ `not-authed` (see header). */
export type AuthState = "authed" | "not-authed" | "engine-unavailable";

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
): AuthState {
  if (quirks?.isEngineUnavailable(stepKey(step)) === true) return "engine-unavailable";
  if (step.provider === undefined || !providerAuthed(step.provider, auth, now)) {
    return "not-authed";
  }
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
 * Walk primary → fallback chain, routing-policy aware: `openrouter-last`
 * (personal) defers every OpenRouter step until all sub providers are
 * exhausted — subs before money; `openrouter-direct` (work) keeps the given
 * order. Returns undefined when nothing is available.
 */
export function walkFallback(
  steps: readonly FallbackStep[],
  options: { auth: AuthMap; routing: RoutingPolicy; now?: number; quirks?: QuirkRegistry },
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
    const state = stepAvailability(step, options.auth, now, options.quirks);
    if (state === "authed") return { step, skipped };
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
