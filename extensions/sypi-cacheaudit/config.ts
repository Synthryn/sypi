/**
 * sypi-cacheaudit/config: read the extension's one tunable off the profile.
 *
 * Defensive read against a local Typebox schema; missing or malformed input
 * falls back to the default (OFF). `auto` gates only the passive
 * once-per-session notice; `/cacheaudit` always works regardless.
 */
import { Type } from "typebox";
import { Check } from "typebox/value";
import { resolveProfile } from "../../core/profile.ts";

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
export function readCacheAuditConfig(cwd: string, projectTrusted = false): CacheAuditConfig {
  const profile = resolveProfile(cwd, projectTrusted);
  if (profile === undefined) return DEFAULT_CACHEAUDIT_CONFIG;
  const raw = (profile as unknown as { cacheaudit?: unknown }).cacheaudit;
  if (raw === undefined) return DEFAULT_CACHEAUDIT_CONFIG;
  if (!Check(CACHEAUDIT_SCHEMA, raw)) return DEFAULT_CACHEAUDIT_CONFIG;
  const value = raw as RawCacheAudit;
  return { auto: value.auto ?? DEFAULT_CACHEAUDIT_CONFIG.auto };
}
