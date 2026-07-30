/**
 * sypi-playbook/config: read the extension's opt-in toggle off the
 * active profile, under a `playbook` key.
 *
 * Core's `Profile` type doesn't declare `playbook`, so it's read
 * defensively — anything missing or malformed falls back to OFF. Fail-closed:
 * injection never runs until the user explicitly turns it on.
 */
import { Type } from "typebox";
import { Check } from "typebox/value";
import { resolveProfile } from "../../core/profile.ts";

/** Fully-resolved playbook tunables. */
export interface PlaybookConfig {
  /** Whether trigger-based injection runs at all. OFF by default (opt-in). */
  enabled: boolean;
}

export const DEFAULT_CONFIG: PlaybookConfig = { enabled: false };

const PLAYBOOK_CONFIG_SCHEMA = Type.Object({
  enabled: Type.Optional(Type.Boolean()),
});

/** The subset of profile fields this extension reads (core's Profile omits it). */
type RawConfig = { enabled?: boolean };

/** Merge a validated raw config over the default. */
export function resolveConfig(raw: RawConfig | undefined): PlaybookConfig {
  if (raw === undefined) return DEFAULT_CONFIG;
  return { enabled: raw.enabled ?? DEFAULT_CONFIG.enabled };
}

/**
 * Read the active profile's `playbook` config, validated. Any read/parse/shape
 * failure yields the default (injection off); a broken profile never
 * accidentally arms injection.
 */
export function readPlaybookConfig(cwd: string, projectTrusted = false): PlaybookConfig {
  const profile = resolveProfile(cwd, projectTrusted);
  if (profile === undefined) return DEFAULT_CONFIG;
  const raw = (profile as unknown as { playbook?: unknown }).playbook;
  if (raw === undefined) return DEFAULT_CONFIG;
  if (!Check(PLAYBOOK_CONFIG_SCHEMA, raw)) return DEFAULT_CONFIG;
  return resolveConfig(raw as RawConfig);
}
