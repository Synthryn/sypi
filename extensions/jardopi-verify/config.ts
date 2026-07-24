/**
 * jardopi-verify/config: read the extension's tunables off the active profile.
 *
 * The knobs live under a `verify` key in the profile JSON. Core's `Profile`
 * type does not (yet) declare that key, so we read it defensively: the profile
 * object is narrowed to `unknown`, its `verify` sub-object validated against a
 * local Typebox schema, and anything missing or malformed falls back to the
 * code defaults. No new command; every switch is a profile setting, where the
 * rest of jardopi's tunables live.
 */
import { Type } from "typebox";
import { Check } from "typebox/value";
import { activeProfile, readProfile } from "../../core/index.ts";

/** A local-time "don't-nag" window; `end` may wrap past midnight. */
export interface NightWindow {
  start: number;
  end: number;
}

/**
 * When the mid-work gate (test-on-nonzero) fires: `every-dirty-turn` runs it on
 * each unverified-edit turn (rate-limited); `done-claim` turns the mid-work run
 * off entirely; the gate then runs only via the done-gate on a done-claim.
 */
export type TestOnNonzeroMode = "every-dirty-turn" | "done-claim";

export interface VerifyConfig {
  /** Block a turn that claims success while the last gate run failed. */
  greenLie: boolean;
  /** Re-run the discovered gate before a done-claim that follows unverified edits. */
  doneGate: boolean;
  /** Emit a proof-not-prose receipt on a done-claim. */
  receipt: boolean;
  /** After edits, run the discovered gate and inject output only on failure. */
  testOnNonzero: boolean;
  /** When test-on-nonzero fires (mid-work every dirty turn vs done-claims only). */
  testOnNonzeroMode: TestOnNonzeroMode;
  /** Run diagnostics on each edit and append new errors. Off by default (per-edit typecheck is heavy). */
  diagnosticsOnEdit: boolean;
  /** After edits, flag `file:line` citations in the model's own text that no longer point at a real line. */
  citations: boolean;
  /** Quiet window that suppresses soft nags (receipt + test-on-nonzero); `false` disables. */
  night: NightWindow | false;
  /** Wall-clock ceiling for a synchronous gate/test run. */
  gateTimeoutMs: number;
  /** Minimum gap between two injections of the same kind. */
  rateLimitMs: number;
  /**
   * Quiet window since the last edit before the mid-work gate runs (T-386).
   * Coalesces a burst of edits into one run: a done-claim always forces a run,
   * but between edits the gate waits until editing has been quiet this long.
   * `0` disables debouncing (the gate runs on the next dirty turn, as before).
   */
  debounceMs: number;
}

export const DEFAULT_CONFIG: VerifyConfig = {
  greenLie: true,
  doneGate: true,
  receipt: true,
  testOnNonzero: true,
  testOnNonzeroMode: "every-dirty-turn",
  diagnosticsOnEdit: false,
  citations: true,
  night: { start: 22, end: 7 },
  gateTimeoutMs: 120_000,
  rateLimitMs: 60_000,
  debounceMs: 8_000,
};

const NIGHT_SCHEMA = Type.Object({
  start: Type.Number(),
  end: Type.Number(),
});

const VERIFY_SCHEMA = Type.Object({
  greenLie: Type.Optional(Type.Boolean()),
  doneGate: Type.Optional(Type.Boolean()),
  receipt: Type.Optional(Type.Boolean()),
  testOnNonzero: Type.Optional(Type.Boolean()),
  testOnNonzeroMode: Type.Optional(
    Type.Union([Type.Literal("every-dirty-turn"), Type.Literal("done-claim")]),
  ),
  diagnosticsOnEdit: Type.Optional(Type.Boolean()),
  citations: Type.Optional(Type.Boolean()),
  night: Type.Optional(Type.Union([NIGHT_SCHEMA, Type.Literal(false)])),
  gateTimeoutMs: Type.Optional(Type.Number()),
  rateLimitMs: Type.Optional(Type.Number()),
  debounceMs: Type.Optional(Type.Number()),
});

/** The subset of profile fields this extension reads (core's Profile omits `verify`). */
type RawVerify = {
  greenLie?: boolean;
  doneGate?: boolean;
  receipt?: boolean;
  testOnNonzero?: boolean;
  testOnNonzeroMode?: TestOnNonzeroMode;
  diagnosticsOnEdit?: boolean;
  citations?: boolean;
  night?: NightWindow | false;
  gateTimeoutMs?: number;
  rateLimitMs?: number;
  debounceMs?: number;
};

export function resolveConfig(raw: RawVerify | undefined): VerifyConfig {
  if (raw === undefined) return DEFAULT_CONFIG;
  return {
    greenLie: raw.greenLie ?? DEFAULT_CONFIG.greenLie,
    doneGate: raw.doneGate ?? DEFAULT_CONFIG.doneGate,
    receipt: raw.receipt ?? DEFAULT_CONFIG.receipt,
    testOnNonzero: raw.testOnNonzero ?? DEFAULT_CONFIG.testOnNonzero,
    testOnNonzeroMode: raw.testOnNonzeroMode ?? DEFAULT_CONFIG.testOnNonzeroMode,
    diagnosticsOnEdit: raw.diagnosticsOnEdit ?? DEFAULT_CONFIG.diagnosticsOnEdit,
    citations: raw.citations ?? DEFAULT_CONFIG.citations,
    night: raw.night ?? DEFAULT_CONFIG.night,
    gateTimeoutMs: raw.gateTimeoutMs ?? DEFAULT_CONFIG.gateTimeoutMs,
    rateLimitMs: raw.rateLimitMs ?? DEFAULT_CONFIG.rateLimitMs,
    debounceMs: raw.debounceMs ?? DEFAULT_CONFIG.debounceMs,
  };
}

/**
 * Read the active profile's `verify` config, validated. Any read/parse/shape
 * failure yields the defaults, so a broken profile never disarms verification.
 */
export function readVerifyConfig(cwd: string): VerifyConfig {
  const profile = readProfile(activeProfile(cwd));
  if (profile === undefined) return DEFAULT_CONFIG;
  const raw = (profile as unknown as { verify?: unknown }).verify;
  if (raw === undefined) return DEFAULT_CONFIG;
  if (!Check(VERIFY_SCHEMA, raw)) return DEFAULT_CONFIG;
  return resolveConfig(raw as RawVerify);
}
