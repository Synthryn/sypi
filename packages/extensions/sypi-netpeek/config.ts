/**
 * sypi-netpeek/config — the domain's tunables, read off the active profile's
 * `netpeek` block: absent takes the default silently, present-but-invalid
 * takes the default and fires a one-shot warning.
 */
import type { ExtensionContext } from "@synthryn/sypi-coding-agent/extension-api";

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

function positiveInteger(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : fallback;
}

/** Read host-resolved netpeek settings; optional packages never read profile files. */
export function readNetpeekConfig(
  ctx: Pick<ExtensionContext, "readScopedSettings">,
): NetpeekConfig {
  const settings = ctx.readScopedSettings("netpeek");
  return {
    maxEntries: positiveInteger(settings?.["maxEntries"], DEFAULT_NETPEEK_CONFIG.maxEntries),
    listLimit: positiveInteger(settings?.["listLimit"], DEFAULT_NETPEEK_CONFIG.listLimit),
    timeoutMs: positiveInteger(settings?.["timeoutMs"], DEFAULT_NETPEEK_CONFIG.timeoutMs),
  };
}
