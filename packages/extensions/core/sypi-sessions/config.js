/**
 * sypi-sessions/config — the domain's tunables, read off the host-resolved
 * `sessions` block: absent takes the default silently, present-but-invalid
 * takes the default and fires a one-shot warning. Trust layering (global
 * profile + trusted project `.sypi` override) is the host's job; this module
 * reads the merged block as `ctx.readScopedSettings` resolves it.
 */
import { readExtConfig } from "@synthryn/sypi-coding-agent/extension-api";
export const DEFAULT_SESSIONS_CONFIG = {
  nameMax: 60,
};
const coercePositiveInt = (raw) =>
  typeof raw === "number" && Number.isInteger(raw) && raw > 0 ? raw : undefined;
const COERCERS = {
  nameMax: coercePositiveInt,
};
export function readSessionsConfig(ctx) {
  return readExtConfig(ctx.readScopedSettings("sessions"), COERCERS, DEFAULT_SESSIONS_CONFIG, {
    scope: "sessions",
  });
}
