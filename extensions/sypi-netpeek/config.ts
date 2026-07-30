/**
 * sypi-netpeek/config — the domain's tunables, read off the active profile's
 * `netpeek` block: absent takes the default silently, present-but-invalid
 * takes the default and fires a one-shot warning.
 */
import {
  type ConfigCoercer,
  type ConfigCoercers,
  readExtConfig,
  resolveProfile,
} from "../../core/profile.ts";

export interface NetpeekConfig {
  /** Captured requests kept in the ring buffer before the oldest is evicted. */
  maxEntries: number;
  /** Rows op:list shows when the call passes no limit. */
  listLimit: number;
  /** Ceiling on one CDP command, in ms. */
  timeoutMs: number;
}

export const DEFAULT_NETPEEK_CONFIG: NetpeekConfig = {
  maxEntries: 500,
  listLimit: 50,
  timeoutMs: 10_000,
};

const coercePositiveInt: ConfigCoercer<number> = (raw) =>
  typeof raw === "number" && Number.isInteger(raw) && raw > 0 ? raw : undefined;

const COERCERS: ConfigCoercers<NetpeekConfig> = {
  maxEntries: coercePositiveInt,
  listLimit: coercePositiveInt,
  timeoutMs: coercePositiveInt,
};

export function readNetpeekConfig(cwd: string, projectTrusted = false): NetpeekConfig {
  const profile = resolveProfile(cwd, projectTrusted);
  return readExtConfig(profile?.netpeek, COERCERS, DEFAULT_NETPEEK_CONFIG, { scope: "netpeek" });
}
