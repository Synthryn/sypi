/**
 * Cheap-query surface: the static, side-effect-free half of the headless
 * cheap-query facility — auth-map reads, credential validity, the cheapest-first
 * provider catalog, and the bounded failure ring — plus the host-executed
 * query contracts exposed on the extension context.
 */

// ── readers and catalog ──

/** Raw auth.json contents keyed by provider ({} when missing/corrupt). */
export type { AuthMap } from "../core/cheap-query-readers.ts";
/** Read the product's auth.json (never throws; {} on missing/corrupt). */
export { readAuthMap } from "../core/cheap-query-readers.ts";
/** Is one stored credential currently usable? */
export { credentialValid } from "../core/cheap-query-readers.ts";
/** One candidate provider in the cheapest-first resolution catalog. */
export type { CheapProvider } from "../core/cheap-query-readers.ts";
/** Cheapest-first resolution catalog: flat-rate plans before the metered floor. */
export { DEFAULT_CHEAP_CATALOG } from "../core/cheap-query-readers.ts";
/** The first catalog step whose auth key holds a valid credential. */
export { resolveCheapProvider } from "../core/cheap-query-readers.ts";
/** Why a cheapQuery attempt yielded no answer. */
export type { CheapQueryFailureReason, CheapQueryFailure } from "../core/cheap-query-readers.ts";
/** Record one bounded background-call failure for /doctor. */
export { recordCheapQueryFailure } from "../core/cheap-query-readers.ts";
/** The most recent cheapQuery failures (oldest→newest), as a copy. */
export { recentCheapQueryFailures } from "../core/cheap-query-readers.ts";
/** Headless child spawn contract and its options. */
export type {
  LlmChildHandle,
  SpawnChild,
  StructuredOutputProbe,
  CheapQueryOptions,
} from "../core/cheap-query-readers.ts";

// ── host-executed query contract ──

/** One bounded, tool-free background query request. */
export type { CheapQueryRequest } from "../core/extensions/types.ts";
/** Why a host query was unavailable: disabled, provider, budget, cancelled, failed. */
export type { CheapQueryUnavailableReason } from "../core/extensions/types.ts";
/** Result of a host query: ok with text + receipt, or unavailable. */
export type { CheapQueryResult } from "../core/extensions/types.ts";
/** Host-executed bounded query; no credential or transport inputs cross the boundary. */
export type { CheapQueryHost } from "../core/extensions/types.ts";
