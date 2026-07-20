/**
 * jardopi-cacheaudit/config — read the extension's one tunable off the profile.
 *
 * The knob lives under a `cacheaudit` key in the active profile JSON. Core's
 * `Profile` type does not declare that key, so it is read defensively: the
 * profile is narrowed to `unknown`, the sub-object validated against a local
 * Typebox schema, and anything missing or malformed falls back to the default.
 *
 * `auto` gates the passive once-per-session notice only; the `/cacheaudit`
 * command always works. Default OFF: the audit is on-demand unless the user opts
 * into the periodic check, which keeps the default path free of nags.
 */
import { Type } from "typebox";
import { Check } from "typebox/value";
import { activeProfile, readProfile } from "../../core/index.ts";

export interface CacheAuditConfig {
  /** Run the passive once-per-session prefix scan and notify on high-severity hits. */
  auto: boolean;
}

export const DEFAULT_CACHEAUDIT_CONFIG: CacheAuditConfig = { auto: false };

const CACHEAUDIT_SCHEMA = Type.Object({
  auto: Type.Optional(Type.Boolean()),
});

/** The subset of profile fields this extension reads (core's Profile omits `cacheaudit`). */
type RawCacheAudit = { auto?: boolean };

/** Read the active profile's `cacheaudit` config; any failure yields the default. */
export function readCacheAuditConfig(cwd: string): CacheAuditConfig {
  const profile = readProfile(activeProfile(cwd));
  if (profile === undefined) return DEFAULT_CACHEAUDIT_CONFIG;
  const raw = (profile as unknown as { cacheaudit?: unknown }).cacheaudit;
  if (raw === undefined) return DEFAULT_CACHEAUDIT_CONFIG;
  if (!Check(CACHEAUDIT_SCHEMA, raw)) return DEFAULT_CACHEAUDIT_CONFIG;
  const value = raw as RawCacheAudit;
  return { auto: value.auto ?? DEFAULT_CACHEAUDIT_CONFIG.auto };
}
