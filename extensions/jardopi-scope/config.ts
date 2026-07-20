/**
 * jardopi-scope/config — read the extension's tunables off the active profile.
 *
 * The knobs live under a `scope` key in the profile JSON. Core's `Profile` type
 * does not declare that key, so it is read defensively (mirrors verify/config):
 * the profile object is narrowed to `unknown`, its `scope` sub-object validated
 * against a local Typebox schema, and anything missing or malformed falls back to
 * the code defaults. No new command — every switch is a profile setting, where
 * the rest of jardopi's tunables live.
 */
import { Type } from "typebox";
import { Check } from "typebox/value";
import { activeProfile, readProfile } from "../../core/index.ts";

/** A local-time "don't-nag" window; `end` may wrap past midnight. */
export interface NightWindow {
  /** Hour (0-23) the quiet window opens. */
  start: number;
  /** Hour (0-23) the quiet window closes. */
  end: number;
}

/** Fully-resolved scope tunables (every field defaulted). */
export interface ScopeConfig {
  /** Hard-block an edit/write to an existing file not read this session. */
  readBeforeEdit: boolean;
  /** Soft-flag an edit that lands outside the declared task/goal paths. */
  scopeGuard: boolean;
  /** Preview + gate a batch that trips the file-count or diff-size budget. */
  blastRadius: boolean;
  /** Files touched in ONE call above which the blast gate fires. */
  maxFiles: number;
  /** Estimated changed lines in ONE call above which the blast gate fires. */
  maxLines: number;
  /** Quiet window that suppresses the soft scope flag; `false` disables. Hard
   *  gates (read-before-edit, blast) still fire — a gate is not a nag. */
  night: NightWindow | false;
  /** Minimum gap between two scope flags for the same file. */
  rateLimitMs: number;
}

export const DEFAULT_CONFIG: ScopeConfig = {
  readBeforeEdit: true,
  scopeGuard: true,
  blastRadius: true,
  maxFiles: 4,
  maxLines: 150,
  night: { start: 22, end: 7 },
  rateLimitMs: 60_000,
};

const NIGHT_SCHEMA = Type.Object({
  start: Type.Number(),
  end: Type.Number(),
});

const SCOPE_SCHEMA = Type.Object({
  readBeforeEdit: Type.Optional(Type.Boolean()),
  scopeGuard: Type.Optional(Type.Boolean()),
  blastRadius: Type.Optional(Type.Boolean()),
  maxFiles: Type.Optional(Type.Number()),
  maxLines: Type.Optional(Type.Number()),
  night: Type.Optional(Type.Union([NIGHT_SCHEMA, Type.Literal(false)])),
  rateLimitMs: Type.Optional(Type.Number()),
});

/** The subset of profile fields this extension reads (core's Profile omits `scope`). */
type RawScope = {
  readBeforeEdit?: boolean;
  scopeGuard?: boolean;
  blastRadius?: boolean;
  maxFiles?: number;
  maxLines?: number;
  night?: NightWindow | false;
  rateLimitMs?: number;
};

/** Merge a validated raw config over the defaults, dropping `undefined` fields. */
export function resolveConfig(raw: RawScope | undefined): ScopeConfig {
  if (raw === undefined) return DEFAULT_CONFIG;
  return {
    readBeforeEdit: raw.readBeforeEdit ?? DEFAULT_CONFIG.readBeforeEdit,
    scopeGuard: raw.scopeGuard ?? DEFAULT_CONFIG.scopeGuard,
    blastRadius: raw.blastRadius ?? DEFAULT_CONFIG.blastRadius,
    maxFiles: raw.maxFiles ?? DEFAULT_CONFIG.maxFiles,
    maxLines: raw.maxLines ?? DEFAULT_CONFIG.maxLines,
    night: raw.night ?? DEFAULT_CONFIG.night,
    rateLimitMs: raw.rateLimitMs ?? DEFAULT_CONFIG.rateLimitMs,
  };
}

/**
 * Read the active profile's `scope` config, validated. Any read/parse/shape
 * failure yields the defaults — a broken profile never disarms the guard.
 */
export function readScopeConfig(cwd: string): ScopeConfig {
  const profile = readProfile(activeProfile(cwd));
  if (profile === undefined) return DEFAULT_CONFIG;
  const raw = (profile as unknown as { scope?: unknown }).scope;
  if (raw === undefined) return DEFAULT_CONFIG;
  if (!Check(SCOPE_SCHEMA, raw)) return DEFAULT_CONFIG;
  return resolveConfig(raw as RawScope);
}
