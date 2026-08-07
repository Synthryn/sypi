/**
 * sypi-sessions/config — the domain's tunables, read off the host-resolved
 * `sessions` block: absent takes the default silently, present-but-invalid
 * takes the default and fires a one-shot warning. Trust layering (global
 * profile + trusted project `.sypi` override) is the host's job; this module
 * reads the merged block as `ctx.readScopedSettings` resolves it.
 */
import {
  type ConfigCoercer,
  type ConfigCoercers,
  readExtConfig,
} from "@synthryn/sypi-coding-agent/extension-api";
import type { ExtensionContext } from "@synthryn/sypi-coding-agent/extension-api";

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

export function readSessionsConfig(
  ctx: Pick<ExtensionContext, "readScopedSettings">,
): SessionsConfig {
  return readExtConfig(ctx.readScopedSettings("sessions"), COERCERS, DEFAULT_SESSIONS_CONFIG, {
    scope: "sessions",
  });
}
