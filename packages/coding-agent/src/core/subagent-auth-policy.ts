/** Credential validity, availability, and fallback policy for subagent surfaces. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir } from "../config.ts";
import type {
  SubagentAuthMap,
  SubagentEffortLevel,
  SubagentFallbackStep,
} from "./subagent-facade.ts";
import type { SubagentRoutingPolicy } from "./subagent-roster-preferences.ts";

export type SubagentAuthState =
  | "authed"
  | "not-authed"
  | "engine-unavailable"
  | "cooling-down";

export interface SubagentQuirkRegistry {
  noteEngineUnavailable(key: string): void;
  isEngineUnavailable(key: string): boolean;
}

export interface SubagentCooldownRegistry {
  noteExhausted(key: string): void;
  isCoolingDown(key: string, now: number): boolean;
}

export interface SubagentWalkSkip {
  step: SubagentFallbackStep;
  state: SubagentAuthState;
}

export interface SubagentWalkResult {
  step: SubagentFallbackStep;
  skipped: SubagentWalkSkip[];
}

/** Is one stored API-key or OAuth credential currently usable? */
export function subagentCredentialValid(value: unknown, now: number): boolean {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const record = value as Readonly<Record<string, unknown>>;
  if (record["type"] === "api_key") {
    return typeof record["key"] === "string" && record["key"] !== "";
  }
  if (record["type"] !== "oauth") return false;
  if (typeof record["access"] !== "string" || record["access"] === "") return false;
  if (typeof record["expires"] === "number" && record["expires"] > now) return true;
  return typeof record["refresh"] === "string" && record["refresh"] !== "";
}

/** Read the product credential map without exposing credential-store internals. */
export function readSubagentAuthMap(path = join(getAgentDir(), "auth.json")): SubagentAuthMap {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as SubagentAuthMap)
      : {};
  } catch {
    return {};
  }
}

/** Credential keys that may satisfy one provider. */
export function subagentAuthKeysFor(provider: string): readonly string[] {
  return provider === "openai" ? ["openai", "openai-codex"] : [provider];
}

/** OpenAI API credentials may be satisfied by the separate Codex login. */
export function subagentProviderAuthed(
  provider: string,
  auth: SubagentAuthMap,
  now: number,
): boolean {
  return subagentAuthKeysFor(provider).some((key) => subagentCredentialValid(auth[key], now));
}

/** Restrict roster model offers to currently authenticated providers. */
export function gateSubagentOfferedModels<T extends { readonly provider: string }>(
  models: readonly T[],
  auth: SubagentAuthMap,
  now: number,
): T[] {
  return models.filter((model) => subagentProviderAuthed(model.provider, auth, now));
}

/** Session-scoped registry of models whose authenticated engine is unavailable. */
export function createSubagentQuirkRegistry(): SubagentQuirkRegistry {
  const keys = new Set<string>();
  return {
    noteEngineUnavailable: (key) => {
      keys.add(key);
    },
    isEngineUnavailable: (key) => keys.has(key),
  };
}

const COOLDOWN_BASE_MS = 5 * 60_000;
const COOLDOWN_MAX_MS = 60 * 60_000;

/** Session-scoped provider cooldowns with a five-to-sixty-minute backoff. */
export function createSubagentCooldownRegistry(
  clock: () => number = Date.now,
): SubagentCooldownRegistry {
  const entries = new Map<string, { readonly until: number; readonly strikes: number }>();
  return {
    noteExhausted: (key) => {
      const strikes = (entries.get(key)?.strikes ?? 0) + 1;
      const ttl = Math.min(COOLDOWN_BASE_MS * 2 ** (strikes - 1), COOLDOWN_MAX_MS);
      entries.set(key, { until: clock() + ttl, strikes });
    },
    isCoolingDown: (key, now) => (entries.get(key)?.until ?? 0) > now,
  };
}

/** Does a child failure look like provider quota or rate-limit exhaustion? */
export function isSubagentExhaustionSignal(text: string): boolean {
  const lower = text.toLowerCase();
  return ["429", "rate limit", "quota", "exhausted", "insufficient"].some((signal) =>
    lower.includes(signal),
  );
}

/** Stable provider/model key for one fallback step. */
export function subagentStepKey(step: SubagentFallbackStep): string {
  return `${step.provider ?? "?"}/${step.model}`;
}

/** Availability of one already-resolved fallback step. */
export function subagentStepAvailability(
  step: SubagentFallbackStep,
  auth: SubagentAuthMap,
  now: number,
  quirks?: SubagentQuirkRegistry,
  cooldowns?: SubagentCooldownRegistry,
): SubagentAuthState {
  if (quirks?.isEngineUnavailable(subagentStepKey(step)) === true) {
    return "engine-unavailable";
  }
  if (step.provider === undefined || !subagentProviderAuthed(step.provider, auth, now)) {
    return "not-authed";
  }
  if (cooldowns?.isCoolingDown(step.provider, now) === true) return "cooling-down";
  return "authed";
}

const EFFORT_DECAY: readonly SubagentEffortLevel[] = ["max", "xhigh", "high", "medium", "low"];

/** Drop an effort along the fallback ladder, floored at low. */
export function decaySubagentEffort(
  effort: SubagentEffortLevel,
  positions: number,
): SubagentEffortLevel {
  const index = EFFORT_DECAY.indexOf(effort);
  if (index === -1 || positions <= 0) return effort;
  return EFFORT_DECAY[Math.min(index + positions, EFFORT_DECAY.length - 1)] ?? effort;
}

/** Walk an authenticated fallback chain while preserving distinct skip reasons. */
export function walkSubagentFallback(
  steps: readonly SubagentFallbackStep[],
  options: {
    readonly auth: SubagentAuthMap;
    readonly routing: SubagentRoutingPolicy;
    readonly now?: number;
    readonly quirks?: SubagentQuirkRegistry;
    readonly cooldowns?: SubagentCooldownRegistry;
  },
): SubagentWalkResult | undefined {
  const now = options.now ?? Date.now();
  const ordered =
    options.routing === "openrouter-last"
      ? [
          ...steps.filter((step) => step.provider !== "openrouter"),
          ...steps.filter((step) => step.provider === "openrouter"),
        ]
      : [...steps];
  const skipped: SubagentWalkSkip[] = [];
  for (const step of ordered) {
    const state = subagentStepAvailability(
      step,
      options.auth,
      now,
      options.quirks,
      options.cooldowns,
    );
    if (state === "authed") {
      const chosen =
        skipped.length > 0 && step.effort !== undefined
          ? { ...step, effort: decaySubagentEffort(step.effort, skipped.length) }
          : step;
      return { step: chosen, skipped };
    }
    skipped.push({ step, state });
  }
  return undefined;
}
