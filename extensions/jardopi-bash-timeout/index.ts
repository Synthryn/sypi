/**
 * jardopi-bash-timeout — default + max bash timeout policy (PLAN ext #17).
 *
 * A cheap safety net: give every bash call a default timeout when it has none,
 * and cap any over-long timeout at a hard maximum so a runaway command can't
 * hang the session. Pure policy in `applyTimeout`, wired to `tool_call`.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { activeProfile, readProfile } from "../../core/index.ts";

/** Applied when a bash call specifies no timeout (code-default fallback). */
export const DEFAULT_TIMEOUT_MS = 120_000;
/** Hard ceiling; any larger request is capped to this (code-default fallback). */
export const MAX_TIMEOUT_MS = 600_000;

export interface TimeoutPolicy {
  timeout: number;
  changed: boolean;
}

/** Resolve the effective timeout for a (possibly missing) requested value. */
export function applyTimeout(requested: unknown, defaultMs: number, maxMs: number): TimeoutPolicy {
  if (typeof requested !== "number" || !Number.isFinite(requested) || requested <= 0) {
    return { timeout: defaultMs, changed: true };
  }
  if (requested > maxMs) return { timeout: maxMs, changed: true };
  return { timeout: requested, changed: false };
}

interface BashCallEvent {
  toolName: string;
  input: Record<string, unknown>;
}

export default function (pi: ExtensionAPI): void {
  pi.on("tool_call", async (event, _ctx) => {
    const typed = event as unknown as BashCallEvent;
    if (typed.toolName !== "bash") return undefined;
    const profile = readProfile(activeProfile());
    const defaultMs = profile?.bashTimeout?.defaultMs ?? DEFAULT_TIMEOUT_MS;
    const maxMs = profile?.bashTimeout?.maxMs ?? MAX_TIMEOUT_MS;
    const policy = applyTimeout(typed.input["timeout"], defaultMs, maxMs);
    if (policy.changed) typed.input["timeout"] = policy.timeout;
    return undefined;
  });
}
