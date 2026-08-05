/**
 * sypi-core/cheap-query-readers — the static, side-effect-free half of the
 * headless cheap-query facility: auth-map reads, credential validity, the
 * cheapest-first provider catalog, and the bounded failure ring. The query half
 * (`createCheapQueryHost` in `./cheap-query.ts`) imports the ring writer from
 * here, so failures it records surface in /doctor.
 */
import { readFileSync } from "node:fs";
import { authPath } from "./paths.ts";

/** Raw auth.json contents keyed by provider ({} when missing/corrupt). */
export type AuthMap = Record<string, unknown>;

/** Read SyPi's auth.json (never throws; {} on missing/corrupt). */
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

/**
 * Is one stored credential currently usable? An API key needs a non-empty
 * `key`; an OAuth entry needs an `access` token that's unexpired or refreshable.
 */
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
    return typeof record["refresh"] === "string" && record["refresh"] !== "";
  }
  return false;
}

/** One candidate provider in the cheapest-first resolution catalog. */
export interface CheapProvider {
  /** auth.json key that must hold a valid credential for this step. */
  authKey: string;
  /** `--model <provider>/<id>` reference handed to the child. */
  model: string;
}

/** Cheapest-first resolution catalog: flat-rate plans before the metered floor. */
export const DEFAULT_CHEAP_CATALOG: readonly CheapProvider[] = [
  { authKey: "kimi-coding", model: "kimi-coding/kimi-for-coding-highspeed" },
  { authKey: "minimax", model: "minimax/MiniMax-M2.7-highspeed" },
  { authKey: "xai", model: "xai/grok-4.1-fast-non-reasoning" },
  { authKey: "openrouter", model: "openrouter/deepseek/deepseek-chat" },
];

/** The first catalog step whose auth key holds a valid credential; `undefined` when none is authed. */
export function resolveCheapProvider(
  auth: AuthMap,
  now: number,
  catalog: readonly CheapProvider[] = DEFAULT_CHEAP_CATALOG,
): CheapProvider | undefined {
  return catalog.find((step) => credentialValid(auth[step.authKey], now));
}

/** Why a background cheap-query attempt yielded no answer. */
export type CheapQueryFailureReason = "timeout" | "exit" | "parse" | "error";

/** One recorded background-call failure, for /doctor to surface. */
export interface CheapQueryFailure {
  /** Provider id of the model that was tried (e.g. `kimi-coding`). */
  provider: string;
  /** Coarse cause of the empty result; see {@link CheapQueryFailureReason}. */
  reason: CheapQueryFailureReason;
  /** Epoch ms (the recorder's clock) at which the failure was recorded. */
  timestamp: number;
}

/** How many recent failures the ring keeps; the oldest is evicted past this. */
const RECENT_FAILURE_CAP = 20;
/** Bounded in-memory ring of recent cheapQuery failures (oldest→newest), for /doctor. */
const recentFailures: CheapQueryFailure[] = [];

export function recordCheapQueryFailure(
  provider: string,
  reason: CheapQueryFailureReason,
  timestamp: number,
): void {
  recentFailures.push({ provider, reason, timestamp });
  if (recentFailures.length > RECENT_FAILURE_CAP) recentFailures.shift();
}

/** The most recent cheapQuery failures (oldest→newest), a copy so a caller can't mutate the ring. */
export function recentCheapQueryFailures(): readonly CheapQueryFailure[] {
  return recentFailures.slice();
}

/** Options honored by the extension-side cheap-query primitive. */
export interface CheapQueryOptions {
  /** Optional system-prompt block, prepended to the prompt. */
  system?: string;
  /** Cap on the returned answer length (default 4000 chars). */
  maxChars?: number;
}
