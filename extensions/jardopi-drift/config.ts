/**
 * jardopi-drift/config — read the extension's tunables off the active profile.
 *
 * The knobs live under a `drift` key in the profile JSON. Core's `Profile` type
 * does not declare that key, so we read it defensively (the task forbids editing
 * core/profile.ts): the profile object is narrowed to `unknown`, its `drift`
 * sub-object validated against a local Typebox schema, and anything missing or
 * malformed falls back to the code defaults. No new command — every switch is a
 * profile setting, where the rest of jardopi's tunables live ([[no-new-commands-prefer-profile]]).
 *
 * Anti-nag defaults (Jarod, repeated 3x — overnight runs must not be bogged):
 *   - the LLM/blocking classifier is OFF by default (opt-in);
 *   - the zero-LLM detour nudge is ON but cheap and appended in-context;
 *   - a wide rate-limit window and a night quiet-window cap frequency.
 */
import { Type } from "typebox";
import { Check } from "typebox/value";
import { activeProfile, readProfile } from "../../core/index.ts";
import type { NightWindow } from "./nag.ts";

/** Fully-resolved drift tunables (every field defaulted). */
export interface DriftConfig {
  /**
   * Ask-vs-assume classifier: a gated cheapQuery that, before a mutation /
   * destructive op, proposes a clarifying question and BLOCKS the op rather than
   * letting the agent guess. OFF by default — it spawns an LLM and blocks, the
   * token-burning risk, so it is strictly opt-in.
   */
  classifier: boolean;
  /** Detour nudge: after N reads/searches with no edit, append "restate the plan or ask". */
  detour: boolean;
  /** Read/search calls since the last edit that trip the detour nudge. */
  detourThreshold: number;
  /** Quiet window that suppresses BOTH the classifier and the detour nudge; `false` disables. */
  night: NightWindow | false;
  /** Minimum gap between two nudges/questions of the same kind (the hard anti-nag cap). */
  rateLimitMs: number;
  /** Wall-clock ceiling on one classifier cheapQuery (blocking, so kept tight). */
  classifierTimeoutMs: number;
}

export const DEFAULT_CONFIG: DriftConfig = {
  classifier: false,
  detour: true,
  detourThreshold: 12,
  night: { start: 22, end: 7 },
  rateLimitMs: 300_000,
  classifierTimeoutMs: 8_000,
};

const NIGHT_SCHEMA = Type.Object({
  start: Type.Number(),
  end: Type.Number(),
});

const DRIFT_SCHEMA = Type.Object({
  classifier: Type.Optional(Type.Boolean()),
  detour: Type.Optional(Type.Boolean()),
  detourThreshold: Type.Optional(Type.Number()),
  night: Type.Optional(Type.Union([NIGHT_SCHEMA, Type.Literal(false)])),
  rateLimitMs: Type.Optional(Type.Number()),
  classifierTimeoutMs: Type.Optional(Type.Number()),
});

/** The subset of profile fields this extension reads (core's Profile omits `drift`). */
type RawDrift = {
  classifier?: boolean;
  detour?: boolean;
  detourThreshold?: number;
  night?: NightWindow | false;
  rateLimitMs?: number;
  classifierTimeoutMs?: number;
};

/** Merge a validated raw config over the defaults, dropping `undefined` fields. */
export function resolveConfig(raw: RawDrift | undefined): DriftConfig {
  if (raw === undefined) return DEFAULT_CONFIG;
  return {
    classifier: raw.classifier ?? DEFAULT_CONFIG.classifier,
    detour: raw.detour ?? DEFAULT_CONFIG.detour,
    detourThreshold: raw.detourThreshold ?? DEFAULT_CONFIG.detourThreshold,
    night: raw.night ?? DEFAULT_CONFIG.night,
    rateLimitMs: raw.rateLimitMs ?? DEFAULT_CONFIG.rateLimitMs,
    classifierTimeoutMs: raw.classifierTimeoutMs ?? DEFAULT_CONFIG.classifierTimeoutMs,
  };
}

/**
 * Read the active profile's `drift` config, validated. Any read/parse/shape
 * failure yields the defaults — a broken profile leaves the safe defaults in
 * place (detour on, classifier off) rather than disarming or over-arming drift.
 */
export function readDriftConfig(cwd: string): DriftConfig {
  const profile = readProfile(activeProfile(cwd));
  if (profile === undefined) return DEFAULT_CONFIG;
  const raw = (profile as unknown as { drift?: unknown }).drift;
  if (raw === undefined) return DEFAULT_CONFIG;
  if (!Check(DRIFT_SCHEMA, raw)) return DEFAULT_CONFIG;
  return resolveConfig(raw as RawDrift);
}
