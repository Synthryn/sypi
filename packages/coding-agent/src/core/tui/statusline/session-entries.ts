/**
 * sypi-statusline/session-entries — the transcript readers the HUD builds on.
 * Every one is a reverse "latest wins" scan over `sessionManager.getEntries()`
 * with a defensive shape check, so a malformed or partial entry yields
 * "unknown" rather than throwing on a footer that repaints every second.
 */

/** Latest `custom` entry data for a customType, or undefined. */
function latestCustomData(
  entries: readonly unknown[],
  customType: string,
): Record<string, unknown> | undefined {
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const entry = entries[i];
    if (typeof entry !== "object" || entry === null) continue;
    const record = entry as Record<string, unknown>;
    if (record["type"] !== "custom" || record["customType"] !== customType) continue;
    const data = record["data"];
    return typeof data === "object" && data !== null
      ? (data as Record<string, unknown>)
      : undefined;
  }
  return undefined;
}

/** /fuckit bypass state (`sypi.fuckit` contract: `{ bypass }`). */
export function readFuckit(entries: readonly unknown[]): boolean {
  return latestCustomData(entries, "sypi.fuckit")?.["bypass"] === true;
}

/** Ultracode mode (`sypi.ultracode` contract: `{ on }`). */
export function readUltracode(entries: readonly unknown[]): boolean {
  return latestCustomData(entries, "sypi.ultracode")?.["on"] === true;
}

/** The agent the session is acting as (`sypi.subagents.active`);
 *  undefined when unset — the HUD then shows no active-agent span. */
export function readActiveAgent(entries: readonly unknown[]): string | undefined {
  const name = latestCustomData(entries, "sypi.subagents.active")?.["name"];
  return typeof name === "string" && name !== "" ? name : undefined;
}

/** A heartbeat older than this (by its `at` stamp) is stale: the producer
 *  stopped beating, so its agents are no longer live. */
export const SUBAGENT_STALE_MS = 30_000;
/** Seconds the heartbeat's `tokensLast10s` counts over, mirroring the
 *  producer's contract (core/subagents/usage.ts). */
const SUBAGENT_TPS_WINDOW_SECONDS = 10;

/** An absent/non-numeric `at` is unknown, not stale — never dropped. */
function heartbeatStale(data: Record<string, unknown>, now: number): boolean {
  const at = data["at"];
  return typeof at === "number" && now - at > SUBAGENT_STALE_MS;
}

/** Subagent tokens/sec from the latest usage heartbeat. Undefined when
 *  zero, missing, stale, or the latest entry is a completion record. */
export function readSubagentTps(entries: readonly unknown[], now: number): number | undefined {
  const data = latestCustomData(entries, "sypi.subagents.usage");
  if (data === undefined || heartbeatStale(data, now)) return undefined;
  const tokens = data["tokensLast10s"];
  if (typeof tokens !== "number" || tokens <= 0) return undefined;
  const active = data["active"];
  if (typeof active === "number" && active <= 0) return undefined;
  return tokens / SUBAGENT_TPS_WINDOW_SECONDS;
}

/** Live subagent count from the latest (non-stale) usage heartbeat, or undefined when none. */
export function readSubagentActive(entries: readonly unknown[], now: number): number | undefined {
  const data = latestCustomData(entries, "sypi.subagents.usage");
  if (data === undefined || heartbeatStale(data, now)) return undefined;
  const active = data["active"];
  return typeof active === "number" && active > 0 ? active : undefined;
}

/** tok/s AND live count from a single scan of the latest heartbeat — the 1s
 *  tick needs both. Semantics match {@link readSubagentTps} + {@link readSubagentActive}. */
export function readSubagentUsage(
  entries: readonly unknown[],
  now: number,
): { tps?: number; active?: number } {
  const data = latestCustomData(entries, "sypi.subagents.usage");
  if (data === undefined || heartbeatStale(data, now)) return {};
  const activeRaw = data["active"];
  const active = typeof activeRaw === "number" && activeRaw > 0 ? activeRaw : undefined;
  const tokens = data["tokensLast10s"];
  const live = typeof activeRaw === "number" && activeRaw <= 0;
  const tps =
    typeof tokens === "number" && tokens > 0 && !live
      ? tokens / SUBAGENT_TPS_WINDOW_SECONDS
      : undefined;
  return { ...(tps !== undefined ? { tps } : {}), ...(active !== undefined ? { active } : {}) };
}

/** Restore the current effort from the latest `thinking_level_change` entry. */
export function readThinkingLevel(entries: readonly unknown[]): string | undefined {
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const entry = entries[i];
    if (typeof entry !== "object" || entry === null) continue;
    const record = entry as Record<string, unknown>;
    if (record["type"] !== "thinking_level_change") continue;
    const level = record["thinkingLevel"];
    return typeof level === "string" ? level : undefined;
  }
  return undefined;
}
