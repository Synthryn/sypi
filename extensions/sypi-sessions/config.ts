/**
 * sypi-sessions/config — the domain's tunables, read off the active profile's
 * `sessions` block: absent takes the default silently, present-but-invalid
 * takes the default and fires a one-shot warning.
 */
import {
  type ConfigCoercer,
  type ConfigCoercers,
  readExtConfig,
  resolveProfile,
} from "../../core/profile.ts";

export interface SessionsConfig {
  /**
   * Longest auto-name we set. Nothing downstream caps this — the host only
   * collapses newlines — so the ceiling is genuinely ours to choose.
   */
  nameMax: number;
}

export const DEFAULT_SESSIONS_CONFIG: SessionsConfig = {
  nameMax: 60,
};

const coercePositiveInt: ConfigCoercer<number> = (raw) =>
  typeof raw === "number" && Number.isInteger(raw) && raw > 0 ? raw : undefined;

const COERCERS: ConfigCoercers<SessionsConfig> = {
  nameMax: coercePositiveInt,
};

export function readSessionsConfig(cwd?: string, projectTrusted = false): SessionsConfig {
  const profile = resolveProfile(cwd, projectTrusted);
  return readExtConfig(profile?.sessions, COERCERS, DEFAULT_SESSIONS_CONFIG, {
    scope: "sessions",
  });
}
